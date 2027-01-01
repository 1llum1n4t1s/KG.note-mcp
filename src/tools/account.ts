import { z } from "zod";
import { loginWithBrowser, readUser } from "../auth/browser.ts";
import type { SessionManager } from "../auth/session.ts";
import { BrowserManager } from "../browser/manager.ts";
import { requireUsable } from "../decorators.ts";
import { ErrorCode, errorMessage, errorTypeName, NoteAPIError, ToolError, TransportError } from "../errors.ts";
import { Session } from "../models.ts";
import { READS, REPLACES, SETS_LOCALLY } from "../tool_annotations.ts";
import { integer } from "./arguments.ts";
import type { ToolServer } from "./tool_server.ts";

const USERNAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** Returns the name of the user the cookies belong to, or null if note.com does not accept them. */
async function acceptedUserName(cookies: Session["cookies"], signal: AbortSignal): Promise<string | null> {
  try {
    return (await readUser(cookies, signal)).urlname;
  } catch (error) {
    if (error instanceof NoteAPIError && error.code === ErrorCode.NOT_AUTHENTICATED) return null;
    if (!(error instanceof TransportError)) throw error;
    throw new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message: `認証状態をnote.comに確認できませんでした: ${error.name}: ${error.message}`,
      details: { cause_type: error.name },
      cause: error,
    });
  }
}

/** Adds the tools for the login and the saved session. */
export function addAccountTools(server: ToolServer, sessions: SessionManager): void {
  server.addTextTool(
    "note_login",
    {
      description: `note.comにログインします。

ブラウザウィンドウが開き、手動でログインを行います。
ログイン完了後、セッション情報が安全に保存されます。`,
      inputSchema: { timeout: integer(300).describe("ログインのタイムアウト時間（秒）。デフォルトは300秒。") },
      annotations: REPLACES,
    },
    async ({ timeout }, { signal }) => {
      const session = await loginWithBrowser({ timeout, signal });
      // Nothing may be awaited in between: a logout could then come before the save
      await sessions.save(session);
      return `ログインに成功しました。ユーザー名: ${session.username}`;
    },
  );

  server.addTextTool(
    "note_check_auth",
    {
      description: `現在の認証状態を確認します。

保存されているセッションがnote.comに受け付けられるかを問い合わせ、結果を返します。
ユーザー名には、note.comが返した名前を表示します。確認できなかったときはエラーを返します。`,
      inputSchema: {},
      annotations: READS,
    },
    async (_args, { signal }) => {
      const session = await sessions.load();
      if (session === null) return "未認証です。note_loginを使用してログインしてください。";
      if (session.isExpired()) return "セッションの有効期限が切れています。note_loginで再ログインしてください。";
      const name = await acceptedUserName(session.cookies, signal);
      return name === null
        ? "保存済みのセッションは、note.comに受け付けられませんでした。note_loginで再ログインしてください。"
        : `認証済みです。ユーザー名: ${name}`;
    },
  );

  server.addTextTool(
    "note_logout",
    {
      description: `note.comからログアウトします。

保存されているセッション情報を削除し、プレビュー用のブラウザが開いていれば閉じます。
セッションを削除できてもブラウザを閉じられなかったときは、その旨のエラーを返します。
ログイン中は何も削除せず、エラー（login_in_progress）を返します。`,
      inputSchema: {},
      annotations: SETS_LOCALLY,
    },
    async () => {
      const browser = BrowserManager.getInstance();
      // The login would save its session right after the logout
      browser.requireNoLogin();
      await sessions.clear();
      try {
        await browser.closeForLogout();
      } catch (error) {
        throw new ToolError(
          "ログアウトしました（保存したセッションは削除済みです）。" +
            `ただし、プレビュー用のブラウザを閉じられませんでした: ${errorTypeName(error)}: ${errorMessage(error)}`,
          { cause: error },
        );
      }
      return "ログアウトしました。";
    },
  );

  server.addTextTool(
    "note_set_username",
    {
      description: `保存済みのセッションのユーザー名を手動で書き換えます。

通常は使いません。note_loginがユーザー名を自動で取得し、取得に失敗すると
ログイン自体が失敗してセッションを保存しないためです。ユーザーがユーザー名の
書き換えを明示的に求めたときだけ使ってください。ログイン中のアカウントは変わりません。
ユーザー名はnote.comのプロフィールURLから確認できます。
例: https://note.com/your_username → your_username`,
      inputSchema: { username: z.string().describe("note.comのユーザー名（URLに表示される名前、例: your_username）") },
      annotations: SETS_LOCALLY,
    },
    async ({ username }) => {
      await sessions.update((saved) => {
        const { cookies, expiresAt, createdAt } = requireUsable(saved);
        if (!USERNAME_PATTERN.test(username)) {
          throw new ToolError("無効なユーザー名です。英数字、アンダースコア、ハイフンのみ使用できます。");
        }
        return new Session({ cookies, userId: username, username, expiresAt, createdAt });
      });
      return `ユーザー名を '${username}' に設定しました。`;
    },
  );
}
