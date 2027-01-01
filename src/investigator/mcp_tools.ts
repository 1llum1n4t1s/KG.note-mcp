import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { errors } from "playwright-core";
import { z } from "zod";
import { errorMessage, osErrorCode, ToolError } from "../errors.ts";
import { READS, READS_LOCALLY, REPLACES, SETS_LOCALLY, SHOWS } from "../tool_annotations.ts";
import { CaptureError } from "./capture_error.ts";
import { type CaptureSession, type CaptureSessionManager, captureSessions } from "./core.ts";

function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

/**
 * Registers the 13 tools of the investigator.
 *
 * The failures a tool words itself are thrown as `ToolError("Error: ...")`; other errors are passed on. The tools that
 * operate the page are annotated as replacing something: a page of note.com may save, publish or delete by a click.
 */
export function registerInvestigatorTools(server: McpServer, sessions: CaptureSessionManager = captureSessions): void {
  async function withSession<T>(act: (session: CaptureSession) => Promise<T>, timeoutMessage?: string): Promise<T> {
    try {
      const session = await sessions.getActiveSession();
      if (session === null) throw new CaptureError("No active capture session. Start one first.");
      return await act(session);
    } catch (error) {
      if (error instanceof CaptureError) throw new ToolError(`Error: ${error.message}`, { cause: error });
      if (timeoutMessage !== undefined && error instanceof errors.TimeoutError) {
        throw new ToolError(`Error: ${timeoutMessage}`, { cause: error });
      }
      throw error;
    }
  }

  server.registerTool(
    "investigator_start_capture",
    {
      description: `キャプチャセッションを開始します。

ブラウザを起動し、指定ドメインのHTTPトラフィックを
キャプチャ可能な状態にします。同じドメインのセッションが動いていれば、
それをそのまま使います。ドメインが違うとき、またはブラウザか記録が
終わっているときはエラーを返すので、investigator_stop_capture で止めてから
開始してください。`,
      inputSchema: { domain: z.string().describe("キャプチャ対象ドメイン（例: note.com）") },
      annotations: SHOWS,
    },
    async ({ domain }, { signal }) => {
      try {
        await sessions.getOrCreate(domain, signal);
      } catch (error) {
        if (!(error instanceof CaptureError)) throw error;
        throw new ToolError(`Error: Failed to start capture session: ${error.message}`, { cause: error });
      }
      return textResult(`Capture session started for domain: ${domain}`);
    },
  );

  server.registerTool(
    "investigator_stop_capture",
    {
      description: `キャプチャセッションを停止します。

進行中の通信を最大3秒待ってから、ブラウザを終了します。記録はキャプチャ中に .jsonl ファイルへ
書き込まれており、停止後も残ります。停止後はトラフィックの取得・分析・
書き出しのツールが使えなくなります。`,
      annotations: SETS_LOCALLY,
    },
    async () => {
      try {
        await sessions.close();
      } catch (error) {
        if (!(error instanceof CaptureError)) throw error;
        throw new ToolError(`Error: Capture session stopped. ${error.message}`, { cause: error });
      }
      return textResult("Capture session stopped");
    },
  );

  server.registerTool(
    "investigator_get_status",
    {
      description: `現在のキャプチャセッション状態を取得します。

セッションがアクティブか、キャプチャ中のドメイン等の情報を返します。`,
      annotations: READS_LOCALLY,
    },
    async () => textResult(JSON.stringify(sessions.getStatus(), null, 2)),
  );

  server.registerTool(
    "investigator_navigate",
    {
      description: `指定URLに移動します。

ブラウザを指定URLに移動させ、ページタイトルを返します。
トラフィックは自動的にキャプチャされます。`,
      inputSchema: { url: z.string().describe("移動先URL") },
      annotations: REPLACES,
    },
    async ({ url }) =>
      textResult(await withSession((session) => session.navigate(url), `Navigation to ${url} timed out.`)),
  );

  server.registerTool(
    "investigator_click",
    {
      description: `セレクタで指定した要素をクリックします。

CSSセレクタを使用してページ上の要素を特定し、クリックします。
クリックにより発生するHTTPリクエストはキャプチャされます。`,
      inputSchema: { selector: z.string().describe("CSSセレクタ") },
      annotations: REPLACES,
    },
    async ({ selector }) =>
      textResult(await withSession((session) => session.click(selector), `Click on '${selector}' timed out.`)),
  );

  server.registerTool(
    "investigator_type",
    {
      description: `指定要素にテキストを入力します。

CSSセレクタで特定した入力要素にテキストを丸ごと流し込みます（Playwright の fill）。
題の textarea などに使えます。キーごとの入力が要る場面（ProseMirror のエディタなど）では
investigator_type_keys を使ってください。`,
      inputSchema: {
        selector: z.string().describe("CSSセレクタ"),
        text: z.string().describe("入力テキスト"),
      },
      annotations: REPLACES,
    },
    async ({ selector, text }) =>
      textResult(
        await withSession((session) => session.typeText(selector, text), `Typing into '${selector}' timed out.`),
      ),
  );

  server.registerTool(
    "investigator_press_key",
    {
      description: `今フォーカスがある要素でキーを押します。

キーの書き方は Playwright の keyboard.press に従います。
押したことで発生するHTTPリクエストはキャプチャされます。`,
      inputSchema: {
        key: z.string().describe("キー（Playwright の書き方。例: Enter, Shift+Enter, Backspace）"),
      },
      annotations: REPLACES,
    },
    async ({ key }) => textResult(await withSession((session) => session.pressKey(key))),
  );

  server.registerTool(
    "investigator_type_keys",
    {
      description: `今フォーカスがある要素へ、テキストをキーで1文字ずつ入力します。

Playwright の keyboard.type を使います。ProseMirror のエディタのように
キーごとの入力が要る要素に使います。先に investigator_click で要素にフォーカスを
移してください。`,
      inputSchema: { text: z.string().describe("入力テキスト") },
      annotations: REPLACES,
    },
    async ({ text }) => textResult(await withSession((session) => session.typeKeys(text))),
  );

  server.registerTool(
    "investigator_screenshot",
    {
      description: `現在のページのスクリーンショットを取得します。

表示中の範囲だけを撮り、PNG の画像で返します。
スクロールしないと見えない部分は含みません。`,
      annotations: READS,
    },
    async () => {
      const image = await withSession((session) => session.screenshot());
      return { content: [{ type: "image", data: image.toString("base64"), mimeType: "image/png" }] };
    },
  );

  server.registerTool(
    "investigator_get_page_content",
    {
      description: `現在のページのHTMLを取得します。

ページの完全なHTMLソースを返します。`,
      annotations: READS,
    },
    async () => textResult(await withSession((session) => session.getPageContent())),
  );

  server.registerTool(
    "investigator_get_traffic",
    {
      description: `キャプチャしたトラフィック一覧を取得します。

これまでにキャプチャしたHTTPリクエストの一覧をJSON形式で返します。
パターンを指定すると、URLが一致するリクエストのみ返します。`,
      inputSchema: {
        pattern: z.string().nullable().default(null).describe("URLパターンでフィルタ（正規表現）"),
      },
      annotations: READS_LOCALLY,
    },
    async ({ pattern }) => {
      const traffic = await withSession((session) => session.getTraffic(pattern ?? undefined));
      return textResult(JSON.stringify(traffic, null, 2));
    },
  );

  server.registerTool(
    "investigator_analyze",
    {
      description: `特定パターンのトラフィックを詳細分析します。

指定したURLパターンに一致するリクエストを集計・分析し、
レポート形式で返します。`,
      inputSchema: {
        pattern: z.string().describe("URLパターン（正規表現）"),
        method: z.string().nullable().default(null).describe("HTTPメソッドでフィルタ"),
      },
      annotations: READS_LOCALLY,
    },
    async ({ pattern, method }) =>
      textResult(await withSession((session) => session.analyzeTraffic(pattern, method ?? undefined))),
  );

  server.registerTool(
    "investigator_export",
    {
      description: `キャプチャデータをJSONファイルにエクスポートします。

これまでにキャプチャした全トラフィックの method・url・status を、
自分だけが読み書きできる（権限 600 の）JSONファイルに保存します。`,
      inputSchema: { output_path: z.string().describe("出力ファイルパス") },
      annotations: SETS_LOCALLY,
    },
    async ({ output_path }) => {
      try {
        return textResult(await withSession((session) => session.exportTraffic(output_path)));
      } catch (error) {
        if (osErrorCode(error) === null) throw error;
        throw new ToolError(`Error: Failed to write file: ${errorMessage(error)}`, { cause: error });
      }
    },
  );
}
