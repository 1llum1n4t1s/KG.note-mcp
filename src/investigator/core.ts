import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Browser, type BrowserContext, errors, type Page } from "playwright-core";
import { SessionManager } from "../auth/session.ts";
import { sessionBrowserCookies } from "../browser/cookies.ts";
import { launchChromium } from "../browser/manager.ts";
import { addNote, errorMessage, errorTypeName, notesOf } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { type CloseStep, closeAll } from "../utils/cleanup.ts";
import { codePointLength } from "../utils/code_points.ts";
import { isMissing } from "../utils/files.ts";
import { Lock } from "../utils/lock.ts";
import { replaceWithPrivateFile } from "../utils/private_file.ts";
import { untilAborted } from "../utils/wait.ts";
import { CaptureError } from "./capture_error.ts";
import { type CaptureEntry, CaptureFileWriter, readCaptureFile } from "./capture_file.ts";
import { wasSent } from "./filters.ts";
import { TrafficRecorder } from "./recorder.ts";

const logger = getLogger("investigator/core");

const NAVIGATION_TIMEOUT_MS = 30_000;
const SESSION_NOT_STARTED = "Session not started";
const LISTED_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "DELETE", "PATCH"]);
const NO_RESPONSE_STATUS = 0;

/**
 * Throws unless the session is read from a file whose directory is given.
 *
 * The keyring of the developer's machine may hold the session of the production account; restoring it would start the
 * capture logged in to production (Issue #405). Whether the directory exists is not checked: a wrong one starts
 * logged out, which is visible, and reads no keyring.
 *
 * @throws CaptureError naming the missing variables
 */
export function requireFileSession(): void {
  const missing: string[] = [];
  if (process.env.USE_FILE_SESSION !== "1") missing.push("USE_FILE_SESSION");
  if (!process.env.NOTE_MCP_DATA_DIR) missing.push("NOTE_MCP_DATA_DIR");
  if (missing.length === 0) return;
  throw new CaptureError(
    "investigator はキーリングのセッションを読みません（本番のアカウントのセッションとの取り違えを防ぐため）。" +
      `ファイルのセッションの置き場所を指定してください。未設定: ${missing.join(", ")}。` +
      "例: USE_FILE_SESSION=1 NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>",
  );
}

/** What a capture is started with. */
export interface CaptureOptions {
  /** The capture file; an existing one is replaced. */
  readonly output: string;
  /** Records only the hosts that contain this text. */
  readonly domain?: string | undefined;
  /** Adds the cookies of the saved session, whose file must then be given. True by default. */
  readonly restoreSession?: boolean;
  /** Stops the start between its steps; the caller then closes the session. */
  readonly signal?: AbortSignal | undefined;
}

/** A request as the tools list it. */
export interface TrafficItem {
  readonly method: string;
  readonly url: string;
  /** The status of the response, or 0 without one. */
  readonly status: number;
}

/** A browser whose traffic is recorded to a file. */
export class CaptureSession {
  #writer: CaptureFileWriter | null = null;
  #recorder: TrafficRecorder | null = null;
  #browser: Browser | null = null;
  #context: BrowserContext | null = null;
  #page: Page | null = null;
  #crashed = false;

  /**
   * Creates the capture file and opens the browser.
   *
   * @returns The page the tools act on
   * @throws CaptureError if the saved session may not be read or the file cannot be created; no browser is started then
   */
  async start({ output, domain, restoreSession = true, signal }: CaptureOptions): Promise<Page> {
    if (restoreSession) requireFileSession();
    signal?.throwIfAborted();

    this.#writer = await CaptureFileWriter.create(output);
    signal?.throwIfAborted();

    this.#browser = await launchChromium({
      headless: false,
      chromiumSandbox: process.env.NOTE_MCP_INVESTIGATOR_NO_SANDBOX !== "1",
    });
    signal?.throwIfAborted();

    this.#context = await this.#browser.newContext();
    this.#recorder = new TrafficRecorder(this.#writer, domain || null);
    this.#recorder.attach(this.#context);
    this.#page = await this.#context.newPage();
    this.#page.on("crash", () => {
      this.#crashed = true;
    });
    await this.#recorder.flush();
    if (restoreSession) await this.#restoreSession(this.#context);
    signal?.throwIfAborted();
    return this.#page;
  }

  async #restoreSession(context: BrowserContext): Promise<void> {
    const saved = await new SessionManager().load();
    if (saved === null || saved.isExpired() || Object.keys(saved.cookies).length === 0) {
      logger.info("No valid saved session found - manual login required");
      return;
    }
    const cookies = sessionBrowserCookies(saved.cookies);
    await context.addCookies(cookies);
    logger.info(`Restored ${cookies.length} cookies for user: ${saved.username}`);
  }

  /** Waits until the user has closed every tab, including those opened meanwhile. */
  async waitForClose(): Promise<void> {
    if (this.#context === null) throw new CaptureError(SESSION_NOT_STARTED);
    for (let page = this.#openPage(this.#context); page !== undefined; page = this.#openPage(this.#context)) {
      try {
        await page.waitForEvent("close", { timeout: 0 });
      } catch (error) {
        if (!page.isClosed()) throw error;
      }
    }
  }

  #openPage(context: BrowserContext): Page | undefined {
    return context.pages().find((page) => !page.isClosed());
  }

  /** Tells whether the traffic of the browser is being recorded. */
  isRecording(): boolean {
    return this.#recorder?.failure === null && this.#browser?.isConnected() === true;
  }

  /** Returns why the session can no longer capture what the tools do, or null while it can. */
  stoppedReason(): string | null {
    const failure = this.#recorder?.failure ?? null;
    if (failure !== null) return failure;
    if (this.#browser?.isConnected() !== true) return "The browser is closed";
    if (this.#page === null || this.#page.isClosed()) return "The browser tab the tools act on is closed";
    if (this.#crashed) return "The browser tab the tools act on has crashed";
    return null;
  }

  /**
   * Completes the capture file and closes the browser. Every step is attempted, even when an earlier one fails.
   *
   * @throws CaptureError if the recording had ended by itself or its last traffic could not be written, otherwise the
   *   first failure of a step; the other failures are attached to it as notes
   */
  async close(): Promise<void> {
    const [writer, recorder, browser] = [this.#writer, this.#recorder, this.#browser];
    this.#writer = null;
    this.#recorder = null;
    this.#browser = null;
    this.#context = null;
    this.#page = null;
    this.#crashed = false;

    const steps: CloseStep[] = [];
    if (recorder !== null) steps.push(["Stopping the recording", () => recorder.stop()]);
    if (browser !== null) steps.push(["Closing the browser", () => browser.close()]);
    if (writer !== null) steps.push(["Closing the capture file", () => writer.close()]);
    let closeFailure: unknown;
    try {
      await closeAll(steps);
    } catch (error) {
      closeFailure = error;
    }
    const failure = recorder?.failure ?? null;
    if (failure !== null) throw recordingError(failure, closeFailure);
    if (closeFailure !== undefined) throw closeFailure;
  }

  #activePage(): Page {
    if (this.#page === null) throw new CaptureError(SESSION_NOT_STARTED);
    return this.#page;
  }

  async navigate(url: string): Promise<string> {
    const page = this.#activePage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    return `Navigated to ${url}, title: ${await page.title()}`;
  }

  async click(selector: string): Promise<string> {
    const page = this.#activePage();
    await withoutCallLog(() => page.click(selector));
    return `Clicked ${selector}`;
  }

  /** Puts a text into an element at once. */
  async typeText(selector: string, text: string): Promise<string> {
    const page = this.#activePage();
    await withoutCallLog(() => page.fill(selector, text));
    return `Typed text into ${selector}`;
  }

  /** Presses a key, in Playwright's notation, on the element that has the focus. */
  async pressKey(key: string): Promise<string> {
    await this.#activePage().keyboard.press(key);
    return `Pressed ${key}`;
  }

  /** Types a text key by key into the element that has the focus, as editors such as ProseMirror need. */
  async typeKeys(text: string): Promise<string> {
    await this.#activePage().keyboard.type(text);
    return `Typed ${codePointLength(text)} character(s) key by key`;
  }

  /** Returns a PNG of the visible part of the page. */
  async screenshot(): Promise<Buffer> {
    return await this.#activePage().screenshot();
  }

  async getPageContent(): Promise<string> {
    return await this.#activePage().content();
  }

  /**
   * Returns the requests that were sent and have ended.
   *
   * @param pattern A regular expression searched in the whole URL
   * @throws CaptureError if the recording ended by itself or the capture file cannot be read to its end
   */
  async getTraffic(pattern?: string): Promise<TrafficItem[]> {
    const [writer, recorder] = [this.#writer, this.#recorder];
    if (writer === null || recorder === null) throw new CaptureError(SESSION_NOT_STARTED);
    const file = writer.path;
    await recorder.flush();
    if (recorder.failure !== null) throw new CaptureError(recorder.failure);
    if (isMissing(file)) throw new CaptureError(`Capture file not found: ${file}`);
    const { entries, truncated } = readCaptureFile(file);
    if (truncated) throw new CaptureError(truncatedMessage(file, entries.length));

    const regex = pattern ? new RegExp(pattern) : null;
    return entries
      .filter((entry) => LISTED_METHODS.has(entry.request.method) && wasSent(entry) && hasOutcome(entry))
      .filter((entry) => regex === null || regex.test(entry.request.url))
      .map(({ request, response }) => ({
        method: request.method,
        url: request.url,
        status: response?.status_code ?? NO_RESPONSE_STATUS,
      }));
  }

  /** Counts the requests to each URL that matches a regular expression. */
  async analyzeTraffic(pattern: string, method?: string): Promise<string> {
    const matching = await this.getTraffic(pattern);
    const traffic = method ? matching.filter((item) => item.method === method.toUpperCase()) : matching;
    if (traffic.length === 0) return `No traffic matching pattern: ${pattern}`;

    const counts = new Map<string, number>();
    for (const { url } of traffic) counts.set(url, (counts.get(url) ?? 0) + 1);
    return [
      `Traffic Analysis for pattern: ${pattern}`,
      ...(method ? [`  Method filter: ${method}`] : []),
      `  Total requests: ${traffic.length}`,
      "",
      "Requests by URL:",
      ...[...counts].sort(([, a], [, b]) => b - a).map(([url, count]) => `  [${count}x] ${url}`),
    ].join("\n");
  }

  /** Writes the list of the requests to a JSON file that only its owner may use. */
  async exportTraffic(outputPath: string): Promise<string> {
    const traffic = await this.getTraffic();
    await mkdir(dirname(outputPath), { recursive: true });
    await replaceWithPrivateFile(outputPath, async (file) => {
      await file.writeFile(JSON.stringify(traffic, null, 2));
    });
    return `Exported ${traffic.length} requests to ${outputPath}`;
  }
}

/**
 * Runs an action of Playwright on an element.
 *
 * @throws The `TimeoutError` of Playwright as it is; another failure as an error with its first line only, as the call
 *   log of Playwright quotes the typed text and the attributes of the element, such as the value of a password field
 */
async function withoutCallLog(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof errors.TimeoutError) throw error;
    throw new Error(errorMessage(error).split("\n", 1)[0]);
  }
}

function recordingError(failure: string, closeFailure: unknown): CaptureError {
  const error = new CaptureError(failure);
  if (closeFailure !== undefined) {
    logger.error("Closing the session failed", closeFailure);
    const type = errorTypeName(closeFailure);
    addNote(error, `Closing the session also failed: ${type}: ${errorMessage(closeFailure)}`);
    for (const note of notesOf(closeFailure)) addNote(error, note);
  }
  return error;
}

function hasOutcome(entry: CaptureEntry): boolean {
  return entry.response !== undefined || entry.failure !== undefined;
}

/** Returns the message for a capture file whose last line is cut. */
export function truncatedMessage(file: string, count: number): string {
  return `The last line of ${file} is cut: the capture ended while it was written. ${count} request(s) before it were read`;
}

function captureDataDir(): string {
  const directory = process.env.APP_DATA_DIR;
  if (directory) return directory;
  throw new CaptureError(
    "APP_DATA_DIR が設定されていません。キャプチャの保存先のディレクトリを APP_DATA_DIR で指定してください",
  );
}

/** What `investigator_get_status` returns. */
export type CaptureStatus =
  | { readonly active: false }
  | {
      readonly active: true;
      readonly domain: string;
      readonly output_file: string;
      readonly recording: boolean;
    };

interface ActiveCapture {
  readonly session: CaptureSession;
  readonly domain: string;
  readonly outputFile: string;
}

/** Holds the one capture session that the MCP tools share. */
export class CaptureSessionManager {
  readonly #lock = new Lock();
  #active: ActiveCapture | null = null;

  /**
   * Returns the running session if it is for the same domain, or starts one.
   *
   * @throws CaptureError if the session there is has another domain or no longer runs; it is kept until `close`.
   *   If the start fails, what was started is closed and nothing is kept.
   */
  async getOrCreate(domain: string, signal?: AbortSignal): Promise<CaptureSession> {
    return await this.#lock.run(async () => {
      if (this.#active === null) {
        this.#active = await this.#start(domain, signal);
        return this.#active.session;
      }
      const { session, domain: activeDomain } = this.#active;
      const stoppedReason = session.stoppedReason();
      if (stoppedReason !== null) {
        throw new CaptureError(
          `The existing capture session is not running: ${stoppedReason}. ` +
            "Call investigator_stop_capture, then start again.",
        );
      }
      if (domain !== activeDomain) {
        throw new CaptureError(
          `A capture session is already running for domain: ${activeDomain}. ` +
            "Call investigator_stop_capture before starting another one.",
        );
      }
      return session;
    }, signal);
  }

  async #start(domain: string, signal: AbortSignal | undefined): Promise<ActiveCapture> {
    const directory = captureDataDir();
    const outputFile = join(directory, `capture_${Math.floor(Date.now() / 1000)}.jsonl`);
    const session = new CaptureSession();
    try {
      await session.start({ output: outputFile, domain, signal });
    } catch (error) {
      await closeAll([["Closing the session after the failed start", () => session.close()]], error);
      throw error;
    }
    return { session, domain, outputFile };
  }

  /** Returns the session, or null if there is none. Waits for one that is starting or closing. */
  async getActiveSession(): Promise<CaptureSession | null> {
    return await this.#lock.run(async () => this.#active?.session ?? null);
  }

  /** Closes the session if there is one. It is forgotten even when closing it fails. */
  async close(): Promise<void> {
    await this.#lock.run(async () => {
      const active = this.#active;
      try {
        await active?.session.close();
      } finally {
        this.#active = null;
      }
    });
  }

  getStatus(): CaptureStatus {
    if (this.#active === null) return { active: false };
    const { session, domain, outputFile } = this.#active;
    return { active: true, domain, output_file: outputFile, recording: session.isRecording() };
  }
}

/** The session manager of this process. */
export const captureSessions = new CaptureSessionManager();

/** What an interactive capture is run with. */
export interface CaptureRunOptions extends CaptureOptions {
  /** The page to open first. */
  readonly initialUrl: string;
}

/**
 * Records the traffic of a browser the user operates, until every tab is closed or the signal is aborted.
 *
 * @throws CaptureError if the capture cannot start or not all of the traffic could be written; the reason of
 *   the signal if that ended it
 */
export async function runCaptureSession(options: CaptureRunOptions): Promise<void> {
  const session = new CaptureSession();
  try {
    const page = await session.start(options);
    await untilAborted(openInitialPage(page, options.initialUrl), options.signal);
    await untilAborted(session.waitForClose(), options.signal);
  } catch (error) {
    await closeAll([["Closing the capture session", () => session.close()]], error);
    throw error;
  }
  await session.close();
}

async function openInitialPage(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { timeout: NAVIGATION_TIMEOUT_MS, waitUntil: "domcontentloaded" });
  } catch (error) {
    logger.warning("Auto-navigation failed. Navigate manually in the browser", error);
  }
}
