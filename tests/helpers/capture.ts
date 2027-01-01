import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Request, type Response } from "playwright-core";
import { SessionManager } from "../../src/auth/session.ts";
import type { BodyFields, CaptureEntry, HeaderFields } from "../../src/investigator/capture_file.ts";
import { setEnv } from "./after_test.ts";
import { createSession } from "./session.ts";
import { makeTempDir } from "./temp_dir.ts";

export const FORMAT_LINE = '{"format":"note-mcp-capture","version":1}\n';

type MessageOverrides = Partial<HeaderFields> & { readonly [Key in keyof BodyFields]?: BodyFields[Key] };

export type CaptureEntryFields = Partial<Omit<CaptureEntry, "request" | "response">> & {
  readonly request?: MessageOverrides & { readonly method?: string; readonly url?: string };
  readonly response?: (MessageOverrides & { readonly status_code?: number; readonly reason?: string }) | null;
};

function bodyOf({ body = "", body_encoding, body_missing }: MessageOverrides): BodyFields {
  if (body === null) return { body, body_encoding: null, body_missing: body_missing ?? "unknown" };
  return { body, body_encoding: body_encoding ?? "text", body_missing };
}

/** Creates the entry of a GET that was answered with 200; null as the response leaves it out. */
export function captureEntry({ request, response, ...fields }: CaptureEntryFields = {}): CaptureEntry {
  return {
    id: 1,
    kind: "http",
    started_at: "2026-12-31T00:00:00.000Z",
    finished_at: "2026-12-31T00:00:01.000Z",
    ...fields,
    request: { method: "GET", url: "https://note.com/", headers: [], ...request, ...bodyOf(request ?? {}) },
    response:
      response === null
        ? undefined
        : { status_code: 200, reason: "OK", headers: [], ...response, ...bodyOf(response ?? {}) },
  };
}

/** Writes a capture file to a new folder and returns its path. */
export function writeCapture(entries: readonly CaptureEntryFields[], rest = ""): string {
  const file = join(makeTempDir(), "traffic.jsonl");
  const lines = entries.map((entry) => `${JSON.stringify(captureEntry(entry))}\n`);
  writeFileSync(file, FORMAT_LINE + lines.join("") + rest);
  return file;
}

export interface FakeRequestFields {
  readonly url?: string;
  readonly method?: string;
  readonly headers?: readonly (readonly [string, string])[] | Error;
  readonly postData?: Buffer | null;
  readonly failure?: string;
  readonly redirectedFrom?: Request;
  /** How many bytes came over the network; some if the request was sent, unless told otherwise. */
  readonly transferred?: number;
  /** When the response came, in ms after the request was sent. */
  readonly answeredAfter?: number;
  readonly resourceType?: string;
}

/** Creates what Playwright gives of a request. */
export function fakeRequest(fields: FakeRequestFields = {}): Request {
  const { url = "https://note.com/", method = "GET", headers = [["Host", "note.com"]], postData = null } = fields;
  const request = {
    url: () => url,
    method: () => method,
    headers: () => ({ "user-agent": "known before sending", ...contentTypeOf(headers) }),
    headersArray: async () => headerObjects(headers),
    postDataBuffer: () => postData,
    resourceType: () => fields.resourceType ?? "fetch",
    redirectedFrom: () => fields.redirectedFrom ?? null,
    failure: () => (fields.failure === undefined ? null : { errorText: fields.failure }),
    sizes: async () => ({
      responseHeadersSize: 0,
      responseBodySize: fields.transferred ?? (isSent(headers) ? 100 : 0),
    }),
    timing: () => ({
      startTime: fields.answeredAfter === undefined ? 0 : performance.timeOrigin + performance.now(),
      domainLookupStart: -1,
      domainLookupEnd: -1,
      connectStart: -1,
      secureConnectionStart: -1,
      connectEnd: -1,
      requestStart: fields.answeredAfter === undefined ? -1 : 0.25,
      responseStart: fields.answeredAfter ?? -1,
      responseEnd: -1,
    }),
  };
  return request as unknown as Request;
}

function isSent(headers: readonly (readonly [string, string])[] | Error): boolean {
  return !(headers instanceof Error) && headers.some(([name]) => /^(?:host|:authority)$/i.test(name));
}

function contentTypeOf(headers: readonly (readonly [string, string])[] | Error): Record<string, string> {
  const line = headers instanceof Error ? undefined : headers.find(([name]) => name === "Content-Type");
  return line === undefined ? {} : { "content-type": line[1] };
}

export interface FakeResponseFields {
  readonly status?: number;
  readonly headers?: readonly (readonly [string, string])[] | Error;
  readonly body?: Buffer | string | Promise<Buffer>;
  readonly fromServiceWorker?: boolean;
  /** The headers as Chrome gives them to the page; those that were sent unless told otherwise. */
  readonly known?: Readonly<Record<string, string>>;
  readonly httpVersion?: string;
}

/** Creates what Playwright gives of the response to a request, which declares its length unless it has other headers. */
export function fakeResponse(request: Request, fields: FakeResponseFields = {}): Response {
  const { status = 200, body = "", fromServiceWorker = false, httpVersion = "HTTP/1.1" } = fields;
  const length = typeof body === "string" ? Buffer.byteLength(body) : 0;
  const { headers = length === 0 ? [] : [["Content-Length", String(length)]] } = fields;
  const lines = headers instanceof Error ? [] : headers;
  const known = fields.known ?? Object.fromEntries(lines.map(([name, value]) => [name.toLowerCase(), value]));
  const response = {
    request: () => request,
    status: () => status,
    statusText: () => (status === 200 ? "OK" : ""),
    headers: () => known,
    httpVersion: async () => httpVersion,
    headersArray: async () => headerObjects(headers),
    body: async () => (typeof body === "string" ? Buffer.from(body) : await body),
    fromServiceWorker: () => fromServiceWorker,
  };
  return response as unknown as Response;
}

function headerObjects(headers: readonly (readonly [string, string])[] | Error): { name: string; value: string }[] {
  if (headers instanceof Error) throw headers;
  return headers.map(([name, value]) => ({ name, value }));
}

export interface SentOverDevTools {
  readonly url?: string;
  readonly method?: string;
  readonly contentType?: string;
  /** What the request sent; null if it sent a body that Chrome does not give, undefined if it sent none. */
  readonly body?: string | Buffer | null;
  /** When the response that leads to this request came. */
  readonly redirectedAfter?: number;
}

/** What Chrome loads for a page, such as an image, whose body Playwright may ask the server for again. */
export interface LoadedOverDevTools {
  readonly url?: string;
  readonly type?: string;
  /** Null if Chrome does not give it. */
  readonly body: string | null;
  readonly length?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly answeredAfter: number;
  readonly from?: "network" | "memory" | "disk";
}

function answer(answeredAfter: number): object {
  const notDone = { dnsStart: -1, dnsEnd: -1, connectStart: -1, sslStart: -1, connectEnd: -1 };
  const timing = { requestTime: 1, ...notDone, sendStart: 0.25, receiveHeadersEnd: answeredAfter };
  return { status: 200, statusText: "OK", headers: {}, timing };
}

/** Stands for a DevTools session, whose events a test emits. */
export class FakeDevTools extends EventEmitter {
  /** What the requests with a body that Playwright does not give sent, by the ID of the request. */
  readonly sentBodies = new Map<string, Buffer>();
  /** What the page loaded, by the ID of the request. */
  readonly responseBodies = new Map<string, string>();

  /** Reports that the page sent a request, whose body Playwright does not give. */
  sent(requestId: string, { url = "https://note.com/upload", method = "POST", ...fields }: SentOverDevTools): void {
    const { contentType, body, redirectedAfter } = fields;
    if (typeof body === "string" || body instanceof Buffer) this.sentBodies.set(requestId, Buffer.from(body));
    this.emit("Network.requestWillBeSent", {
      requestId,
      initiator: { type: "script" },
      request: {
        url,
        method,
        headers: contentType === undefined ? {} : { "Content-Type": contentType },
        ...(body === undefined ? {} : { hasPostData: true }),
      },
      ...(redirectedAfter === undefined ? {} : { redirectResponse: answer(redirectedAfter) }),
    });
  }

  /** Reports that a request was answered, and when, in ms after it was sent. */
  answered(requestId: string, answeredAfter: number, headers: Readonly<Record<string, string>> = {}): void {
    this.emit("Network.responseReceived", { requestId, response: { ...answer(answeredAfter), headers } });
  }

  /** Reports that the page asked for something and got the response, whose end {@link finished} reports. */
  loads(requestId: string, { url = "https://note.com/a", type = "Image", ...fields }: LoadedOverDevTools): void {
    const { body, length = body?.length ?? 0, headers = {}, answeredAfter, from = "network" } = fields;
    if (body !== null) this.responseBodies.set(requestId, body);
    const request = { url, method: "GET", headers };
    this.emit("Network.requestWillBeSent", { requestId, type, initiator: { type: "parser" }, request });
    if (from === "memory") this.emit("Network.requestServedFromCache", { requestId });
    const response = { ...answer(answeredAfter), headers: { "Content-Length": String(length) } };
    this.emit("Network.responseReceived", {
      requestId,
      type,
      response: { ...response, fromDiskCache: from === "disk" },
    });
  }

  /** Reports the end of what the page loaded. */
  finished(requestId: string): void {
    this.emit("Network.loadingFinished", { requestId, encodedDataLength: 0 });
  }

  async send(method: string, { requestId }: { requestId?: string } = {}): Promise<unknown> {
    if (method === "Network.getResponseBody") {
      const body = this.responseBodies.get(requestId ?? "");
      if (body === undefined) throw new Error("No data found for resource with given identifier");
      return { body: Buffer.from(body).toString("base64"), base64Encoded: true };
    }
    if (method !== "Network.getRequestPostData") return {};
    const body = this.sentBodies.get(requestId ?? "");
    if (body === undefined) throw new Error("No post data available for the request");
    return { postData: body.toString("base64"), base64Encoded: true };
  }
}

/** Stands for a tab. The user's actions on it are recorded in `actions`. */
export class FakePage extends EventEmitter {
  readonly actions: unknown[][] = [];
  closed = false;
  /** What the next action fails with. */
  failure: Error | null = null;
  /** What waiting for the tab to close fails with, instead of waiting. */
  waitFailure: Error | null = null;

  readonly keyboard = {
    press: (key: string) => this.#act("press", key),
    type: (text: string) => this.#act("type", text),
  };

  async #act(...action: unknown[]): Promise<void> {
    this.actions.push(action);
    if (this.failure !== null) throw this.failure;
  }

  goto = (url: string, options: unknown): Promise<void> => this.#act("goto", url, options);
  click = (selector: string): Promise<void> => this.#act("click", selector);
  fill = (selector: string, text: string): Promise<void> => this.#act("fill", selector, text);

  async title(): Promise<string> {
    return "題";
  }

  async content(): Promise<string> {
    await this.#act("content");
    return "<html></html>";
  }

  async screenshot(...options: unknown[]): Promise<Buffer> {
    await this.#act("screenshot", ...options);
    return Buffer.from("png");
  }

  isClosed(): boolean {
    return this.closed;
  }

  async waitForEvent(event: "close", { timeout }: { timeout: number }): Promise<void> {
    if (timeout !== 0) throw new Error("The wait for the user has a limit");
    if (this.waitFailure !== null) throw this.waitFailure;
    await new Promise((resolve) => this.once(event, resolve));
  }

  close(): void {
    this.closed = true;
    this.emit("close");
  }
}

/** Stands for the window whose traffic is recorded. */
export class FakeContext extends EventEmitter {
  readonly devTools = new FakeDevTools();
  readonly tabs: FakePage[] = [];
  readonly cookies: unknown[] = [];
  cookieFailure: Error | null = null;
  devToolsFailure: Error | null = null;

  pages(): FakePage[] {
    return this.tabs;
  }

  async newPage(): Promise<FakePage> {
    const page = new FakePage();
    this.tabs.push(page);
    this.emit("page", page);
    return page;
  }

  async newCDPSession(): Promise<FakeDevTools> {
    if (this.devToolsFailure !== null) throw this.devToolsFailure;
    return this.devTools;
  }

  async addCookies(cookies: readonly unknown[]): Promise<void> {
    if (this.cookieFailure !== null) throw this.cookieFailure;
    this.cookies.push(...cookies);
  }

  /** Reports a request and its end, as Playwright does, with a response unless it is null. */
  exchange(request: FakeRequestFields, response: FakeResponseFields | null = {}): void {
    const sent = fakeRequest(request);
    this.emit("request", sent);
    if (response !== null) this.emit("response", fakeResponse(sent, response));
    this.emit(request.failure === undefined ? "requestfinished" : "requestfailed", sent);
  }
}

/** Stands for the browser. */
export class FakeBrowser {
  readonly context = new FakeContext();
  connected = true;
  closeCount = 0;
  closeFailure: Error | null = null;

  async newContext(): Promise<FakeContext> {
    return this.context;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async close(): Promise<void> {
    this.closeCount++;
    this.connected = false;
    for (const page of this.context.tabs) page.close();
    if (this.closeFailure !== null) throw this.closeFailure;
  }

  /** The tab the tools act on. */
  get page(): FakePage {
    const page = this.context.tabs[0];
    if (page === undefined) throw new Error("No tab is open");
    return page;
  }
}

/** The browsers that were started instead of Chromium, and with which options. */
export interface FakeLaunches {
  readonly browsers: FakeBrowser[];
  readonly options: unknown[];
  /** What the next start fails with. */
  failure: Error | null;
  /** Prepares a browser before it is returned. */
  prepare: (browser: FakeBrowser) => void;
  /** The browser, if exactly one was started. */
  readonly browser: FakeBrowser;
}

/** Starts fake browsers in place of Chromium until the test ends. */
export function fakeLaunches(): FakeLaunches {
  const launches: FakeLaunches = {
    browsers: [],
    options: [],
    failure: null,
    prepare: () => {},
    get browser() {
      const [browser, ...others] = this.browsers;
      if (browser === undefined || others.length > 0) throw new Error(`${this.browsers.length} browsers were started`);
      return browser;
    },
  };
  spyOn(chromium, "launch").mockImplementation(async (options) => {
    launches.options.push(options);
    if (launches.failure !== null) throw launches.failure;
    const browser = new FakeBrowser();
    launches.prepare(browser);
    launches.browsers.push(browser);
    return browser as unknown as Browser;
  });
  return launches;
}

/** Gives the location of the file session, and saves a session there unless told not to. */
export async function useFileSession({ saved = true }: { saved?: boolean } = {}): Promise<string> {
  const directory = makeTempDir();
  setEnv("USE_FILE_SESSION", "1");
  setEnv("NOTE_MCP_DATA_DIR", directory);
  if (saved) await new SessionManager().save(createSession());
  return directory;
}

/** What was written to the two outputs of the process. */
export interface WrittenOutput {
  stdout: string;
  stderr: string;
}

/** Keeps what is written to stdout and stderr until the test ends. */
export function captureOutput(): WrittenOutput {
  const written: WrittenOutput = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const) {
    spyOn(process[name], "write").mockImplementation((text) => {
      written[name] += text;
      return true;
    });
  }
  return written;
}
