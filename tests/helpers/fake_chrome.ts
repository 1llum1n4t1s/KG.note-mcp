import { spyOn } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import * as chrome from "../../src/browser/chrome.ts";
import { chromeLimits } from "../../src/browser/chrome_limits.ts";
import { afterTest } from "./after_test.ts";
import { useSteadyClock } from "./steady_clock.ts";
import { makeTempDir } from "./temp_dir.ts";

export const ACTIVE_PORT_FILE = "DevToolsActivePort";
export const LOGIN_URL = "https://note.com/login";

const FIRST_PORT = 50123;

/** An error of Bun's `fetch` without a response. */
function fetchFailure(code: "ECONNREFUSED" | "TimeoutError"): Error {
  if (code === "TimeoutError") return new DOMException("The operation timed out.", code);
  return Object.assign(new TypeError("Unable to connect"), { code });
}

/** Changes the limits of the login in Chrome until the test ends. */
export function setChromeLimits(limits: Partial<typeof chromeLimits>): void {
  const previous = { ...chromeLimits };
  afterTest(() => void Object.assign(chromeLimits, previous));
  Object.assign(chromeLimits, limits);
}

/**
 * Chrome as seen from outside: the process that was started, and the port that answers.
 *
 * It writes the port and the path of its DevTools address to its profile, as Chrome 159 did on Windows 11 (2027-01-01):
 * no newline at the end, and left there after Chrome has ended.
 */
export class FakeChrome implements chrome.ChromeProcess {
  readonly temp: string = makeTempDir();
  port = FIRST_PORT;
  browserPath = "/devtools/browser/1";
  profile = "";
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  answers = true;
  pages: string[] = [LOGIN_URL];
  failure: "ECONNREFUSED" | "TimeoutError" = "ECONNREFUSED";
  /** How many more requests get no answer in time. */
  timeouts = 0;
  /** Requests get no answer, until they are given up. */
  hangs = false;
  kills: (NodeJS.Signals | undefined)[] = [];
  closedOverCdp = 0;
  readonly connectedTo: string[] = [];
  readCookies: () => Promise<chrome.ChromeCookie[]> = async () => [];
  /** Called when Playwright connects, before it succeeds. */
  onConnect: () => void = () => {};
  onClose: (() => void) | null = null;
  onKill: (signal: NodeJS.Signals | undefined) => void = () => {
    this.signalCode = "SIGTERM";
    this.answers = false;
  };

  get browserUrl(): string {
    return `ws://127.0.0.1:${this.port}${this.browserPath}`;
  }

  get exited(): Promise<number> {
    return this.#exited();
  }

  async #exited(): Promise<number> {
    while (this.exitCode === null && this.signalCode === null) await Bun.sleep(1);
    return this.exitCode ?? 1;
  }

  addressText(): string {
    return `${this.port}\n${this.browserPath}`;
  }

  writeAddress(text: string = this.addressText()): void {
    mkdirSync(this.profile, { recursive: true });
    writeFileSync(join(this.profile, ACTIVE_PORT_FILE), text);
  }

  /** Replaces the process as Chrome does itself: the same arguments give another port. */
  startAgain(port: number): void {
    this.exitCode = 0;
    this.port = port;
    this.browserPath = `/devtools/browser/${port}`;
    this.writeAddress();
    this.answers = true;
  }

  /** Refuses connections from now on, and writes the new address a moment later, as the real one does. */
  startAgainSoon(port = 50999): void {
    this.answers = false;
    setTimeout(() => this.startAgain(port), 30);
  }

  get isFirst(): boolean {
    return this.port === FIRST_PORT;
  }

  start(command: readonly string[]): this {
    const option = "--user-data-dir=";
    this.profile = command.find((part) => part.startsWith(option))?.slice(option.length) ?? "";
    this.writeAddress();
    return this;
  }

  kill(signal?: NodeJS.Signals): void {
    this.kills.push(signal);
    this.onKill(signal);
  }

  async respond(url: string, signal: AbortSignal | null | undefined): Promise<Response> {
    if (this.hangs) {
      const { promise, reject } = Promise.withResolvers<never>();
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      await promise;
    }
    if (this.timeouts > 0) {
      this.timeouts--;
      throw fetchFailure("TimeoutError");
    }
    if (!this.answers) throw fetchFailure(this.failure);
    if (!url.includes(`:${this.port}/`)) throw fetchFailure("ECONNREFUSED");
    if (url.endsWith("/json/version")) return Response.json({ webSocketDebuggerUrl: this.browserUrl });
    return Response.json(this.pages.map((page) => ({ type: "page", url: page })));
  }

  async #send(method: string): Promise<void> {
    if (method !== "Browser.close") throw new Error(`unexpected command: ${method}`);
    this.closedOverCdp++;
    if (this.onClose === null) this.answers = false;
    else this.onClose();
  }

  async connect(url: string): Promise<Browser> {
    this.connectedTo.push(url);
    this.onConnect();
    if (url !== this.browserUrl) throw new Error("browserType.connectOverCDP: WebSocket error: 404 Not Found");
    const browser = {
      contexts: () => [{ cookies: () => this.readCookies() }],
      close: async () => {},
      newBrowserCDPSession: async () => ({ send: (method: string) => this.#send(method) }),
    };
    return browser as unknown as Browser;
  }

  /** The directories of logins that exist. */
  directories(): string[] {
    return readdirSync(this.temp)
      .filter((name) => name.startsWith("note-mcp-bun-login-"))
      .map((name) => join(this.temp, name));
  }
}

/** Puts a fake in place of Chrome, its DevTools port and the temporary directory, with short limits on a steady clock. */
export function fakeChrome(): FakeChrome {
  useSteadyClock();
  const fake = new FakeChrome();
  spyOn(os, "tmpdir").mockReturnValue(fake.temp);
  spyOn(chrome, "startChrome").mockImplementation((command) => fake.start(command));
  const fetchOfChrome = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    fake.respond(String(input), init?.signal);
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetchOfChrome, { preconnect: (): void => {} }));
  spyOn(chromium, "connectOverCDP").mockImplementation((endpoint: unknown) => fake.connect(String(endpoint)));
  setChromeLimits({ startMs: 100, exitMs: 100, closeMs: 300, shortestWaitMs: 50, retryMs: 1 });
  return fake;
}
