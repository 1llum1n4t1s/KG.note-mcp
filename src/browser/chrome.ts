import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { LoginError, TimeoutError } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { type CloseStep, closeAll } from "../utils/cleanup.ts";
import { Lock } from "../utils/lock.ts";
import type { ProcessLock } from "../utils/process_lock.ts";
import { monotonicMs, sleep, withTimeLimit } from "../utils/wait.ts";
import { chromeLimits } from "./chrome_limits.ts";
import {
  ChromeConnectionError,
  closeOverDevTools,
  type DevTools,
  DevToolsError,
  LOOPBACK,
  nextDevTools,
  readDevTools,
  withBrowser,
} from "./devtools.ts";
import {
  createLoginDirectory,
  isLink,
  loginDirectories,
  profileOf,
  removeLoginDirectory,
  takeStaleDirectory,
} from "./login_directory.ts";

const logger = getLogger("browser/chrome");

/** What is used of the process of Chrome, as `Bun.spawn` returns it. */
export interface ChromeProcess {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | number | null;
  readonly exited: Promise<number>;
  kill(signal?: NodeJS.Signals): void;
}

/** A cookie of Chrome, without what the login does not use. */
export interface ChromeCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
}

/** Returns where Chrome is installed on this OS, whether or not the files exist. */
export function chromeCandidates(): string[] {
  if (process.platform === "win32") {
    return ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
      .map((name) => process.env[name])
      .filter((root) => root !== undefined)
      .map((root) => join(root, "Google", "Chrome", "Application", "chrome.exe"));
  }
  if (process.platform === "darwin") {
    const app = join("Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome");
    return [join("/", app), join(homedir(), app)];
  }
  return ["google-chrome", "google-chrome-stable"].map((name) => Bun.which(name)).filter((path) => path !== null);
}

/** Returns the executable of the installed Chrome, or null if there is none. */
export function findChrome(): string | null {
  return chromeCandidates().find((path) => statSync(path, { throwIfNoEntry: false })?.isFile()) ?? null;
}

/**
 * Returns the command that opens a URL in a Chrome of its own.
 *
 * Chrome chooses the port of the DevTools protocol, reachable from this machine only, and writes it to the profile.
 *
 * @param profile Directory for the profile, never the user's everyday one
 */
export function chromeCommand(executable: string, profile: string, url: string): string[] {
  return [
    executable,
    `--user-data-dir=${profile}`,
    `--remote-debugging-address=${LOOPBACK}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    url,
  ];
}

/** Starts Chrome, without the server's own stdin and stdout, which carry the MCP messages. */
export function startChrome(command: string[]): ChromeProcess {
  return Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

/** Returns how a process ended, 0 for a success, or null while it runs. */
function endOf(process: ChromeProcess): NodeJS.Signals | number | null {
  return process.exitCode ?? process.signalCode;
}

/** Builds the error for a browser the user closed before the login ended. */
export function closedError(): LoginError {
  return new LoginError(
    "BROWSER_CLOSED",
    "ログインが終わる前に、ブラウザが閉じられました。もう一度 note_login を実行してください。",
  );
}

async function readCookies(browser: Browser): Promise<ChromeCookie[]> {
  const cookies = await browser.contexts()[0]?.cookies();
  return (cookies ?? []).map(({ name, value, domain }) => ({ name, value, domain }));
}

interface OpenPages {
  readonly devTools: DevTools;
  readonly urls: string[];
}

/**
 * A running Chrome in which the user logs in.
 *
 * Whether it runs is told by its DevTools address. On Windows, the process that was started ends with exit code 0 when
 * Chrome starts itself again with the same arguments, which it does to apply an update or to drop administrator rights.
 * So Chrome counts as closed only when no new address has followed within `chromeLimits.exitMs`.
 */
export class LoginChrome {
  readonly #process: ChromeProcess;
  readonly #profile: string;
  #first: DevTools | null = null;
  /** Whether another Chrome may follow the process, once it is to be ended. */
  #mayBeFollowed: boolean | null = null;
  #hasEnded = false;

  constructor(process: ChromeProcess, profile: string) {
    this.#process = process;
    this.#profile = profile;
  }

  /** Whether Chrome is known to have ended, without another one that followed it. */
  get hasEnded(): boolean {
    return this.#hasEnded;
  }

  /**
   * Returns the URLs of the open pages, without connecting to any of them.
   *
   * @throws {LoginError} `BROWSER_CLOSED` if the user has closed Chrome or its last page
   * @throws {TimeoutError} If Chrome does not answer
   * @throws {DevToolsError} If its answer is not the one of Chrome
   */
  async pageUrls(signal?: AbortSignal): Promise<string[]> {
    return (await this.#findOpenPages(signal)).urls;
  }

  /**
   * Returns the address of the Chrome that runs now and the URLs of its pages, as `pageUrls`.
   *
   * No page is not yet closed: Chrome has none just before it starts itself again, and just after. On macOS, and with
   * background apps, it also outlives its last window.
   */
  async #findOpenPages(signal: AbortSignal | undefined): Promise<OpenPages> {
    let ended: DevTools | null = null;
    let withoutPage: DevTools | null = null;
    let deadline = monotonicMs() + chromeLimits.exitMs;
    while (true) {
      const devTools = await nextDevTools(this.#profile, ended, deadline, signal);
      if (devTools === null) {
        this.#hasEnded = endOf(this.#process) !== null;
        throw closedError();
      }
      let urls: string[] = [];
      try {
        urls = await devTools.pageUrls(signal);
      } catch (error) {
        if (!(error instanceof DevToolsError) || error.failure === "unexpected") throw error;
        if (error.failure === "unreachable") {
          logger.debug("Chrome has ended, waiting for one that follows it");
          ended = devTools;
          deadline = monotonicMs() + chromeLimits.exitMs;
          continue;
        }
        if (devTools.equals(readDevTools(this.#profile))) {
          throw new TimeoutError(`Chrome did not answer within ${chromeLimits.requestMs / 1000} seconds`, {
            cause: error,
          });
        }
      }
      if (urls.length > 0) return { devTools, urls };
      if (!devTools.equals(withoutPage)) {
        withoutPage = devTools;
        deadline = monotonicMs() + chromeLimits.exitMs;
      } else if (monotonicMs() >= deadline) {
        throw closedError();
      }
      await sleep(chromeLimits.retryMs, signal);
    }
  }

  /**
   * Waits until the first page is open.
   *
   * @throws {LoginError} `BROWSER_START_FAILED` if Chrome ends with an error before that
   * @throws {TimeoutError} If no page opens within `chromeLimits.startMs`
   */
  async waitUntilOpen(signal?: AbortSignal): Promise<void> {
    const message = `Chrome did not open the login page within ${chromeLimits.startMs / 1000} seconds`;
    await withTimeLimit(
      chromeLimits.startMs,
      message,
      async (limit) => {
        while (!(await this.#isFirstPageOpen(limit))) await sleep(chromeLimits.retryMs, limit);
      },
      signal,
    );
  }

  async #isFirstPageOpen(signal: AbortSignal): Promise<boolean> {
    const end = endOf(this.#process);
    // 0 is no failure: Chrome may be starting itself again
    if (end !== null && end !== 0) {
      throw new LoginError("BROWSER_START_FAILED", `Chromeを起動できませんでした（終了コード: ${end}）。`);
    }
    try {
      const devTools = readDevTools(this.#profile);
      if (devTools === null || (await devTools.pageUrls(signal)).length === 0) return false;
      this.#first = devTools;
      return true;
    } catch (error) {
      if (!(error instanceof DevToolsError) || error.failure === "unexpected") throw error;
      logger.debug("Chrome does not answer yet");
      return false;
    }
  }

  /**
   * Connects to Chrome, returns its cookies, and disconnects.
   *
   * @throws {LoginError} `BROWSER_CLOSED` if the user closes Chrome meanwhile
   * @throws {ChromeConnectionError} If the connection to a Chrome that still runs fails
   */
  async readCookies(signal?: AbortSignal): Promise<ChromeCookie[]> {
    let devTools = readDevTools(this.#profile) ?? (await this.#findOpenPages(signal)).devTools;
    while (true) {
      try {
        return await withBrowser(devTools.browserUrl, readCookies, signal);
      } catch (error) {
        if (!(error instanceof ChromeConnectionError)) throw error;
        const current = (await this.#findOpenPages(signal)).devTools;
        if (current.equals(devTools)) throw error;
        devTools = current;
      }
    }
  }

  async #hasExited(): Promise<boolean> {
    try {
      await withTimeLimit(chromeLimits.exitMs, "Chrome did not exit", () => this.#process.exited);
      return true;
    } catch (error) {
      if (error instanceof TimeoutError) return false;
      throw error;
    }
  }

  /** Tells whether the process that was started still shows a page, so that no other one follows it. */
  async #showsFirstPages(): Promise<boolean> {
    const first = this.#first;
    if (first === null || !first.equals(readDevTools(this.#profile))) return false;
    try {
      return await withTimeLimit(chromeLimits.probeMs, "Chrome does not answer", (limit) => first.showsPage(limit));
    } catch (error) {
      logger.debug("Chrome does not answer", error);
      return false;
    }
  }

  /**
   * Ends the process that was started.
   *
   * @returns Whether another Chrome may follow it
   */
  async #endProcess(): Promise<boolean> {
    const mayBeFollowed = !(await this.#showsFirstPages());
    if (endOf(this.#process) === null) this.#process.kill();
    if (!(await this.#hasExited())) {
      this.#process.kill("SIGKILL");
      await this.#process.exited;
    }
    return mayBeFollowed;
  }

  /**
   * Ends Chrome, also one that started itself again, within `chromeLimits.closeMs`. Does nothing if it is known to have
   * ended.
   *
   * @throws {TimeoutError} If a Chrome that started itself again does not end in that time
   */
  async close(): Promise<void> {
    if (this.#hasEnded) return;
    const deadline = monotonicMs() + chromeLimits.closeMs;
    const end = endOf(this.#process);
    // Kept for a second close: how a process ended that was killed here tells nothing
    this.#mayBeFollowed ??= end === null ? await this.#endProcess() : end === 0;
    if (this.#mayBeFollowed) await closeOverDevTools(this.#profile, deadline, end === null ? this.#first : null);
    this.#hasEnded = true;
  }
}

/** Chrome and its temporary directory, from before the process starts until both are gone. */
class Login {
  readonly #directory: string;
  #lock: ProcessLock | null;
  #chrome: LoginChrome | null = null;
  #closing = false;
  /** Two closes at the same time would take the process the other one killed for one that failed. */
  readonly #closeLock = new Lock();

  constructor() {
    const { path, lock } = createLoginDirectory();
    this.#directory = path;
    this.#lock = lock;
  }

  async open(executable: string, url: string, signal: AbortSignal | undefined): Promise<LoginChrome> {
    if (this.#closing) throw closedError();
    const profile = profileOf(this.#directory);
    const chrome = new LoginChrome(startChrome(chromeCommand(executable, profile, url)), profile);
    this.#chrome = chrome;
    await chrome.waitUntilOpen(signal);
    return chrome;
  }

  async #closeChrome(): Promise<void> {
    this.#closing = true;
    await this.#closeLock.run(async () => this.#chrome?.close());
  }

  /**
   * Deletes the directory, or leaves it to the next login if Chrome could not be ended: Chrome can be found only by the
   * address in its profile.
   */
  async #remove(limitMs: number): Promise<void> {
    const lock = this.#lock;
    this.#lock = null;
    // Windows does not delete a file that is open
    lock?.release();
    if (this.#chrome !== null && !this.#chrome.hasEnded) {
      logger.warning(`Chrome has not ended, its profile is left to the next login: ${this.#directory}`);
      return;
    }
    await removeLoginDirectory(this.#directory, limitMs);
  }

  /** Ends a login that succeeded, without the time limit of the close steps. */
  async finish(): Promise<void> {
    await this.#closeChrome();
    await this.#remove(chromeLimits.patientRemoveMs);
  }

  /** The steps that end the login. They may run twice, also at the same time. */
  closeSteps(): CloseStep[] {
    return [
      ["Closing Chrome", () => this.#closeChrome()],
      ["Deleting the login profile", () => this.#remove(chromeLimits.removeMs)],
    ];
  }
}

const logins = new Set<Login>();

/** Ends the login in progress, if any: closes its Chrome and deletes the profile. Throws as `closeAll`. */
export async function closeLoginChrome(): Promise<void> {
  await closeAll([...logins].flatMap((login) => login.closeSteps()));
}

async function removeIfStale(directory: string): Promise<void> {
  const lock = takeStaleDirectory(directory);
  if (lock === null) return;
  try {
    const profile = profileOf(directory);
    if (!isLink(profile)) await closeOverDevTools(profile, monotonicMs() + chromeLimits.closeMs, null);
  } finally {
    lock.release();
  }
  await removeLoginDirectory(directory, chromeLimits.removeMs);
  logger.info(`Deleted the profile of an earlier login: ${directory}`);
}

/**
 * Closes the Chrome and deletes the profile of logins whose server was killed.
 *
 * A directory whose Chrome does not end is kept, so that the next login tries again. A failure is logged, not thrown: it
 * must not keep the user from logging in.
 */
export async function removeStaleLogins(): Promise<void> {
  for (const directory of loginDirectories()) {
    try {
      await removeIfStale(directory);
    } catch (error) {
      logger.warning(`Could not delete the profile of an earlier login: ${directory}`, error);
    }
  }
}

/**
 * Opens a URL in the installed Chrome with a temporary profile, runs use, and then ends Chrome and deletes the profile.
 *
 * note.com's reCAPTCHA could not be operated in the Chromium that Playwright launches. So Chrome is started as an
 * ordinary process, and Playwright connects to it only to read the cookies, after the user has left the login pages.
 * The profile holds the login cookies. One that is left because the server was killed is deleted when the next login
 * opens Chrome.
 *
 * @param signal Cancels the start. It does not reach use, and never cuts the closing
 * @throws {LoginError} `BROWSER_START_FAILED` if Chrome ends with an error before the page is open
 * @throws {TimeoutError} If the page does not open within `chromeLimits.startMs`, or Chrome does not end
 * @throws The error of the OS if Chrome cannot be started or the profile cannot be deleted
 */
export async function withLoginChrome<T>(
  executable: string,
  url: string,
  use: (chrome: LoginChrome) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  await removeStaleLogins();
  signal?.throwIfAborted();
  const login = new Login();
  logins.add(login);
  try {
    const result = await use(await login.open(executable, url, signal));
    await login.finish();
    return result;
  } catch (error) {
    await closeAll(login.closeSteps(), error);
    throw error;
  } finally {
    logins.delete(login);
  }
}
