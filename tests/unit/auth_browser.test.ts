import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { USER_AGENT } from "../../src/api/client.ts";
import * as auth from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { ErrorCode, LoginError, NoteAPIError, notesOf, TimeoutError } from "../../src/errors.ts";
import { DEFAULT_TIMEOUT_MS } from "../../src/http.ts";
import { CURRENT_USER, FakeLogin, HOME_URL, LOGIN_URL, LoginPage, SESSION_COOKIE } from "../helpers/fake_login.ts";
import { changed, loadNoteBody, loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";

// Values that must never reach a log record (Issue #344)
const EMAIL = "dev-344@example.com";
const PASSWORD = "pw-344-must-not-be-logged";
const SESSION_VALUE = "session-344-must-not-be-logged";
const XSRF_VALUE = "xsrf-344-must-not-be-logged";
const QUERY_VALUE = "code-344-must-not-be-logged";

const CREDENTIALS = { username: EMAIL, password: PASSWORD };
const USER = { id: 344, urlname: "user344" };
const SOURCE = readFileSync(join(import.meta.dir, "../../src/auth/browser.ts"), "utf8");

/** A page whose URLs carry a query, going through the automatic login. */
function pageOfAutomaticLogin(): LoginPage {
  const page = new LoginPage();
  page.redirect = (url) => `${url}?code=${QUERY_VALUE}`;
  page.onSubmit = () => {
    page.url = `${HOME_URL}?code=${QUERY_VALUE}`;
  };
  page.setCookie(SESSION_COOKIE, SESSION_VALUE);
  page.setCookie("XSRF-TOKEN", XSRF_VALUE);
  return page;
}

function fakeLogin(page: LoginPage = pageOfAutomaticLogin()): FakeLogin {
  spyOn(auth, "getCurrentUser").mockResolvedValue(USER);
  return new FakeLogin(page, null);
}

test("no placeholder stands in for the user", () => {
  expect(SOURCE).not.toContain('"unknown"');
});

test("a corrupted session stops the login and is reported", async () => {
  // Issue #282
  const message = "壊れています。note_logout で削除してください";
  const error = new NoteAPIError({ code: ErrorCode.SESSION_CORRUPTED, message });
  const login = fakeLogin();
  spyOn(SessionManager.prototype, "load").mockRejectedValue(error);

  expect(await noteApiError(() => login.login())).toBe(error);
});

describe("the current user", () => {
  const cookies = { [SESSION_COOKIE]: "s" };

  test("is read with its ID and urlname", async () => {
    const body = loadNoteResponse("current_user.json");
    const noteCom = fakeNoteCom().answer(CURRENT_USER, body);
    const fetched = spyOn(globalThis, "fetch");

    const user = await auth.getCurrentUser(cookies, "x");

    expect<unknown>(user.id).toBe(body.data.id);
    expect<unknown>(user.urlname).toBe(body.data.urlname);
    expect(noteCom.calls).toEqual([CURRENT_USER]);
    const { headers } = noteCom.requestOf(CURRENT_USER);
    expect(headers.get("cookie")).toBe(`${SESSION_COOKIE}=s`);
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("user-agent")).toBe(USER_AGENT);
    expect(fetched.mock.calls[0]?.[1]).toMatchObject({ timeout: DEFAULT_TIMEOUT_MS });
  });

  test.each(["id", "urlname"])("without %s is an error", async (missing) => {
    fakeNoteCom().answer(CURRENT_USER, changed(loadNoteResponse("current_user.json"), ["data", missing]));

    expect((await noteApiError(() => auth.getCurrentUser(cookies))).message).toContain(`data.${missing}`);
  });

  test("that is not logged in is reported", async () => {
    fakeNoteCom().answer(CURRENT_USER, loadNoteBody("current_user_unauthenticated.json"));

    expect((await noteApiError(() => auth.getCurrentUser(cookies))).message).toContain("ユーザーが見つかりません");
  });

  test("is not read from an HTTP error", async () => {
    fakeNoteCom().answer(CURRENT_USER, {}, 500);

    expect((await noteApiError(() => auth.getCurrentUser(cookies))).details.status_code).toBe(500);
  });

  test("has no other source", () => {
    for (const removed of ["getUserFromBrowser", "/api/v1/stats/pv", "/api/v2/self"]) {
      expect(SOURCE).not.toContain(removed);
    }
  });

  test("is asked for with the XSRF token", async () => {
    const noteCom = fakeNoteCom().answer(CURRENT_USER, loadNoteResponse("current_user.json"));

    await auth.getCurrentUser(cookies, "token-392");

    expect(noteCom.requestOf(CURRENT_USER).headers.get("x-xsrf-token")).toBe("token-392");
  });

  test.each([
    ["omitted", undefined],
    ["null", null],
  ])("is asked for without the header when the token is %s", async (_, token) => {
    const noteCom = fakeNoteCom().answer(CURRENT_USER, loadNoteResponse("current_user.json"));

    await auth.getCurrentUser(cookies, token);

    expect(noteCom.requestOf(CURRENT_USER).headers.has("x-xsrf-token")).toBe(false);
  });
});

test("no credential reaches the log", async () => {
  const logs = captureLogs();

  await fakeLogin().login({ timeout: 1, credentials: CREDENTIALS });

  for (const secret of [EMAIL, PASSWORD, SESSION_VALUE, XSRF_VALUE, QUERY_VALUE]) {
    expect(logs.text).not.toContain(secret);
  }
  // Cookie names, URL paths and the public user name stay for investigating a login
  expect(logs.text).toContain(SESSION_COOKIE);
  expect(logs.text).toContain("https://note.com/settings/account");
  expect(logs.text).toContain(USER.urlname);
});

/** Issue #343 */
describe("the browser is closed", () => {
  test("after the last operation of a login that succeeds", async () => {
    const login = fakeLogin();

    await login.login({ timeout: 1, credentials: CREDENTIALS });

    expect(login.events).toEqual(["launch", "cookies", "close"]);
  });

  test("when a manual login times out", async () => {
    const login = fakeLogin(new LoginPage());

    const error = await errorOf(TimeoutError, () => login.login({ timeout: 1 }));

    expect(error.message).toContain("Login not completed within 1 seconds");
    expect(login.events).toEqual(["launch", "close"]);
  });

  test("when an automatic login fails", async () => {
    const page = pageOfAutomaticLogin();
    page.hasForm = false;
    const login = fakeLogin(page);

    const error = await errorOf(LoginError, () => login.login({ timeout: 1, credentials: CREDENTIALS }));

    expect(error.code).toBe("FORM_NOT_FOUND");
    expect(login.events).toEqual(["launch", "close"]);
  });

  test("when the user cannot be read", async () => {
    const message = "ユーザー情報の取得に失敗しました（HTTP 500）";
    const error = new NoteAPIError({ code: ErrorCode.API_ERROR, message });
    const login = fakeLogin();
    spyOn(auth, "getCurrentUser").mockRejectedValue(error);

    expect(await noteApiError(() => login.login({ timeout: 1, credentials: CREDENTIALS }))).toBe(error);

    expect(login.events).toEqual(["launch", "cookies", "close"]);
  });
});

/** Issue #351 */
describe("a failure to close the browser", () => {
  const closeError = new Error("browser close failed");
  let login: FakeLogin;

  beforeEach(() => {
    login = fakeLogin();
    login.closeBrowser = () => {
      throw closeError;
    };
  });

  test("is noted on the error of a failed login", async () => {
    const logs = captureLogs();
    const message = "ユーザー情報の取得に失敗しました（HTTP 500）";
    const loginError = new NoteAPIError({ code: ErrorCode.API_ERROR, message });
    spyOn(auth, "getCurrentUser").mockRejectedValue(loginError);

    const error = await noteApiError(() => login.login({ timeout: 1, credentials: CREDENTIALS }));

    expect(error).toBe(loginError);
    expect(notesOf(error)).toEqual(["Closing the browser also failed: Error: browser close failed"]);
    expect(logs.text).toContain("Error: browser close failed");
  });

  test("is thrown after a login that succeeded", async () => {
    expect(await errorOf(Error, () => login.login({ timeout: 1, credentials: CREDENTIALS }))).toBe(closeError);
  });
});

/** Issue #392 */
describe("the XSRF token of the browser", () => {
  test("may be missing", async () => {
    const page = pageOfAutomaticLogin();
    page.cookies = page.cookies.filter(({ name }) => name !== "XSRF-TOKEN");
    const login = fakeLogin(page);

    const session = await login.login({ timeout: 1, credentials: CREDENTIALS });

    const cookies = { [SESSION_COOKIE]: SESSION_VALUE };
    expect(auth.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(auth.getCurrentUser).toHaveBeenCalledWith(cookies, undefined, undefined);
    expect(session.cookies).toEqual(cookies);
    expect(session.userId).toBe(String(USER.id));
    expect(login.events).toEqual(["launch", "cookies", "close"]);
  });

  test("is sent to note.com and kept in the session", async () => {
    const session = await fakeLogin().login({ timeout: 1, credentials: CREDENTIALS });

    const cookies = { [SESSION_COOKIE]: SESSION_VALUE, "XSRF-TOKEN": XSRF_VALUE };
    expect(auth.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(auth.getCurrentUser).toHaveBeenCalledWith(cookies, XSRF_VALUE, undefined);
    expect(session.cookies["XSRF-TOKEN"]).toBe(XSRF_VALUE);
  });
});

describe("the login pages", () => {
  test.each([LOGIN_URL, `${LOGIN_URL}?redirectPath=%2F`, `${HOME_URL}signup/form`, "https://accounts.google.com/"])(
    "include %s, or it is not of note.com",
    (url) => expect(auth.isOutsideLoginPages(url)).toBe(false),
  );

  test("do not include the page of a user whose name begins like theirs", () => {
    expect(auth.isOutsideLoginPages(`${HOME_URL}login_user`)).toBe(true);
  });
});
