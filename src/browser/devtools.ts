import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { z } from "zod";
import { osErrorCode, TimeoutError, TransportError } from "../errors.ts";
import { type HttpResponse, sendRequest } from "../http.ts";
import { getLogger } from "../logger.ts";
import { closeAll } from "../utils/cleanup.ts";
import { monotonicMs, sleep, untilAborted, withTimeLimit } from "../utils/wait.ts";
import { chromeLimits } from "./chrome_limits.ts";

const logger = getLogger("browser/devtools");

export const LOOPBACK = "127.0.0.1";

/**
 * Written by Chrome to its profile when it is started with port 0: the port and the path of its DevTools address.
 *
 * Measured with Chrome 159 on Windows 11 (2027-01-01): written once the port is open, left there after Chrome has
 * ended, and deleted and written anew by the next Chrome of the same profile.
 */
export const ACTIVE_PORT_FILE = "DevToolsActivePort";

const TARGETS = z.array(z.object({ type: z.string(), url: z.string() }));
const VERSION = z.object({ webSocketDebuggerUrl: z.string() });

/**
 * Why Chrome gave no usable answer: nothing within the limit, which does not tell whether it runs; no connection, or
 * one that was cut; or an answer that is not Chrome's.
 */
export type DevToolsFailure = "timeout" | "unreachable" | "unexpected";

/** A request to the DevTools port that failed. */
export class DevToolsError extends Error {
  override readonly name = "DevToolsError";

  constructor(
    readonly failure: DevToolsFailure,
    message: string,
  ) {
    super(message);
  }
}

/** The connection of Playwright to Chrome failed or was cut. */
export class ChromeConnectionError extends Error {
  override readonly name = "ChromeConnectionError";

  constructor(cause: unknown) {
    super("The connection to Chrome failed", { cause });
  }
}

/**
 * Asks the DevTools port of this machine and returns its answer.
 *
 * @throws {DevToolsError} If there is no answer with a status of success that the schema accepts
 */
async function requestDevTools<T>(
  schema: z.ZodType<T>,
  port: number,
  path: string,
  deadlineMs: number,
  signal: AbortSignal | undefined,
): Promise<T> {
  let response: HttpResponse;
  try {
    const url = `http://${LOOPBACK}:${port}${path}`;
    response = await sendRequest(url, { deadlineMs, viaProxy: false, ...(signal && { signal }) });
  } catch (error) {
    if (!(error instanceof TransportError)) throw error;
    throw new DevToolsError(error.name === "ReadTimeout" ? "timeout" : "unreachable", error.message);
  }
  if (!response.ok) throw new DevToolsError("unexpected", `Chrome answered ${path} with HTTP ${response.status}`);
  try {
    return schema.parse(response.json());
  } catch {
    throw new DevToolsError("unexpected", `The answer to ${path} is not the one of Chrome`);
  }
}

/** The DevTools address of one run of Chrome, whose path no other browser has. */
export class DevTools {
  constructor(
    readonly port: number,
    readonly path: string,
  ) {}

  /** The address Playwright connects to. Chrome refuses it if it is that of another browser. */
  get browserUrl(): string {
    return `ws://${LOOPBACK}:${this.port}${this.path}`;
  }

  equals(other: DevTools | null): boolean {
    return other !== null && this.port === other.port && this.path === other.path;
  }

  /**
   * Returns the URLs of the open pages.
   *
   * @throws {DevToolsError} If Chrome does not answer with them
   */
  async pageUrls(signal?: AbortSignal): Promise<string[]> {
    const targets = await requestDevTools(TARGETS, this.port, "/json/list", chromeLimits.requestMs, signal);
    return targets.filter((target) => target.type === "page").map((target) => target.url);
  }

  /**
   * Tells whether a page is open, so that closing this Chrome now ends it for good.
   *
   * Chrome closes its pages before it starts itself again. With a restart pending and no page left, Chrome 159 started
   * itself again after Browser.close (Windows 11, 2027-01-01).
   *
   * @throws {DevToolsError} `timeout` if the port is open but nothing answers in time, which does not tell
   */
  async showsPage(signal?: AbortSignal): Promise<boolean> {
    try {
      return (await this.pageUrls(signal)).length > 0;
    } catch (error) {
      if (error instanceof DevToolsError && error.failure !== "timeout") return false;
      throw error;
    }
  }

  /**
   * Tells whether this Chrome still runs; false also if another program has its port now.
   *
   * @throws {DevToolsError} `timeout` if the port is open but nothing answers in time, which does not tell
   */
  async isRunning(signal?: AbortSignal): Promise<boolean> {
    try {
      const version = await requestDevTools(VERSION, this.port, "/json/version", chromeLimits.probeMs, signal);
      return version.webSocketDebuggerUrl === this.browserUrl;
    } catch (error) {
      if (error instanceof DevToolsError && error.failure !== "timeout") return false;
      throw error;
    }
  }
}

const BEING_REPLACED_CODES: ReadonlySet<string | null> = new Set(["ENOENT", "EACCES", "EPERM", "EBUSY"]);

/**
 * Returns the address Chrome has written to its profile, which may be of a Chrome that has ended.
 *
 * Read anew for each use, because a Chrome that starts itself again writes another one. Null if there is none yet, or
 * while Chrome replaces it: Windows denied access then.
 */
export function readDevTools(profile: string): DevTools | null {
  let text: string;
  try {
    text = readFileSync(join(profile, ACTIVE_PORT_FILE), "utf8");
  } catch (error) {
    if (BEING_REPLACED_CODES.has(osErrorCode(error))) return null;
    throw error;
  }
  const [, port, path] = /^\s*(\d+)\s+(\S+)\s*$/.exec(text) ?? [];
  return port === undefined || path === undefined ? null : new DevTools(Number(port), path);
}

async function connectToBrowser(browserUrl: string, signal: AbortSignal | undefined): Promise<Browser> {
  const connecting = chromium.connectOverCDP(browserUrl);
  try {
    return await untilAborted(connecting, signal);
  } catch (error) {
    connecting
      .then((browser) => browser.close())
      .catch((late: unknown) => logger.debug("Connecting to Chrome was given up", late));
    throw error;
  }
}

/**
 * Connects Playwright to Chrome, runs use, and disconnects, which leaves Chrome running.
 *
 * @param browserUrl The ws:// address. Given the http:// one, Playwright would first ask it for this address through
 *   the proxy of the environment, which cannot reach Chrome.
 * @throws {ChromeConnectionError} If the connection fails or is cut
 */
export async function withBrowser<T>(
  browserUrl: string,
  use: (browser: Browser) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    const browser = await connectToBrowser(browserUrl, signal);
    const disconnect = (error?: unknown): Promise<void> =>
      untilAborted(closeAll([["Disconnecting from Chrome", () => browser.close()]], error), signal);
    let result: T;
    try {
      result = await untilAborted(use(browser), signal);
    } catch (error) {
      await disconnect(error);
      throw error;
    }
    await disconnect();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    throw new ChromeConnectionError(error);
  }
}

async function sendClose(browser: Browser): Promise<void> {
  const session = await browser.newBrowserCDPSession();
  await session.send("Browser.close");
}

/**
 * Returns the address of the Chrome that uses the profile now, waiting for it until the deadline.
 *
 * Whether Chrome was closed or starts itself again is told only by whether a new address follows: in both cases the
 * process ends with exit code 0 and the old address, which stays in the file, refuses connections.
 *
 * @param ended The address that is known to have ended, if any
 * @param deadline Until when to wait, in the time of `monotonicMs`; the file is read at least once
 * @returns Null if there is no address but the ended one by then: Chrome was closed
 */
export async function nextDevTools(
  profile: string,
  ended: DevTools | null,
  deadline: number,
  signal?: AbortSignal,
): Promise<DevTools | null> {
  while (true) {
    const devTools = readDevTools(profile);
    if (devTools !== null && !devTools.equals(ended)) return devTools;
    if (monotonicMs() >= deadline) return null;
    await sleep(chromeLimits.retryMs, signal);
  }
}

/**
 * Asks the Chrome at the address to close, if it runs, and waits until it has ended.
 *
 * A connection that fails does not tell whether Chrome has ended, so its port is asked again. Never returns while
 * Chrome runs: the signal sets the limit.
 *
 * @returns Whether another Chrome may follow it: not if it showed a page when it was asked to close
 */
async function endChrome(devTools: DevTools, signal: AbortSignal): Promise<boolean> {
  let asked = false;
  let showedPage = false;
  while (true) {
    try {
      if (!(await devTools.isRunning(signal))) return !(asked && showedPage);
      if (!asked) {
        showedPage = await devTools.showsPage(signal);
        await withBrowser(devTools.browserUrl, sendClose, signal);
        asked = true;
      }
    } catch (error) {
      if (!(error instanceof DevToolsError || error instanceof ChromeConnectionError)) throw error;
      logger.debug("Chrome does not answer, or the connection to it was cut", error);
    }
    await sleep(chromeLimits.retryMs, signal);
  }
}

/**
 * Ends the Chrome that uses the profile, and each one that follows it, until none follows.
 *
 * Connects only to the address in the profile, so that no other browser is closed.
 *
 * @param deadline When to give up, in the time of `monotonicMs`
 * @param ended The address that is known to have ended, if any
 * @throws {TimeoutError} If a Chrome does not end, or does not answer, before the deadline, or if too little time is
 *   left then to tell whether another one follows it
 */
export async function closeOverDevTools(profile: string, deadline: number, ended: DevTools | null): Promise<void> {
  const message = `Chrome did not end within ${chromeLimits.closeMs / 1000} seconds`;
  let known = ended;
  let hasClosedOne = false;
  let mayBeFollowed = true;
  while (true) {
    const waitMs = mayBeFollowed ? Math.min(chromeLimits.exitMs, deadline - monotonicMs()) : 0;
    const devTools = await nextDevTools(profile, known, monotonicMs() + waitMs);
    if (devTools === null) {
      if (mayBeFollowed && hasClosedOne && waitMs < chromeLimits.shortestWaitMs) throw new TimeoutError(message);
      return;
    }
    const remainingMs = Math.max(0, deadline - monotonicMs());
    mayBeFollowed = await withTimeLimit(remainingMs, message, (signal) => endChrome(devTools, signal));
    known = devTools;
    hasClosedOne = true;
  }
}
