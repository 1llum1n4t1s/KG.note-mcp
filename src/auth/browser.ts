import { errors, type Page } from "playwright-core";
import { cookieHeader, USER_AGENT } from "../api/client.ts";
import {
  type CurrentUser,
  currentUserResponse,
  extractNoteError,
  extractNoteErrorCode,
  parseResponse,
} from "../api/responses.ts";
import { type ChromeCookie, closedError, findChrome, type LoginChrome, withLoginChrome } from "../browser/chrome.ts";
import { sessionBrowserCookies } from "../browser/cookies.ts";
import { BrowserManager } from "../browser/manager.ts";
import { ErrorCode, LoginError, NoteAPIError, TimeoutError } from "../errors.ts";
import { type HttpResponse, sendRequest } from "../http.ts";
import { getLogger } from "../logger.ts";
import { Session, XSRF_COOKIE } from "../models.ts";
import { closeAll } from "../utils/cleanup.ts";
import { urlWithoutQuery } from "../utils/urls.ts";
import { monotonicMs, sleep, untilAborted } from "../utils/wait.ts";
import { SessionManager } from "./session.ts";

const logger = getLogger("auth/browser");

export const NOTE_LOGIN_URL = "https://note.com/login";
export const NOTE_HOME_URL = "https://note.com/";
export const NOTE_ACCOUNT_SETTINGS_URL = "https://note.com/settings/account";
export const NOTE_CURRENT_USER_URL = "https://note.com/api/v1/current_user";

const CURRENT_USER_OPERATION = "ユーザー情報の取得";

/**
 * `error.code` of current_user, with HTTP 2xx, when the cookies belong to no logged-in user
 * (tests/fixtures/note_responses/current_user_unauthenticated.json).
 */
const NOT_LOGGED_IN_ERROR_CODE = "not_found";

/** First parts of the paths of note.com's login-related pages, such as /login and /signup/form. */
const LOGIN_PATHS: ReadonlySet<string | undefined> = new Set(["login", "signup", "auth", "oauth"]);

const REQUIRED_COOKIES: readonly string[] = ["_note_session_v5"];
/** note.com sets `note_gql_auth_token` only when it needs it. */
const OPTIONAL_COOKIES: readonly string[] = ["note_gql_auth_token", XSRF_COOKIE];
/**
 * Domains of the cookies a browser sends to https://note.com: set for the host only, or with Domain=note.com. Those of
 * a subdomain are not sent there.
 */
const NOTE_COOKIE_DOMAINS: ReadonlySet<string> = new Set(["note.com", ".note.com"]);

const DEFAULT_LOGIN_TIMEOUT_SECONDS = 300;

/** The waits of a login in milliseconds. */
export const loginWaits = {
  /** How long a logged-out page outside the login pages may stay unchanged before note.com is asked again. */
  samePageRecheckMs: 30_000,
  /** How often the open pages of Chrome are looked at during a manual login. */
  chromePollMs: 1_000,
  /** How long note.com may take to set its last cookies after a login. */
  settleMs: 1_000,
};

const EMAIL_SELECTOR = 'input[name="email"]';
const PASSWORD_SELECTOR = 'input[name="password"]';
const SUBMIT_SELECTOR = 'button[type="submit"]';
const RECAPTCHA_SELECTOR = '[class*="recaptcha"], iframe[src*="recaptcha"]';
const TWO_FACTOR_SELECTOR = '[data-testid="two-factor"], input[name="otp"], input[placeholder*="認証コード"]';
const ERROR_SELECTOR = '[class*="error"], [class*="alert"]';
const EMAIL_INPUT_TIMEOUT_MS = 10_000;
const NETWORK_IDLE_TIMEOUT_MS = 15_000;
const REDIRECT_TIMEOUT_MS = 15_000;

type Cookies = Readonly<Record<string, string>>;
type NamedCookie = Pick<ChromeCookie, "name" | "value">;

/** What an automatic login fills in. */
export interface Credentials {
  /** The e-mail address. */
  readonly username: string;
  readonly password: string;
}

export interface LoginOptions {
  /** How long to wait for a manual login, in seconds. */
  readonly timeout?: number;
  /** Logs in with them instead of waiting for the user. */
  readonly credentials?: Credentials;
  /** Cancels the login. The browser is closed then as well. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Picks the cookies of a session from those of a browser.
 *
 * @throws If a required cookie is missing
 */
export function extractSessionCookies(cookies: readonly NamedCookie[]): Record<string, string> {
  const wanted = new Set([...REQUIRED_COOKIES, ...OPTIONAL_COOKIES]);
  const result = Object.fromEntries(cookies.filter(({ name }) => wanted.has(name)).map((c) => [c.name, c.value]));
  for (const required of REQUIRED_COOKIES) {
    if (!(required in result)) throw new Error(`Missing required cookie: ${required}`);
  }
  return result;
}

/**
 * Gets the logged-in user from GET /api/v1/current_user.
 *
 * The only source of the user. The statistics and v2 "self" endpoints used before no longer return it (measured
 * 2026-11-30), and v2/current_user also returns the e-mail address.
 *
 * @param xsrfToken Sent as X-XSRF-TOKEN only when given; a real login has none
 * @throws {NoteAPIError} `NOT_AUTHENTICATED` if note.com answers that the cookies belong to no logged-in user,
 *   `API_ERROR` for any other error or a response without id or urlname
 * @throws {TransportError} If there is no response
 */
export async function getCurrentUser(
  cookies: Cookies,
  xsrfToken: string | null = null,
  signal?: AbortSignal,
): Promise<CurrentUser> {
  const response = await sendRequest(NOTE_CURRENT_USER_URL, {
    headers: {
      Cookie: cookieHeader(cookies),
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      ...(xsrfToken ? { "X-XSRF-TOKEN": xsrfToken } : {}),
    },
    ...(signal && { signal }),
  });
  const body = jsonOf(response);
  const details = { status_code: response.status, response: body };
  if (!response.ok) {
    const noteError = extractNoteError(body);
    const message = `${CURRENT_USER_OPERATION}に失敗しました（HTTP ${response.status}）${noteError ? `: ${noteError}` : ""}`;
    throw new NoteAPIError({ code: ErrorCode.API_ERROR, message, details });
  }
  // Not decided for HTTP error statuses: a 404 may as well mean that the endpoint is gone
  if (extractNoteErrorCode(body) === NOT_LOGGED_IN_ERROR_CODE) {
    const message = `${CURRENT_USER_OPERATION}に失敗しました: ${extractNoteError(body)}`;
    throw new NoteAPIError({ code: ErrorCode.NOT_AUTHENTICATED, message, details });
  }
  return parseResponse(currentUserResponse, body, CURRENT_USER_OPERATION).data;
}

function jsonOf(response: HttpResponse): unknown {
  try {
    return response.json();
  } catch (cause) {
    throw new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message: `${CURRENT_USER_OPERATION}の応答が JSON ではありません（HTTP ${response.status}）`,
      details: { status_code: response.status },
      cause,
    });
  }
}

/**
 * Gets the user the cookies of a session belong to. Throws as `getCurrentUser`.
 *
 * A missing XSRF-TOKEN is not an error: on the development account (2026-12-02) the browser had no such cookie after
 * logging in (two logins), and the 165 e2e tests, including creating, updating and deleting drafts, passed without it.
 * Requiring it (Issue #349) made every login fail and was reverted (Issue #392).
 */
export async function readUser(cookies: Cookies, signal?: AbortSignal): Promise<CurrentUser> {
  return await getCurrentUser(cookies, cookies[XSRF_COOKIE], signal);
}

/**
 * Returns the cookies note.com gets from a browser.
 *
 * The browser also holds those of the sites an external login goes through, which may have the same names; they must be
 * neither saved nor sent to note.com.
 */
function noteCookies(cookies: readonly ChromeCookie[]): NamedCookie[] {
  return cookies.filter(({ domain }) => NOTE_COOKIE_DOMAINS.has(domain)).map(({ name, value }) => ({ name, value }));
}

async function readPageCookies(page: Page): Promise<NamedCookie[]> {
  return noteCookies(await page.context().cookies());
}

/**
 * Asks note.com whether the cookies belong to a logged-in user. The URL does not tell: https://note.com/ opens logged
 * out as well (Issue #469).
 *
 * @throws As `getCurrentUser`, except if nobody is logged in
 */
async function isLoggedIn(cookies: readonly NamedCookie[], signal: AbortSignal | undefined): Promise<boolean> {
  const names = new Set(cookies.map(({ name }) => name));
  if (!REQUIRED_COOKIES.every((name) => names.has(name))) {
    logger.info("The browser has no session cookie");
    return false;
  }
  try {
    await readUser(extractSessionCookies(cookies), signal);
  } catch (error) {
    if (!(error instanceof NoteAPIError) || error.code !== ErrorCode.NOT_AUTHENTICATED) throw error;
    logger.info("note.com does not accept the browser's cookies as logged in");
    return false;
  }
  return true;
}

/**
 * Tells whether the URL is a note.com page other than the login-related ones.
 *
 * Tells only when a login may have ended, not that it did. The first part of the path decides: a user's page may begin
 * with the same letters, and a query may hold the URL of a login page.
 */
export function isOutsideLoginPages(url: string): boolean {
  if (!url.startsWith(NOTE_HOME_URL)) return false;
  const result = !LOGIN_PATHS.has(new URL(url).pathname.split("/")[1]);
  logger.debug(`isOutsideLoginPages(${urlWithoutQuery(url)}) = ${result}`);
  return result;
}

function loginTimeout(seconds: number, cause?: unknown): TimeoutError {
  return new TimeoutError(`Login not completed within ${seconds} seconds`, cause === undefined ? undefined : { cause });
}

/**
 * Waits until the user has logged in through the page of Playwright.
 *
 * note.com is asked when the page is outside the login pages: once after each change of the URL, and every
 * `loginWaits.samePageRecheckMs` while it stays the same.
 *
 * @param timeout In seconds
 * @throws {TimeoutError} If the user has not logged in by then
 * @throws As `isLoggedIn`
 */
export async function waitForManualLogin(page: Page, timeout: number, signal?: AbortSignal): Promise<void> {
  const deadline = monotonicMs() + timeout * 1000;
  const remainingMs = (): number => {
    const remaining = deadline - monotonicMs();
    // Not passed on to Playwright, which reads a timeout of 0 as no timeout
    if (remaining <= 0) throw loginTimeout(timeout);
    return remaining;
  };

  while (true) {
    try {
      const outside = page.waitForURL((url) => isOutsideLoginPages(url.href), { timeout: remainingMs() });
      await untilAborted(outside, signal);
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw loginTimeout(timeout, error);
    }
    const checkedUrl = page.url();
    if (await isLoggedIn(await readPageCookies(page), signal)) return;
    logger.info(`Not logged in at ${urlWithoutQuery(checkedUrl)}, waiting on`);

    const checkedHref = URL.parse(checkedUrl)?.href;
    try {
      const changed = page.waitForURL((url) => url.href !== checkedHref, {
        timeout: Math.min(remainingMs(), loginWaits.samePageRecheckMs),
      });
      await untilAborted(changed, signal);
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      // No failure: a login that ends on the same URL is noticed only by asking again
      logger.debug("The URL did not change, asking note.com again");
    }
  }
}

/**
 * Waits until the user has logged in through Chrome, and returns the cookies note.com accepted.
 *
 * Chrome is only asked for the URLs of its pages until one is outside the login pages; reading the cookies connects to
 * it. note.com is then asked as in `waitForManualLogin`.
 *
 * @param timeout In seconds
 * @throws {TimeoutError} If the user has not logged in by then
 * @throws {LoginError} `BROWSER_CLOSED` if the user closes Chrome
 * @throws As `isLoggedIn`
 */
export async function waitForChromeLogin(
  chrome: LoginChrome,
  timeout: number,
  signal?: AbortSignal,
): Promise<NamedCookie[]> {
  const deadline = monotonicMs() + timeout * 1000;
  let askedUrls: readonly string[] = [];
  let askedAt = Number.NEGATIVE_INFINITY;
  while (monotonicMs() < deadline) {
    const urls = (await chrome.pageUrls(signal)).filter(isOutsideLoginPages);
    const now = monotonicMs();
    if (urls.length > 0 && (!Bun.deepEquals(urls, askedUrls) || now - askedAt >= loginWaits.samePageRecheckMs)) {
      const cookies = noteCookies(await chrome.readCookies(signal));
      if (await isLoggedIn(cookies, signal)) return cookies;
      askedAt = now;
    }
    askedUrls = urls;
    await sleep(loginWaits.chromePollMs, signal);
  }
  throw loginTimeout(timeout);
}

/**
 * Looks for what keeps an automatic login from going on.
 *
 * @throws {LoginError} `RECAPTCHA_DETECTED`, `TWO_FACTOR_REQUIRED` or `INVALID_CREDENTIALS`
 */
export async function checkLoginObstacles(page: Page): Promise<void> {
  if ((await page.locator(RECAPTCHA_SELECTOR).count()) > 0) {
    throw new LoginError(
      "RECAPTCHA_DETECTED",
      "reCAPTCHAが検出されました",
      "手動でログインしセッションを保存してください",
    );
  }
  if ((await page.locator(TWO_FACTOR_SELECTOR).count()) > 0) {
    throw new LoginError(
      "TWO_FACTOR_REQUIRED",
      "二段階認証が要求されています",
      "手動でログインしセッションを保存してください",
    );
  }
  const messages = page.locator(ERROR_SELECTOR);
  if ((await messages.count()) === 0) return;
  const text = (await messages.first().textContent()) ?? "";
  if (text.includes("パスワード") || text.includes("メールアドレス")) {
    throw new LoginError("INVALID_CREDENTIALS", "認証情報が無効です", "ユーザー名とパスワードを確認してください");
  }
}

/**
 * Runs a step of the automatic login that may fail with the form filled in.
 *
 * The error of Playwright is not passed on, not even as the cause, which the log shows. It quotes the text to fill in,
 * the HTML of elements, and the URLs of the page, whose query holds the form if it is sent before the script of
 * note.com runs.
 *
 * @param step What was done, for the message
 * @throws {LoginError} That of the step, otherwise `LOGIN_TIMEOUT`, `BROWSER_CLOSED` or `FORM_NOT_FOUND`
 */
async function withFilledForm<T>(page: Page, step: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LoginError) throw error;
    const resolution = "認証情報を確認するか、手動でログインしてください";
    if (error instanceof errors.TimeoutError) {
      throw new LoginError("LOGIN_TIMEOUT", `${step}がタイムアウトしました`, resolution);
    }
    if (page.isClosed()) throw closedError();
    throw new LoginError("FORM_NOT_FOUND", `${step}に失敗しました`, resolution);
  }
}

/**
 * Fills in and sends the login form.
 *
 * @throws {LoginError} `FORM_NOT_FOUND` if there is none, or as `withFilledForm` and `checkLoginObstacles`
 */
export async function performAutoLogin(page: Page, { username, password }: Credentials): Promise<void> {
  const email = page.locator(EMAIL_SELECTOR);
  try {
    await email.waitFor({ state: "visible", timeout: EMAIL_INPUT_TIMEOUT_MS });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new LoginError(
      "FORM_NOT_FOUND",
      "ログインフォームが見つかりません",
      "note.comのログインページが正しく読み込まれていることを確認してください",
      { cause: error },
    );
  }
  await withFilledForm(page, "メールアドレスの入力", () => email.fill(username));
  await withFilledForm(page, "パスワードの入力", () => page.locator(PASSWORD_SELECTOR).fill(password));
  await withFilledForm(page, "ログインフォームの送信", () => page.locator(SUBMIT_SELECTOR).click());
  await withFilledForm(page, "ログインの応答の待機", () =>
    page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS }),
  );
  await withFilledForm(page, "ログイン結果の確認", () => checkLoginObstacles(page));
}

/** Reads the user the cookies belong to and creates the session. Throws as `getCurrentUser`. */
async function createSession(
  browserCookies: readonly NamedCookie[],
  signal: AbortSignal | undefined,
): Promise<Session> {
  logger.info(`Cookie names: ${browserCookies.map(({ name }) => name).join(", ")}`);
  const cookies = extractSessionCookies(browserCookies);
  const user = await readUser(cookies, signal);
  logger.info(`User info from API: ${user.urlname} (ID: ${user.id})`);
  return new Session({
    cookies,
    userId: String(user.id),
    username: user.urlname,
    expiresAt: null,
    createdAt: Math.floor(Date.now() / 1000),
  });
}

/**
 * Returns the cookies a second after the login: note.com may still set some on the page that follows it.
 *
 * @param accepted The cookies note.com accepted, returned if Chrome is closed before it can be read again
 */
async function readSettledCookies(
  chrome: LoginChrome,
  accepted: NamedCookie[],
  signal: AbortSignal | undefined,
): Promise<NamedCookie[]> {
  await sleep(loginWaits.settleMs, signal);
  try {
    return noteCookies(await chrome.readCookies(signal));
  } catch (error) {
    if (!(error instanceof LoginError) || error.code !== "BROWSER_CLOSED") throw error;
    logger.info("Chrome was closed after the login, using the cookies note.com accepted");
    return accepted;
  }
}

async function loadUsableSession(): Promise<Session | null> {
  const session = await new SessionManager().load();
  return session === null || session.isExpired() ? null : session;
}

async function loginInChrome(executable: string, timeout: number, signal: AbortSignal | undefined): Promise<Session> {
  const saved = await loadUsableSession();
  if (saved !== null) {
    const savedCookies = Object.entries(saved.cookies).map(([name, value]) => ({ name, value }));
    if (await isLoggedIn(savedCookies, signal)) {
      logger.info("The saved session is still accepted");
      return await createSession(savedCookies, signal);
    }
  }
  const login = async (chrome: LoginChrome): Promise<Session> => {
    logger.info("Waiting for user to complete login in Chrome...");
    const accepted = await waitForChromeLogin(chrome, timeout, signal);
    logger.info("Login detected!");
    return await createSession(await readSettledCookies(chrome, accepted, signal), signal);
  };
  return await withLoginChrome(executable, NOTE_LOGIN_URL, login, signal);
}

/** Opens the home page with the cookies of the saved session, and tells whether note.com accepts them. */
async function restoreSavedLogin(page: Page, signal: AbortSignal | undefined): Promise<boolean> {
  const saved = await loadUsableSession();
  if (saved === null || Object.keys(saved.cookies).length === 0) {
    logger.info("No saved session or session expired");
    return false;
  }
  logger.info(`Found a saved session, checking it at ${NOTE_HOME_URL}`);
  await page.context().addCookies(sessionBrowserCookies(saved.cookies));
  await page.goto(NOTE_HOME_URL, { waitUntil: "domcontentloaded" });
  if (await isLoggedIn(await readPageCookies(page), signal)) return true;
  logger.info("The saved session is no longer accepted, clearing its cookies...");
  await page.context().clearCookies();
  return false;
}

async function logInAutomatically(page: Page, credentials: Credentials): Promise<void> {
  logger.info("Attempting automatic login");
  await performAutoLogin(page, credentials);
  // The URL only tells that the form is done; the user read in the end decides
  if (isOutsideLoginPages(page.url())) return;
  await withFilledForm(page, "ログイン後のリダイレクト", () =>
    page.waitForURL((url) => isOutsideLoginPages(url.href), { timeout: REDIRECT_TIMEOUT_MS }),
  );
}

async function loginInPage(
  page: Page,
  timeout: number,
  credentials: Credentials | undefined,
  signal: AbortSignal | undefined,
): Promise<Session> {
  if (await restoreSavedLogin(page, signal)) {
    logger.info("Already logged in");
  } else {
    signal?.throwIfAborted();
    await page.goto(NOTE_LOGIN_URL, { waitUntil: "domcontentloaded" });
    logger.info(`Current URL after navigation: ${urlWithoutQuery(page.url())}`);
    if (credentials !== undefined) await logInAutomatically(page, credentials);
    else await waitForManualLogin(page, timeout, signal);
    logger.info("Login detected!");
  }
  signal?.throwIfAborted();
  // note.com sets its remaining cookies there
  await page.goto(NOTE_ACCOUNT_SETTINGS_URL, { waitUntil: "domcontentloaded" });
  await sleep(loginWaits.settleMs, signal);
  logger.info(`Account settings URL: ${urlWithoutQuery(page.url())}`);
  // Asked again, because the account settings page may have changed the cookies
  return await createSession(await readPageCookies(page), signal);
}

/**
 * Opens a browser for the login and returns the session.
 *
 * With credentials, logs in automatically in the Chromium of Playwright. Otherwise the user logs in, which ends when
 * note.com accepts the browser's cookies: in the installed Chrome, or in Chromium where Chrome is not installed. A
 * saved session that note.com still accepts is returned without a login.
 *
 * Does not save the session, which would overwrite the stored one before the caller can check whose it is (Issue #311).
 * The caller saves it, and if it has nothing to check, at once: a logout is refused only until this returns.
 *
 * Closes the browser when the login ends, whether it succeeds or fails: a window left open would also be used by the
 * next preview, which then ignores NOTE_MCP_TEST_HEADLESS (Issue #343).
 *
 * @throws {TimeoutError} If the login is not completed in time
 * @throws {LoginError} If an automatic login meets an obstacle, `BROWSER_CLOSED` if the user closes Chrome before the
 *   login ends, or `BROWSER_START_FAILED` if Chrome cannot be started
 * @throws {NoteAPIError} If the logged-in user cannot be read, or `LOGIN_IN_PROGRESS` if another login is under way,
 *   which is left alone
 * @throws {TransportError} If note.com cannot be reached
 * @throws The reason of the signal
 * @throws If closing the browser fails. After a failed login the error of the login is thrown instead, with that
 *   failure in its notes
 */
export async function loginWithBrowser(options: LoginOptions = {}): Promise<Session> {
  const { timeout = DEFAULT_LOGIN_TIMEOUT_SECONDS, credentials, signal } = options;
  const manager = BrowserManager.getInstance();
  const session = await manager.runLogin(async (openPage) => {
    logger.info("Closing existing browser...");
    await manager.close();
    signal?.throwIfAborted();
    let result: Session;
    try {
      // The automatic login fills in the form, so it needs the browser Playwright controls
      const chrome = credentials === undefined ? findChrome() : null;
      if (chrome !== null) {
        result = await loginInChrome(chrome, timeout, signal);
      } else {
        const login = async (): Promise<Session> => loginInPage(await openPage(), timeout, credentials, signal);
        result = await untilAborted(login(), signal);
      }
    } catch (error) {
      logger.info("Closing login browser...");
      await closeAll([["Closing the browser", () => manager.close()]], error);
      throw error;
    }
    logger.info("Closing login browser...");
    await manager.close();
    return result;
  });
  // Closing goes on although the login is cancelled; returned then, the session would still be saved
  signal?.throwIfAborted();
  return session;
}
