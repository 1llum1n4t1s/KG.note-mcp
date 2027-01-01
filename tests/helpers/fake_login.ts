import { spyOn } from "bun:test";
import { type Browser, type BrowserContext, chromium, errors, type Locator, type Page } from "playwright-core";
import { type LoginOptions, loginWithBrowser } from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import * as chrome from "../../src/browser/chrome.ts";
import { BrowserManager } from "../../src/browser/manager.ts";
import { Session } from "../../src/models.ts";
import * as wait from "../../src/utils/wait.ts";
import { loadNoteBody } from "./fixtures.ts";
import { fakeNoteCom, type NoteCom, type ReceivedRequest } from "./note_com.ts";

export const HOME_URL = "https://note.com/";
export const LOGIN_URL = "https://note.com/login";
export const SETTINGS_URL = "https://note.com/settings/account";
export const CURRENT_USER = "GET /api/v1/current_user";
export const SESSION_COOKIE = "_note_session_v5";

/** Where the user goes next, and the session cookie the browser then has, if it changes. */
export interface LoginStep {
  readonly url: string;
  readonly sessionCookie?: string;
}

interface PageCookie {
  name: string;
  value: string;
  domain: string;
}

/** A page whose URL changes only by goto and by the scripted steps of the user. The time passes only by its waits. */
export class LoginPage {
  nowMs = 1_000_000;
  url = "about:blank";
  cookies: PageCookie[] = [];
  cleared = 0;
  readonly visited: string[] = [];
  /** What was done with the form, such as `fill input[name="email"] dev@example.com`. */
  readonly formActions: string[] = [];
  /** How many elements of a selector there are, for the first one that contains the key. */
  found: Readonly<Record<string, number>> = {};
  errorText: string | null = null;
  hasForm = true;
  isClosed = false;
  /** Called instead of following the next step when the automatic login waits for its result. */
  onSubmit: () => void = () => this.#followNext();
  /** Called with each action on the form before it is done; it may throw as Playwright does. */
  onFormAction: (action: string) => void | Promise<void> = () => {};
  onWaitForUrl: () => void | Promise<void> = () => {};
  onReadCookies: () => void = () => {};
  /** Called with each URL that is opened, and returns the one it leads to. */
  redirect: (url: string) => string = (url) => url;

  constructor(readonly steps: LoginStep[] = []) {}

  setCookie(name: string, value: string, domain = ".note.com"): void {
    this.cookies = this.cookies.filter((cookie) => cookie.name !== name || cookie.domain !== domain);
    this.cookies.push({ name, value, domain });
  }

  #followNext(): boolean {
    const step = this.steps.shift();
    if (step === undefined) return false;
    this.url = step.url;
    if (step.sessionCookie !== undefined) this.setCookie(SESSION_COOKIE, step.sessionCookie);
    return true;
  }

  async #waitForUrl(matches: (url: URL) => boolean, { timeout }: { timeout: number }): Promise<void> {
    // Playwright reads a timeout of 0 as no timeout
    if (!(timeout > 0)) throw new Error(`The timeout is ${timeout}`);
    await this.onWaitForUrl();
    while (!matches(new URL(this.url))) {
      if (this.#followNext()) continue;
      this.nowMs += timeout;
      throw new errors.TimeoutError(`page.waitForURL: Timeout ${timeout}ms exceeded.`);
    }
  }

  #locator(selector: string): Locator {
    const count = Object.entries(this.found).find(([part]) => selector.includes(part))?.[1] ?? 0;
    const record = async (action: string): Promise<void> => {
      await this.onFormAction(action);
      this.formActions.push(action);
    };
    const locator = {
      waitFor: async (options: { state: string; timeout: number }) => {
        await record(`wait ${selector} ${options.state} ${options.timeout}`);
        if (!this.hasForm) throw new errors.TimeoutError("locator.waitFor: Timeout exceeded.");
      },
      fill: (text: string) => record(`fill ${selector} ${text}`),
      click: () => record(`click ${selector}`),
      count: async () => count,
      first: () => ({
        textContent: async () => {
          await this.onFormAction(`read ${selector}`);
          return this.errorText;
        },
      }),
    };
    return locator as unknown as Locator;
  }

  asPage(): Page {
    const context = {
      addCookies: async (cookies: PageCookie[]) => {
        for (const { name, value, domain } of cookies) this.setCookie(name, value, domain);
      },
      clearCookies: async () => {
        this.cleared++;
        this.cookies = [];
      },
      cookies: async () => {
        this.onReadCookies();
        return [...this.cookies];
      },
    };
    const page = {
      url: () => this.url,
      goto: async (url: string) => {
        this.visited.push(url);
        this.url = this.redirect(url);
      },
      waitForURL: (matches: (url: URL) => boolean, options: { timeout: number }) => this.#waitForUrl(matches, options),
      waitForLoadState: async (state: string, options: { timeout: number }) => {
        await this.onFormAction(`wait ${state}`);
        this.formActions.push(`wait ${state} ${options.timeout}`);
        this.onSubmit();
      },
      locator: (selector: string) => this.#locator(selector),
      context: () => context,
      isClosed: () => this.isClosed,
      on: () => {},
    };
    return page as unknown as Page;
  }
}

/** The login in a fake browser: nothing is started or sent, and no time passes. */
export class FakeLogin {
  readonly noteCom: NoteCom = fakeNoteCom();
  readonly manager = new BrowserManager();
  /** The launches and ends of the browser, and the reads of its cookies. */
  readonly events: string[] = [];
  /** Whether each launched browser was without a window. */
  readonly headless: (boolean | undefined)[] = [];
  closeBrowser: () => void | Promise<void> = () => {};
  /** Called while the browser starts. */
  onLaunch: () => void | Promise<void> = () => {};

  constructor(
    readonly page: LoginPage,
    saved: Session | null,
  ) {
    page.onReadCookies = () => void this.events.push("cookies");
    spyOn(BrowserManager, "getInstance").mockReturnValue(this.manager);
    spyOn(SessionManager.prototype, "load").mockResolvedValue(saved);
    spyOn(chrome, "findChrome").mockReturnValue(null);
    spyOn(wait, "monotonicMs").mockImplementation(() => page.nowMs);
    spyOn(wait, "sleep").mockImplementation(async (_, signal) => signal?.throwIfAborted());
    spyOn(chromium, "launch").mockImplementation(async (options) => {
      await this.onLaunch();
      this.events.push("launch");
      this.headless.push(options?.headless);
      return this.#browser();
    });
  }

  #browser(): Browser {
    const browser = {
      isConnected: () => true,
      newContext: async () => ({ newPage: async () => this.page.asPage() }) as unknown as BrowserContext,
      close: async () => {
        this.events.push("close");
        await this.closeBrowser();
      },
    };
    return browser as unknown as Browser;
  }

  /** How often note.com was asked for the user. */
  get asked(): number {
    return this.noteCom.requestsOf(CURRENT_USER).length;
  }

  /** Makes note.com accept the cookies that hold one of the values. */
  accept(...values: string[]): this {
    const isAccepted = ({ headers }: ReceivedRequest): boolean =>
      values.some((value) => headers.get("cookie")?.includes(value));
    this.noteCom.answerWith(CURRENT_USER, (request) =>
      Response.json(loadNoteBody(isAccepted(request) ? "current_user.json" : "current_user_unauthenticated.json")),
    );
    return this;
  }

  async login(options: LoginOptions = { timeout: 300 }): Promise<Session> {
    return await loginWithBrowser(options);
  }
}

/** Creates a session with a session cookie, which does not expire. */
export function savedSession(sessionCookie: string): Session {
  const cookies = { [SESSION_COOKIE]: sessionCookie };
  return new Session({ cookies, userId: "1", username: "u", expiresAt: null, createdAt: 1 });
}
