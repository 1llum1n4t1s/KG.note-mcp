import { spyOn } from "bun:test";
import {
  type Browser,
  type BrowserContext,
  chromium,
  errors,
  type LaunchOptions,
  type Page,
  type Response,
} from "playwright-core";
import type { BrowserCookies } from "../../src/browser/cookies.ts";
import { BrowserManager } from "../../src/browser/manager.ts";

/** What Playwright says of every call after the browser has gone. */
export const BROWSER_CLOSED = "Target page, context or browser has been closed";

/** The response to a navigation. */
export function pageResponse(status: number): Response {
  return { ok: () => status < 400, status: () => status } as unknown as Response;
}

/** A page that answers each navigation at once, unless a test changes it. */
export class FakePage {
  readonly visited: string[] = [];
  readonly cookies: BrowserCookies[number][] = [];
  isClosed = false;
  onAddCookies: () => void | Promise<void> = () => {};
  onGoto: (url: string) => Response | null | Promise<Response | null> = () => pageResponse(200);
  onLoadState: (state: string) => void = () => {};
  onWaitForUrl: () => void | Promise<void> = () => {};
  readonly #crashHandlers: ((page: Page) => void)[] = [];
  readonly page: Page;

  constructor() {
    const context = {
      addCookies: async (cookies: BrowserCookies) => {
        await this.onAddCookies();
        this.cookies.push(...cookies);
      },
      cookies: async () => [{ name: "_note_session_v5", value: "s", domain: ".note.com" }],
    };
    this.page = {
      url: () => "https://note.com/login",
      goto: async (url: string) => {
        this.visited.push(url);
        return await this.onGoto(url);
      },
      waitForLoadState: async (state: string) => this.onLoadState(state),
      waitForURL: async () => await this.onWaitForUrl(),
      context: () => context,
      isClosed: () => this.isClosed,
      on: (event: string, handler: (page: Page) => void) => {
        if (event === "crash") this.#crashHandlers.push(handler);
      },
    } as unknown as Page;
  }

  /** Crashes the page as Playwright reports it: an event, with the page still open. */
  crash(): void {
    this.onGoto = () => {
      throw new errors.TimeoutError("page.goto: Page crashed");
    };
    for (const handler of this.#crashHandlers) handler(this.page);
  }
}

/** A browser with one page for each call of `newPage`. */
export class FakeBrowser {
  readonly pages: FakePage[] = [];
  isConnected = true;
  closed = 0;
  onClose: () => void | Promise<void> = () => {};
  readonly browser: Browser;

  constructor(
    readonly headless: boolean | undefined,
    onPage: (page: FakePage) => void,
  ) {
    const newPage = async (): Promise<Page> => {
      if (!this.isConnected) throw new Error(BROWSER_CLOSED);
      const page = new FakePage();
      this.pages.push(page);
      onPage(page);
      return page.page;
    };
    this.browser = {
      isConnected: () => this.isConnected,
      newContext: async () => ({ newPage }) as unknown as BrowserContext,
      close: async () => {
        this.closed++;
        await this.onClose();
      },
    } as unknown as Browser;
  }

  /** The only page. */
  get page(): FakePage {
    const [page, ...others] = this.pages;
    if (page === undefined || others.length > 0) throw new Error(`Expected one page, got ${this.pages.length}`);
    return page;
  }

  /** Crashes the whole browser. */
  crash(): void {
    this.isConnected = false;
    for (const page of this.pages) page.isClosed = true;
  }
}

/** Launches fake browsers, which can crash, in place of Chromium. */
export class FakeChromium {
  readonly manager = new BrowserManager();
  readonly browsers: FakeBrowser[] = [];
  /** The options of each launch. */
  readonly launches: (LaunchOptions | undefined)[] = [];
  onLaunch: () => void | Promise<void> = () => {};
  /** Called with each page that is opened. */
  onPage: (page: FakePage) => void = () => {};

  constructor() {
    spyOn(BrowserManager, "getInstance").mockReturnValue(this.manager);
    spyOn(chromium, "launch").mockImplementation(async (options) => {
      this.launches.push(options);
      await this.onLaunch();
      const browser = new FakeBrowser(options?.headless, (page) => this.onPage(page));
      this.browsers.push(browser);
      return browser.browser;
    });
  }

  /** Returns the browser of a launch, counted from 0. */
  browser(index: number): FakeBrowser {
    const browser = this.browsers[index];
    if (browser === undefined) throw new Error(`Only ${this.browsers.length} browsers were launched`);
    return browser;
  }

  /** Returns the only page of a browser. */
  page(index: number): FakePage {
    return this.browser(index).page;
  }
}
