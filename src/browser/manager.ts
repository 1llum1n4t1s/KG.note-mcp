import { type Browser, type BrowserContext, chromium, type LaunchOptions, type Page } from "playwright-core";
import { ErrorCode, NoteAPIError } from "../errors.ts";
import { closeAll } from "../utils/cleanup.ts";
import { Lock } from "../utils/lock.ts";
import { getHeadlessMode } from "./config.ts";

const INSTALL_COMMAND = "bun x playwright-core install chromium";

/**
 * Launches the Chromium of Playwright.
 *
 * Signals are left to this process: the handlers of Playwright would end it once the browser
 * is closed, before it has closed the rest.
 *
 * @throws An error that tells how to install Chromium if it is missing, otherwise the one of Playwright
 */
export async function launchChromium(
  options: Omit<LaunchOptions, "handleSIGINT" | "handleSIGTERM" | "handleSIGHUP">,
): Promise<Browser> {
  try {
    return await chromium.launch({ ...options, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("Executable doesn't exist")) throw error;
    const message = `Playwright の Chromium が入っていません。次のコマンドで入れてください: ${INSTALL_COMMAND}`;
    throw new Error(message, { cause: error });
  }
}

export interface PageOptions {
  /**
   * Whether to open no window; by default as `NOTE_MCP_TEST_HEADLESS` tells. Ignored if the browser is already open:
   * call `close` first to change it.
   */
  readonly headless?: boolean;
  /** The `logoutCount` noted before the session was read for which the page is. */
  readonly logoutCount?: number;
}

/**
 * The browser of Playwright, which the previews share, and a login where it needs one.
 *
 * The owner closes it with `close`: the server does so when it stops.
 */
export class BrowserManager {
  static #instance: BrowserManager | null = null;

  /**
   * Held by a preview from before it gets the page until the navigation has ended, since a second navigation would cut
   * the first. `getPage` and `close` do not take it, so that a login and the stop of the server do not wait for a
   * preview.
   */
  readonly navigationLock: Lock = new Lock();

  readonly #lock = new Lock();
  #browser: Browser | null = null;
  #context: BrowserContext | null = null;
  #page: Page | null = null;
  /** Playwright does not call a crashed page closed. */
  #pageCrashed = false;
  #isLoggingIn = false;
  #logoutCount = 0;

  /** Returns the only instance of this process. */
  static getInstance(): BrowserManager {
    BrowserManager.#instance ??= new BrowserManager();
    return BrowserManager.#instance;
  }

  /**
   * How many logouts there were.
   *
   * A preview notes it before the session is read, so that it does not open the browser with the cookies of an account
   * that is logged out meanwhile.
   */
  get logoutCount(): number {
    return this.#logoutCount;
  }

  /**
   * Keeps the browser for a login until work ends.
   *
   * Meanwhile `getPage` and a second login are refused. They do not wait for the login, which may take minutes. `close`
   * is not refused, because the server closes the browser when it stops.
   *
   * @param work Gets the function that opens the page for the login, with a window
   * @throws {NoteAPIError} `LOGIN_IN_PROGRESS` if a login has the browser already
   */
  async runLogin<T>(work: (openPage: () => Promise<Page>) => Promise<T>): Promise<T> {
    this.requireNoLogin();
    this.#isLoggingIn = true;
    try {
      return await work(() => this.#lock.run(() => this.#openPage({ headless: false })));
    } finally {
      this.#isLoggingIn = false;
    }
  }

  /** Throws a `NoteAPIError` with `LOGIN_IN_PROGRESS` during a login. */
  requireNoLogin(): void {
    if (!this.#isLoggingIn) return;
    throw new NoteAPIError({
      code: ErrorCode.LOGIN_IN_PROGRESS,
      message: "ログイン中のため、実行できません。ログインが終わってから、もう一度実行してください。",
    });
  }

  /** Throws a `NoteAPIError` with `NOT_AUTHENTICATED` if there was a logout since `logoutCount` was noted. */
  requireNoLogoutSince(logoutCount: number): void {
    if (this.#logoutCount === logoutCount) return;
    throw new NoteAPIError({
      code: ErrorCode.NOT_AUTHENTICATED,
      message:
        "プレビューを開いている途中でログアウトしたため、表示しませんでした。" +
        "note_login でログインしてから、もう一度実行してください。",
    });
  }

  /**
   * Returns the page, which is reused until it is closed or crashes.
   *
   * @throws {NoteAPIError} `LOGIN_IN_PROGRESS` during a login, or `NOT_AUTHENTICATED` if there was a logout since
   *   `logoutCount`
   * @throws The failure to close what is left of a crashed browser; the next call launches a new one
   */
  async getPage(options: PageOptions = {}): Promise<Page> {
    return await this.#lock.run(async () => {
      // With the lock held: a preview waiting for it could otherwise open the browser the login gets
      this.requireNoLogin();
      return await this.#openPage(options);
    });
  }

  async #openPage({ headless, logoutCount }: PageOptions): Promise<Page> {
    if (logoutCount !== undefined) this.requireNoLogoutSince(logoutCount);
    // A crashed browser opens no page any more. After a crash of the page only, the browser is replaced as well, so that
    // the crashed page is not left open in it
    if (this.#browser !== null && (this.#pageCrashed || !this.#browser.isConnected())) await this.#cleanUp();
    if (this.#page !== null && !this.#page.isClosed()) return this.#page;

    this.#browser ??= await launchChromium({ headless: headless ?? getHeadlessMode() });
    this.#context ??= await this.#browser.newContext();
    const page = await this.#context.newPage();
    page.on("crash", () => {
      // The notice of a page replaced meanwhile says nothing about the current one
      if (page === this.#page) this.#pageCrashed = true;
    });
    this.#page = page;
    if (logoutCount !== undefined) this.requireNoLogoutSince(logoutCount);
    return page;
  }

  /** Closes the browser. It is forgotten even if that fails, so that the next page does not get a half-closed one. */
  async #cleanUp(): Promise<void> {
    const browser = this.#browser;
    this.#browser = null;
    this.#context = null;
    this.#page = null;
    this.#pageCrashed = false;
    if (browser !== null) await closeAll([["Closing the browser", () => browser.close()]]);
  }

  /** Closes the browser, if it is open. Throws the failure to do so. */
  async close(): Promise<void> {
    await this.#lock.run(() => this.#cleanUp());
  }

  /**
   * Closes the browser for a logout, also for the previews that have not got their page yet.
   *
   * To be called as soon as the session was deleted, with no other await in between: a preview that read the session
   * before then has the `logoutCount` of before.
   *
   * A login that began while the session was being deleted is left alone: it has closed the browser of the previews
   * itself, and reads the session after the deletion.
   */
  async closeForLogout(): Promise<void> {
    this.#logoutCount++;
    if (!this.#isLoggingIn) await this.close();
  }
}
