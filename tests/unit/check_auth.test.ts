import "../isolation.ts";
import { beforeEach, expect, spyOn, test } from "bun:test";
import { SessionManager } from "../../src/auth/session.ts";
import { callTool } from "../e2e/helpers/tools.ts";
import { CURRENT_USER } from "../helpers/fake_login.ts";
import { itemOf, loadNoteBody, loadNoteResponse } from "../helpers/fixtures.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { toolError } from "../helpers/rejection.ts";
import { createSession, nowInSeconds } from "../helpers/session.ts";
import { useSavedSession } from "../helpers/tool_client.ts";

// note_check_auth asks note.com whether the saved session is accepted (Issue #476)

const USER = loadNoteResponse("current_user.json");

let noteCom: NoteCom;

beforeEach(() => {
  noteCom = fakeNoteCom();
  useSavedSession(createSession({ username: "saved_name" }));
});

const check = (): Promise<string> => callTool("note_check_auth");

test("an accepted session shows the user note.com answers, and is not saved again", async () => {
  const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();
  const clear = spyOn(SessionManager.prototype, "clear").mockResolvedValue();
  noteCom.answer(CURRENT_USER, USER);

  // The saved name may have been changed by note_set_username
  expect(await check()).toBe(`認証済みです。ユーザー名: ${itemOf(USER, "data", "urlname")}`);
  expect(save).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

test("a rejected session is not authenticated", async () => {
  noteCom.answer(CURRENT_USER, loadNoteBody("current_user_unauthenticated.json"));

  expect(await check()).toBe(
    "保存済みのセッションは、note.comに受け付けられませんでした。note_loginで再ログインしてください。",
  );
});

test("an HTTP error is an error", async () => {
  noteCom.answer(CURRENT_USER, {}, 503);

  const message = await toolError(check);

  expect(message).toStartWith("エラー [api_error]: ");
  expect(message).toContain("503");
});

test("a failed transfer is an error", async () => {
  noteCom.fail(CURRENT_USER, "TimeoutError");

  expect(await toolError(check)).toBe(
    "エラー [api_error]: 認証状態をnote.comに確認できませんでした: ReadTimeout: The request timed out",
  );
});

test.each([
  [
    "an expired session",
    createSession({ expiresAt: nowInSeconds() - 1 }),
    "セッションの有効期限が切れています。note_loginで再ログインしてください。",
  ],
  ["no session", null, "未認証です。note_loginを使用してログインしてください。"],
])("with %s nothing is asked", async (_id, session, expected) => {
  useSavedSession(session);

  expect(await check()).toBe(expected);
  expect(noteCom.calls).toEqual([]);
});
