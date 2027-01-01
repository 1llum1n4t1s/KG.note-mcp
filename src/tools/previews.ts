import { z } from "zod";
import { getPreviewHtml } from "../api/preview.ts";
import type { SessionManager } from "../auth/session.ts";
import { BrowserManager } from "../browser/manager.ts";
import { showPreview } from "../browser/preview.ts";
import { requireSession } from "../decorators.ts";
import { READS, SHOWS } from "../tool_annotations.ts";
import type { ToolServer } from "./tool_server.ts";

/** Adds the tools that show the preview of an article. */
export function addPreviewTools(server: ToolServer, sessions: SessionManager): void {
  server.addTextTool(
    "note_show_preview",
    {
      description: `記事のプレビューをブラウザで表示します。

指定した記事のプレビューページをブラウザで開きます。
API経由でプレビューアクセストークンを取得し、直接プレビューURLにアクセスします。
エディターページを経由しないため、高速かつ安定しています。

既定ではブラウザをheadlessモードで開くため、画面には何も表示されません。
ウィンドウを表示するには、サーバーの環境変数にNOTE_MCP_TEST_HEADLESS=falseを設定します。
内容を読むだけならnote_get_preview_htmlを使います。
ログイン中はエラー（login_in_progress）を返します。`,
      inputSchema: { article_key: z.string().describe("プレビューする記事のキー（例: n1234567890ab）") },
      annotations: SHOWS,
    },
    async ({ article_key }, { signal }) => {
      // Noted before the session is read, so that a logout in between is noticed
      const { logoutCount } = BrowserManager.getInstance();
      const show = requireSession(
        () => sessions.load(),
        async (session) => {
          await showPreview(session, article_key, { logoutCount, signal });
          return `プレビューを表示しました。記事キー: ${article_key}`;
        },
      );
      return await show();
    },
  );

  server.addTextTool(
    "note_get_preview_html",
    {
      description: `プレビューページのHTMLを取得します。

指定した記事のプレビューページのHTMLを文字列として取得します。
E2Eテストやコンテンツ検証のために使用します。
ブラウザを起動せず、API経由で高速に取得します。`,
      inputSchema: { article_key: z.string().describe("取得する記事のキー（例: n1234567890ab）") },
      annotations: READS,
    },
    requireSession(
      () => sessions.load(),
      async (session, { article_key }) => await getPreviewHtml(session, article_key),
    ),
  );
}
