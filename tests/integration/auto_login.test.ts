import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { errors } from "playwright-core";
import * as auth from "../../src/auth/browser.ts";
import { LoginError, notesOf } from "../../src/errors.ts";
import { BROWSER_CLOSED } from "../helpers/fake_chromium.ts";
import { FakeLogin, HOME_URL, LOGIN_URL, LoginPage } from "../helpers/fake_login.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";

const USER = { id: 123456, urlname: "testuser" };
const CREDENTIALS = { username: "test@example.com", password: "password123" };
const FILLED_IN = [
  'fill input[name="email"] test@example.com',
  'fill input[name="password"] password123',
  'click button[type="submit"]',
];

function loginPage(): LoginPage {
  const page = new LoginPage();
  page.onSubmit = () => {};
  page.setCookie("note_gql_auth_token", "token123");
  page.setCookie("_note_session_v5", "session456");
  return page;
}

function fakeLogin(page: LoginPage): FakeLogin {
  spyOn(auth, "getCurrentUser").mockResolvedValue(USER);
  return new FakeLogin(page, null);
}

describe("what keeps the automatic login from going on", () => {
  const byHand = "手動でログインしセッションを保存してください";

  test.each([
    ["recaptcha", "RECAPTCHA_DETECTED", "reCAPTCHA", byHand],
    ["two-factor", "TWO_FACTOR_REQUIRED", "二段階認証", byHand],
    ["error", "INVALID_CREDENTIALS", "認証情報", "ユーザー名とパスワードを確認してください"],
  ])("is reported: %s", async (selector, code, message, resolution) => {
    const page = loginPage();
    page.found = { [selector]: 1 };
    page.errorText = "パスワードが正しくありません";

    const error = await errorOf(LoginError, () => auth.checkLoginObstacles(page.asPage()));

    expect<string>(error.code).toBe(code);
    expect(error.message).toContain(message);
    expect(error.resolution).toBe(resolution);
  });

  test("is not an error message about something else", async () => {
    const page = loginPage();
    page.found = { error: 1 };
    page.errorText = "お知らせ";

    await auth.checkLoginObstacles(page.asPage());
  });

  test("may be nothing", async () => {
    await auth.checkLoginObstacles(loginPage().asPage());
  });
});

test("the form is filled in and sent", async () => {
  const page = loginPage();

  await auth.performAutoLogin(page.asPage(), CREDENTIALS);

  expect(page.formActions).toEqual(['wait input[name="email"] visible 10000', ...FILLED_IN, "wait networkidle 15000"]);
});

describe("a step that fails with the form filled in", () => {
  /** Playwright quotes what it fills in, the HTML of the elements, and the URL of a form that was sent as it is. */
  const quoted = `Call log: fill("${CREDENTIALS.password}") /login?email=${CREDENTIALS.username}`;
  const steps = [
    ["the address", 'fill input[name="email"]', "メールアドレス"],
    ["the password", 'fill input[name="password"]', "パスワード"],
    ["the button", "click", "送信"],
    ["the answer", "wait networkidle", "応答"],
    ["the obstacles", "read", "確認"],
    ["the redirect", "redirect", "リダイレクト"],
  ] as const;

  function failAt(step: string, failure: Error): LoginPage {
    const page = loginPage();
    page.found = { error: 1 };
    page.onFormAction = (action) => {
      if (action.startsWith(step)) throw failure;
    };
    page.onWaitForUrl = () => {
      if (step === "redirect") throw failure;
    };
    return page;
  }

  async function loginErrorOf(page: LoginPage): Promise<LoginError> {
    const logs = captureLogs();
    const error = await errorOf(LoginError, () => fakeLogin(page).login({ credentials: CREDENTIALS }));
    const shown = [logs.text, Bun.inspect(error), error.stack, error.resolution, ...notesOf(error)].join("\n");
    expect(shown).not.toContain(CREDENTIALS.password);
    expect(shown).not.toContain(CREDENTIALS.username);
    expect(error.cause).toBeUndefined();
    return error;
  }

  test.each(steps)("tells that it timed out, without the credentials: %s", async (_, step, name) => {
    const error = await loginErrorOf(failAt(step, new errors.TimeoutError(`Timeout exceeded. ${quoted}`)));

    expect(error.code).toBe("LOGIN_TIMEOUT");
    expect(error.message).toContain(name);
    expect(error.message).toContain("タイムアウト");
  });

  test.each(steps)("tells that it failed, without the credentials: %s", async (_, step, name) => {
    const error = await loginErrorOf(failAt(step, new Error(`strict mode violation. ${quoted}`)));

    expect(error.code).toBe("FORM_NOT_FOUND");
    expect(error.message).toContain(name);
    expect(error.message).not.toContain("タイムアウト");
  });

  test("tells that the browser was closed", async () => {
    const page = failAt("click", new Error(`${BROWSER_CLOSED} ${quoted}`));
    page.isClosed = true;

    expect((await loginErrorOf(page)).code).toBe("BROWSER_CLOSED");
  });

  test("is not reported in place of a cancellation", async () => {
    const page = loginPage();
    const cancellation = new AbortController();
    page.onFormAction = async (action) => {
      if (!action.startsWith("fill")) return;
      cancellation.abort();
      await Bun.sleep(1);
      throw new Error(`${BROWSER_CLOSED} ${quoted}`);
    };

    const login = fakeLogin(page).login({ credentials: CREDENTIALS, signal: cancellation.signal });

    expect(await errorOf(DOMException, () => login)).toBe(cancellation.signal.reason);
  });
});

describe("the login", () => {
  test("is automatic with credentials", async () => {
    const page = loginPage();
    page.steps.push({ url: HOME_URL });

    const session = await fakeLogin(page).login({ timeout: 60, credentials: CREDENTIALS });

    expect(session.userId).toBe(String(USER.id));
    expect(session.username).toBe("testuser");
    expect(page.formActions.filter((action) => !action.startsWith("wait"))).toEqual(FILLED_IN);
  });

  test("reports a reCAPTCHA", async () => {
    const page = loginPage();
    page.found = { recaptcha: 1 };

    const error = await errorOf(LoginError, () => fakeLogin(page).login({ timeout: 60, credentials: CREDENTIALS }));

    expect(error.code).toBe("RECAPTCHA_DETECTED");
  });

  test("reports that the login page does not end", async () => {
    const page = loginPage();

    const error = await errorOf(LoginError, () => fakeLogin(page).login({ timeout: 60, credentials: CREDENTIALS }));

    expect(error.code).toBe("LOGIN_TIMEOUT");
  });

  test("waits for the user without credentials", async () => {
    const page = loginPage();
    page.steps.push({ url: LOGIN_URL }, { url: HOME_URL });

    await fakeLogin(page).login({ timeout: 60 });

    expect(page.steps).toEqual([]);
    expect(page.formActions).toEqual([]);
  });
});
