import type { BrowserContext, Page, Request, Response, WebSocket } from "playwright-core";
import { errorMessage, errorTypeName } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { sleep } from "../utils/wait.ts";
import { type HeaderLine, headerValue, multipartBoundary } from "./capture_body.ts";
import type { CaptureFileWriter, MessageFields, ServedFrom } from "./capture_file.ts";
import { DevToolsTap, type Preflight, type TappedResponse, type TappedSocket } from "./devtools_tap.ts";
import {
  bodyOfBrowserRequest,
  type JudgedEntry,
  type JudgedHeaders,
  judgeMessages,
  judgeReceivedBody,
  judgeReceivedHeaders,
  judgeSentBody,
  judgeSentHeaders,
  type ReadBody,
  type ReadHeaders,
  readHeadersAsSent,
  toMessage,
  unknownHandshake,
  wereSent,
} from "./evidence.ts";
import { matchesDomain } from "./filters.ts";
import { mayBeLoadedAgain, stepTimes } from "./tapped_bodies.ts";

const logger = getLogger("investigator/recorder");

/** How long the recorder waits. Together less than the limit of a close step. */
export const recorderLimits = {
  /** For what Chrome is asked of one request, such as its body. */
  readMs: 4_000,
  /** For the requests that are running when the capture stops. */
  stopMs: 3_000,
  /** For the request that follows a redirect. None follows one that the page reads by itself. */
  redirectMs: 500,
};

const RECORDED_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "ws:", "wss:"]);
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const NOT_FINISHED = "The capture stopped before the response ended";
const NOT_TOLD =
  "Chrome gave the body to no request that is told to be this one, as from the cache, in a worker or in a tab just opened";

type Received = NonNullable<JudgedEntry["response"]>;

interface PendingRequest {
  readonly id: number;
  readonly request: Request;
  readonly startedAt: Date;
  response: Response | null;
  /** Null if there is no response yet, or Playwright may load it again. */
  body: Promise<Buffer> | null;
}

interface PendingSocket {
  readonly id: number;
  readonly socket: WebSocket;
  readonly startedAt: Date;
  readonly messages: MessageFields["messages"];
  failure: string | undefined;
}

function reasonOf(error: unknown): string {
  return (errorMessage(error).split("\n", 1)[0] ?? "").replace(/^(?:\w+\.)?body: /, "");
}

type Within = <T>(work: Promise<T>) => Promise<T>;

/** Returns what limits the reads of one entry. The limit is for all of them together. */
function readLimit(): Within {
  const { readMs } = recorderLimits;
  const end = performance.now() + readMs;
  return async (work) => {
    const limit = new AbortController();
    const late = sleep(Math.max(0, end - performance.now()), limit.signal).then(() => {
      throw new Error(`Chrome did not give it within ${readMs / 1000} seconds`);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      late.catch(() => undefined);
      limit.abort();
    }
  };
}

/** Returns what tells a multipart request from others, which as a rule have another boundary, or null. */
function formOf(request: Request): string | null {
  const boundary = multipartBoundary(request.headers()["content-type"] ?? null);
  return boundary === null ? null : `${boundary} ${request.method()} ${request.url()}`;
}

async function readHeaders(
  sent: Promise<{ name: string; value: string }[]>,
  known: readonly HeaderLine[],
  within: Within,
): Promise<ReadHeaders> {
  try {
    return { lines: (await within(sent)).map(({ name, value }): HeaderLine => [name, value]), failure: null };
  } catch (error) {
    return { lines: known, failure: reasonOf(error) };
  }
}

async function readBody(body: Promise<Buffer | null>, within: Within): Promise<ReadBody> {
  try {
    const bytes = await within(body);
    return bytes === null ? { missing: NOT_TOLD } : { bytes };
  } catch (error) {
    return { missing: reasonOf(error) };
  }
}

/** Tells whether a response came in frames that mark its end. Chrome reports other protocols as HTTP/1.1 if in doubt. */
async function isFramed(response: Response, within: Within): Promise<boolean> {
  try {
    return /^(?:HTTP\/[23]|h[23])/i.test(await within(response.httpVersion()));
  } catch {
    return false;
  }
}

/** Returns how many bytes of a response came over the network. If Chrome does not tell it, Playwright gives more than 0. */
async function readTransferred(response: Response, within: Within): Promise<number | null> {
  try {
    const { responseHeadersSize, responseBodySize } = await within(response.request().sizes());
    return responseHeadersSize + responseBodySize;
  } catch {
    return null;
  }
}

function servedFrom(response: Response, sent: JudgedHeaders, transferred: number | null): ServedFrom | undefined {
  if (response.fromServiceWorker()) return "service_worker";
  if (wereSent(sent)) return "network";
  return transferred === 0 ? "cache" : undefined;
}

/** Returns what Chrome reported over the DevTools protocol, which does not give a body. */
function tappedFields(
  method: string,
  response: TappedResponse,
  received: readonly HeaderLine[] | null,
  sent: JudgedHeaders,
): Received {
  const { status, reason, headers: known } = response;
  const facts = {
    resourceType: "other",
    isFramed: false,
    servedFrom: "network",
    transferred: null,
    failure: null,
  } as const;
  const missing = "Chrome does not give the body of a preflight";
  return {
    status_code: status,
    reason,
    ...judgeReceivedHeaders(readHeadersAsSent(received, known), known, sent),
    ...judgeReceivedBody({ missing }, { method, status, known, ...facts }),
  };
}

/** Writes the HTTP traffic of a browser context to a capture file, one entry when each request ends. */
export class TrafficRecorder {
  readonly #writer: CaptureFileWriter;
  readonly #domain: string | null;
  readonly #tap: DevToolsTap;
  readonly #requests = new Map<Request, PendingRequest>();
  readonly #sockets = new Map<WebSocket, PendingSocket>();
  readonly #ids = new WeakMap<Request, number>();
  /** The requests sent before the stop, also those that are not recorded, and where they were redirected to. */
  readonly #sentInTime = new WeakSet<Request>();
  /** The requests whose redirect was not followed yet. */
  readonly #redirecting = new Set<Request>();
  readonly #socketCounts = new Map<string, number>();
  readonly #forms = new Map<string, number>();
  readonly #writing = new Set<Promise<void>>();
  #context: BrowserContext | null = null;
  #lastId = 0;
  #state: "recording" | "stopping" | "stopped" = "recording";
  #failure: string | null = null;
  #idle: (() => void) | null = null;

  /** @param domain Records only the hosts that contain this text; null records all */
  constructor(writer: CaptureFileWriter, domain: string | null) {
    this.#writer = writer;
    this.#domain = domain;
    this.#tap = new DevToolsTap(this, (url) => this.#accepts(url));
  }

  /** Why the recording ended by itself, or null while it goes on. */
  get failure(): string | null {
    return this.#failure;
  }

  /** Starts recording. Call it before the context has a page, whose first traffic would be missed. */
  attach(context: BrowserContext): void {
    this.#context = context;
    context.on("request", (request) => this.#onRequest(request));
    context.on("response", (response) => this.#onResponse(response));
    context.on("requestfinished", (request) => this.#onRequestEnd(request));
    context.on("requestfailed", (request) => this.#onRequestEnd(request));
    context.on("page", (page) => {
      page.on("websocket", (socket) => this.#onWebSocket(socket));
      this.#track(this.#watch(context, page));
    });
  }

  /** Waits until the tabs are watched, and the entries of the requests that have ended are in the file. */
  async flush(): Promise<void> {
    while (this.#writing.size > 0) await Promise.all(this.#writing);
  }

  /**
   * Ends the recording after the running requests have ended, or after a limit if they do not.
   *
   * What is still running then is written with what is known of it, and with why the rest is missing.
   */
  async stop(): Promise<void> {
    this.#state = "stopping";
    const isOpen = this.#context?.pages().some((page) => !page.isClosed()) ?? false;
    if (isOpen && !this.#isIdle()) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#idle = resolve;
      const limit = new AbortController();
      await Promise.race([promise, sleep(recorderLimits.stopMs, limit.signal).catch(() => undefined)]);
      limit.abort();
    }
    this.#tap.reportRunningPreflights();
    this.#state = "stopped";
    for (const pending of this.#requests.values())
      this.#track(this.#write(() => this.#requestEntry(pending, undefined)));
    this.#requests.clear();
    for (const pending of this.#sockets.values()) this.#track(this.#write(() => this.#socketEntry(pending, undefined)));
    this.#sockets.clear();
    await this.flush();
  }

  onPreflight(preflight: Preflight): void {
    if (this.#state === "stopped") return;
    const { url, method, headers, sentHeaders, response, receivedHeaders, startedAt, finishedAt, failure } = preflight;
    const sent = judgeSentHeaders({ lines: sentHeaders ?? headers, failure: null });
    const entry: JudgedEntry = {
      id: ++this.#lastId,
      kind: "http",
      started_at: startedAt.toISOString(),
      finished_at: finishedAt?.toISOString(),
      request: { method, url, ...sent, ...bodyOfBrowserRequest("preflight") },
      response: response === null ? undefined : tappedFields(method, response, receivedHeaders, sent),
      failure,
    };
    this.#track(this.#write(() => entry));
  }

  #accepts(url: string): boolean {
    if (!RECORDED_PROTOCOLS.has(URL.parse(url)?.protocol ?? "")) return false;
    return this.#domain === null || matchesDomain(url, this.#domain);
  }

  async #watch(context: BrowserContext, page: Page): Promise<void> {
    try {
      await readLimit()(this.#tap.watch(context, page));
    } catch (error) {
      if (page.isClosed()) return;
      logger.warning("The bodies with files and the CORS preflights of a tab will not be recorded", error);
    }
  }

  #track(work: Promise<void>): void {
    this.#writing.add(work);
    void work.finally(() => this.#writing.delete(work));
  }

  async #write(build: () => JudgedEntry | Promise<JudgedEntry>): Promise<void> {
    try {
      const entry = await build();
      if (this.#failure === null) this.#writer.append(entry);
    } catch (error) {
      this.#failure ??=
        `The recording stopped during the capture: ${errorTypeName(error)}: ${errorMessage(error)} ` +
        `(traffic after that is not recorded; ${this.#writer.path} holds the traffic before it)`;
      logger.error("The recording stopped", error);
    }
  }

  #isIdle(): boolean {
    return this.#requests.size === 0 && this.#redirecting.size === 0;
  }

  #settle(): void {
    if (this.#isIdle()) this.#idle?.();
  }

  #onRequest(request: Request): void {
    const previous = request.redirectedFrom();
    const isInTime = this.#state === "recording" || (previous !== null && this.#sentInTime.has(previous));
    if (this.#state === "stopped" || !isInTime) return;
    this.#sentInTime.add(request);
    if (this.#accepts(request.url())) {
      const id = ++this.#lastId;
      this.#ids.set(request, id);
      const form = formOf(request);
      if (form !== null) this.#forms.set(form, (this.#forms.get(form) ?? 0) + 1);
      this.#requests.set(request, { id, request, startedAt: new Date(), response: null, body: null });
    }
    if (previous !== null && this.#redirecting.delete(previous)) this.#settle();
  }

  /** Waits for the request that a redirect leads to, which Playwright reports a moment later. */
  #awaitRedirect(request: Request): void {
    this.#redirecting.add(request);
    setTimeout(() => {
      if (this.#redirecting.delete(request)) this.#settle();
    }, recorderLimits.redirectMs).unref();
  }

  #onResponse(response: Response): void {
    const pending = this.#requests.get(response.request());
    if (pending === undefined) return;
    pending.response = response;
    if (mayBeLoadedAgain(pending.request, response.status(), response.headers())) return;
    // Asked for now: once the page has gone on to another one, Chrome no longer has the body
    pending.body = response.body();
    pending.body.catch(() => undefined);
  }

  #onRequestEnd(request: Request): void {
    const pending = this.#requests.get(request);
    if (pending === undefined) return;
    this.#requests.delete(request);
    const finishedAt = new Date();
    this.#track(this.#write(() => this.#requestEntry(pending, finishedAt)));
    const { response } = pending;
    if (
      response !== null &&
      REDIRECTS.has(response.status()) &&
      headerValue(Object.entries(response.headers()), "location") !== null
    ) {
      this.#awaitRedirect(request);
    }
    this.#settle();
  }

  #onWebSocket(socket: WebSocket): void {
    const url = socket.url();
    if (this.#state === "stopped" || !this.#accepts(url)) return;
    this.#socketCounts.set(url, (this.#socketCounts.get(url) ?? 0) + 1);
    if (this.#state === "stopping") return;
    const pending: PendingSocket = {
      id: ++this.#lastId,
      socket,
      startedAt: new Date(),
      messages: [],
      failure: undefined,
    };
    this.#sockets.set(socket, pending);
    const onMessage = (fromClient: boolean, payload: string | Buffer): void => {
      pending.messages.push(toMessage(fromClient, new Date().toISOString(), payload));
    };
    socket.on("framesent", ({ payload }) => onMessage(true, payload));
    socket.on("framereceived", ({ payload }) => onMessage(false, payload));
    socket.on("socketerror", (error) => {
      pending.failure = error;
    });
    socket.on("close", () => {
      if (!this.#sockets.delete(socket)) return;
      const finishedAt = new Date();
      this.#track(this.#write(() => this.#socketEntry(pending, finishedAt)));
    });
  }

  async #readSentBody(request: Request, sent: JudgedHeaders, within: Within): Promise<Buffer | null> {
    const contentType = headerValue(sent.headers, "content-type");
    const isOnlyForm = this.#forms.get(formOf(request) ?? "") === 1;
    const boundary = isOnlyForm ? multipartBoundary(contentType) : null;
    const wanted = { method: request.method(), url: request.url(), times: stepTimes(request), boundary };
    return await within(this.#tap.bodies.take(wanted));
  }

  /** Reads the body of a response that Playwright may load again. Only one of a server has times that tell it. */
  async #readAnswer(request: Request, sent: JudgedHeaders): Promise<Buffer | null> {
    const times = wereSent(sent) ? stepTimes(request) : null;
    return await this.#tap.bodies.take({ method: request.method(), url: request.url(), times, boundary: null });
  }

  #redirectedFrom(request: Request): JudgedEntry["redirected_from"] {
    const previous = request.redirectedFrom();
    return previous === null ? undefined : { id: this.#ids.get(previous), url: previous.url() };
  }

  /** @param finishedAt Undefined if the request is still running */
  async #requestEntry(pending: PendingRequest, finishedAt: Date | undefined): Promise<JudgedEntry> {
    const { request, response } = pending;
    const within = readLimit();
    const method = request.method();
    const sending = readHeaders(request.headersArray(), Object.entries(request.headers()), within);
    const answering = response === null ? null : this.#received(response, pending, finishedAt, sending, within);
    const sent = judgeSentHeaders(await sending);
    const body = await judgeSentBody(method, sent, request.postDataBuffer(), () =>
      this.#readSentBody(request, sent, within),
    );
    const answer = await answering;
    return {
      id: pending.id,
      kind: "http",
      started_at: pending.startedAt.toISOString(),
      finished_at: finishedAt?.toISOString(),
      redirected_from: this.#redirectedFrom(request),
      served_from: answer?.servedFrom,
      request: { method, url: request.url(), ...sent, ...body },
      response: answer?.received,
      failure: request.failure()?.errorText,
    };
  }

  async #received(
    response: Response,
    pending: PendingRequest,
    finishedAt: Date | undefined,
    sending: Promise<ReadHeaders>,
    within: Within,
  ): Promise<{ readonly received: Received; readonly servedFrom: ServedFrom | undefined }> {
    const { request } = pending;
    const known = Object.entries(response.headers());
    const hasEnded = finishedAt !== undefined;
    const sent = judgeSentHeaders(await sending);
    const [headers, read, framed, transferred] = await Promise.all([
      readHeaders(response.headersArray(), known, within),
      hasEnded ? readBody(pending.body ?? this.#readAnswer(request, sent), within) : { missing: NOT_FINISHED },
      // Chrome does not tell these before the end
      hasEnded ? isFramed(response, within) : false,
      hasEnded ? readTransferred(response, within) : null,
    ]);
    const source = servedFrom(response, sent, transferred);
    const body = judgeReceivedBody(read, {
      method: request.method(),
      status: response.status(),
      known,
      isFramed: framed,
      resourceType: request.resourceType(),
      servedFrom: source,
      transferred,
      failure: request.failure()?.errorText ?? null,
    });
    const received = {
      status_code: response.status(),
      reason: response.statusText(),
      ...judgeReceivedHeaders(headers, known, sent),
      ...body,
    };
    return { received, servedFrom: source };
  }

  async #socketEntry(pending: PendingSocket, finishedAt: Date | undefined): Promise<JudgedEntry> {
    const url = pending.socket.url();
    const method = "GET";
    const found = await this.#findSocket(url);
    const socket = typeof found === "string" ? null : found;
    const sent =
      typeof found === "string"
        ? unknownHandshake(found)
        : judgeSentHeaders({ lines: found.requestHeaders ?? [], failure: null });
    return {
      id: pending.id,
      kind: "websocket",
      started_at: pending.startedAt.toISOString(),
      finished_at: finishedAt?.toISOString(),
      request: { method, url, ...sent, ...bodyOfBrowserRequest("handshake") },
      response: socket?.response ? tappedFields(method, socket.response, socket.response.headers, sent) : undefined,
      failure: pending.failure,
      ...judgeMessages(pending.messages, socket),
    };
  }

  async #findSocket(url: string): Promise<TappedSocket | string> {
    try {
      return await readLimit()(this.#tap.findSocket(url, () => this.#socketCounts.get(url) ?? 0));
    } catch (error) {
      return reasonOf(error);
    }
  }
}
