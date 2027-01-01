import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { getCurrentUser, loginWaits } from "../../src/auth/browser.ts";
import { ErrorCode, TimeoutError, TransportError } from "../../src/errors.ts";
import { Session } from "../../src/models.ts";
import {
  CURRENT_USER,
  FakeLogin,
  HOME_URL,
  LOGIN_URL,
  LoginPage,
  SESSION_COOKIE,
  SETTINGS_URL,
  savedSession,
} from "../helpers/fake_login.ts";
import { loadNoteBody, loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { type Answer, fakeNoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";

// Values that must never reach a log record (Issue #344)
const REJECTED = "rejected-469-must-not-be-logged";
const ACCEPTED = "accepted-469-must-not-be-logged";
const CREDENTIALS = { username: "dev-469@example.com", password: "pw-469-must-not-be-logged" };

const TIMEOUT_SECONDS = 300;
const RECHECKS = (TIMEOUT_SECONDS * 1000) / loginWaits.samePageRecheckMs;
const USER = loadNoteResponse("current_user.json");
const UNAUTHENTICATED = loadNoteBody("current_user_unauthenticated.json");

const LOGGED_IN = { url: HOME_URL, sessionCookie: ACCEPTED };

const OTHER_FAILURES: [string, Answer][] = [
  ["HTTP 500", () => Response.json({}, { status: 500 })],
  ["HTTP 503 with the same body", () => Response.json(UNAUTHENTICATED, { status: 503 })],
  ["HTTP 404 with the same body", () => Response.json(UNAUTHENTICATED, { status: 404 })],
  [
    "another code with the same text",
    () => Response.json({ error: { code: "other", message: "ユーザーが見つかりません" } }),
  ],
  ["a text without a code", () => Response.json({ error: "ユーザーが見つかりません" })],
  ["another shape", () => Response.json({ data: {} })],
  ["a body that is not JSON", () => new Response("<html>")],
];

test("only the recorded answer for a logged-out client is NOT_AUTHENTICATED", async () => {
  fakeNoteCom().answer(CURRENT_USER, UNAUTHENTICATED);

  const error = await noteApiError(() => getCurrentUser({ [SESSION_COOKIE]: "s" }));

  expect(error.code).toBe(ErrorCode.NOT_AUTHENTICATED);
  expect(error.message).toBe("ユーザー情報の取得に失敗しました: ユーザーが見つかりません");
});

/** Issue #469 */
describe("the saved session", () => {
  test("opens the login page for a manual login when it is rejected", async () => {
    const page = new LoginPage([LOGGED_IN]);

    const session = await new FakeLogin(page, savedSession(REJECTED)).accept(ACCEPTED).login();

    expect(page.visited).toEqual([HOME_URL, LOGIN_URL, SETTINGS_URL]);
    expect(page.cleared).toBe(1);
    expect(session.cookies).toEqual({ [SESSION_COOKIE]: ACCEPTED });
    expect<unknown>(session.username).toBe(USER.data.urlname);
  });

  test("goes on with the automatic login when it is rejected", async () => {
    const page = new LoginPage([LOGGED_IN]);
    const login = new FakeLogin(page, savedSession(REJECTED)).accept(ACCEPTED);

    const session = await login.login({ timeout: TIMEOUT_SECONDS, credentials: CREDENTIALS });

    expect(page.visited).toEqual([HOME_URL, LOGIN_URL, SETTINGS_URL]);
    expect(page.cleared).toBe(1);
    expect(session.cookies).toEqual({ [SESSION_COOKIE]: ACCEPTED });
  });

  test("without the session cookie is a logged-out browser", async () => {
    const page = new LoginPage([LOGGED_IN]);
    const cookies = { note_gql_auth_token: "t" };
    const saved = new Session({ cookies, userId: "1", username: "u", expiresAt: null, createdAt: 1 });

    const session = await new FakeLogin(page, saved).accept(ACCEPTED).login();

    expect(page.visited).toEqual([HOME_URL, LOGIN_URL, SETTINGS_URL]);
    expect(session.cookies).toEqual({ [SESSION_COOKIE]: ACCEPTED });
  });

  test("is kept without the login page when it is accepted", async () => {
    const page = new LoginPage();

    const session = await new FakeLogin(page, savedSession(ACCEPTED)).accept(ACCEPTED).login();

    expect(page.visited).toEqual([HOME_URL, SETTINGS_URL]);
    expect(page.cleared).toBe(0);
    expect(session.cookies).toEqual({ [SESSION_COOKIE]: ACCEPTED });
  });

  test.each(OTHER_FAILURES)("keeps its cookies when note.com answers with %s", async (_, answer) => {
    const page = new LoginPage([LOGGED_IN]);
    const login = new FakeLogin(page, savedSession(REJECTED));
    login.noteCom.answerWith(CURRENT_USER, answer);

    expect((await noteApiError(() => login.login())).code).toBe(ErrorCode.API_ERROR);

    expect(page.visited).toEqual([HOME_URL]);
    expect(page.cleared).toBe(0);
  });

  test("keeps its cookies when note.com cannot be reached", async () => {
    const page = new LoginPage([LOGGED_IN]);
    const login = new FakeLogin(page, savedSession(REJECTED));
    login.noteCom.fail(CURRENT_USER, "ECONNREFUSED");

    await errorOf(TransportError, () => login.login());

    expect(page.visited).toEqual([HOME_URL]);
    expect(page.cleared).toBe(0);
  });

  test("does not reach the log", async () => {
    const logs = captureLogs();
    const steps = [{ url: `${HOME_URL}?code=${CREDENTIALS.password}` }, { url: LOGIN_URL }, LOGGED_IN];

    await new FakeLogin(new LoginPage(steps), savedSession(REJECTED)).accept(ACCEPTED).login();

    expect(logs.text).not.toBe("");
    for (const secret of [REJECTED, ACCEPTED, CREDENTIALS.password]) expect(logs.text).not.toContain(secret);
  });
});

/** Leaving the login page ends the wait only when note.com accepts the cookies. */
describe("the wait for a manual login", () => {
  test("goes on when the user goes to the home page without logging in", async () => {
    const page = new LoginPage([{ url: HOME_URL, sessionCookie: "anonymous" }, { url: LOGIN_URL }, LOGGED_IN]);
    const login = new FakeLogin(page, null).accept(ACCEPTED);

    const session = await login.login();

    expect(session.cookies).toEqual({ [SESSION_COOKIE]: ACCEPTED });
    // The account settings page, which redirects a logged-out browser, is opened only once logged in
    expect(page.visited).toEqual([LOGIN_URL, SETTINGS_URL]);
    // The first home page, the second one, and the cookies that go into the session
    expect(login.asked).toBe(3);
  });

  test("does not ask about a browser without the session cookie", async () => {
    const page = new LoginPage([{ url: HOME_URL }, { url: LOGIN_URL }, LOGGED_IN]);
    const login = new FakeLogin(page, null).accept(ACCEPTED);

    await login.login();

    expect(login.asked).toBe(2);
  });

  test("notices a login that does not change the URL", async () => {
    const page = new LoginPage([{ url: HOME_URL, sessionCookie: REJECTED }]);
    const login = new FakeLogin(page, null);
    login.noteCom.answerWith(CURRENT_USER, () => Response.json(login.asked <= 2 ? UNAUTHENTICATED : USER));
    const started = page.nowMs;

    const session = await login.login();

    expect<unknown>(session.username).toBe(USER.data.urlname);
    expect(page.nowMs - started).toBe(2 * loginWaits.samePageRecheckMs);
  });

  test("ends at the limit, with few requests", async () => {
    const page = new LoginPage([{ url: HOME_URL, sessionCookie: REJECTED }]);
    const login = new FakeLogin(page, null).accept(ACCEPTED);
    const started = page.nowMs;

    const error = await errorOf(TimeoutError, () => login.login());

    expect(error.message).toContain(`Login not completed within ${TIMEOUT_SECONDS} seconds`);
    expect(page.nowMs - started).toBe(TIMEOUT_SECONDS * 1000);
    expect(login.asked).toBe(RECHECKS);
  });

  test("sends no request while on the login page", async () => {
    const page = new LoginPage();
    const login = new FakeLogin(page, null).accept(ACCEPTED);
    const started = page.nowMs;

    await errorOf(TimeoutError, () => login.login());

    expect(page.nowMs - started).toBe(TIMEOUT_SECONDS * 1000);
    expect(login.asked).toBe(0);
  });

  test.each(OTHER_FAILURES)("ends when note.com answers with %s", async (_, answer) => {
    const page = new LoginPage([{ url: HOME_URL, sessionCookie: REJECTED }, { url: LOGIN_URL }, LOGGED_IN]);
    const login = new FakeLogin(page, null);
    login.noteCom.answerWith(CURRENT_USER, answer);

    expect((await noteApiError(() => login.login())).code).toBe(ErrorCode.API_ERROR);

    expect(login.asked).toBe(1);
  });
});
