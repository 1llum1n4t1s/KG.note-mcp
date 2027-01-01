import type { BrowserContext, CDPSession, Page } from "playwright-core";
import type { HeaderLine } from "./capture_body.ts";
import type { EmptyMessage, TappedMessages } from "./evidence.ts";
import { TappedBodies } from "./tapped_bodies.ts";

/** What a server answered, with the headers as Chrome gives them. */
export interface TappedResponse {
  readonly status: number;
  readonly reason: string;
  readonly headers: readonly HeaderLine[];
}

/** A CORS preflight, which Playwright does not report. */
export interface Preflight {
  readonly url: string;
  readonly method: string;
  readonly startedAt: Date;
  /** Null if it is still running. */
  readonly finishedAt: Date | null;
  readonly headers: readonly HeaderLine[];
  /** The headers as they were sent, or null if Chrome did not tell. */
  readonly sentHeaders: readonly HeaderLine[] | null;
  readonly response: TappedResponse | null;
  /** The headers of the response as the server sent them, or null if Chrome did not tell. */
  readonly receivedHeaders: readonly HeaderLine[] | null;
  readonly failure: string | undefined;
}

/** A WebSocket of a page, of which Playwright reports only the URL and the messages that are not empty. */
export interface TappedSocket extends TappedMessages {
  /** The headers of the handshake, or null if it was not sent. */
  readonly requestHeaders: readonly HeaderLine[] | null;
  readonly response: TappedResponse | null;
}

/** Receives the preflights of the watched pages. */
export interface PreflightListener {
  onPreflight(preflight: Preflight): void;
}

type HeadersOnTheWire = Partial<Pick<Preflight, "sentHeaders" | "receivedHeaders">>;

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

interface OpenSocket extends Mutable<TappedSocket> {
  readonly empty: EmptyMessage[];
  /** Whether Playwright does not report it, as the tab went to another page before the handshake was sent. */
  isLost: boolean;
  /** Resolves once all that Chrome has reported up to now has come. */
  readonly settle: () => Promise<unknown>;
}

interface SocketsOfUrl {
  count: number;
  /** Null if there is more than one, as nothing tells them apart. */
  only: OpenSocket | null;
}

const TEXT_OPCODE = 1;
const MESSAGE_OPCODES: ReadonlySet<number> = new Set([TEXT_OPCODE, 2]);
/** How many requests are kept of which Chrome told the headers first. Few are open at once. */
const MAX_EARLY_HEADERS = 1_000;
const NOT_TOLD_APART = "The handshake could not be told apart from that of another WebSocket with this URL";

function headerLines(headers: Readonly<Record<string, string>>): HeaderLine[] {
  return Object.entries(headers).flatMap(([name, value]) => value.split("\n").map((line): HeaderLine => [name, line]));
}

/** Reads over the DevTools protocol what Playwright's events leave out of the traffic of a page. */
export class DevToolsTap {
  /** What Playwright does not give as it was. */
  readonly bodies: TappedBodies;
  readonly #listener: PreflightListener;
  readonly #accepts: (url: string) => boolean;
  readonly #preflights = new Set<Mutable<Preflight>>();
  readonly #sockets = new Map<string, SocketsOfUrl>();

  /** @param accepts Tells whether the traffic of a URL is recorded; the rest is not read */
  constructor(listener: PreflightListener, accepts: (url: string) => boolean) {
    this.#listener = listener;
    this.#accepts = accepts;
    this.bodies = new TappedBodies(accepts);
  }

  /** Starts reading the traffic of a page. What the page sent before this resolves may be missed. */
  async watch(context: BrowserContext, page: Page): Promise<void> {
    const session = await context.newCDPSession(page);
    this.#watchPreflights(session);
    this.bodies.watch(session);
    this.#watchSockets(session, page);
    await session.send("Network.enable");
  }

  /** Reports the preflights that are still running. */
  reportRunningPreflights(): void {
    for (const preflight of this.#preflights) this.#listener.onPreflight(preflight);
    this.#preflights.clear();
  }

  /**
   * Returns what was read of the only WebSocket with a URL.
   *
   * Playwright and the DevTools protocol do not tell which of several is which. Playwright also reports those of workers
   * and of frames of other sites, which are not read here, so that one on both sides is the same. It reports one of a
   * page once the handshake is sent, so that until then the one it has reported is another.
   *
   * @param countReported Tells how many with this URL Playwright has reported since the capture began
   * @returns Why it is not known which one it is, if there are others or none was read
   */
  async findSocket(url: string, countReported: () => number): Promise<TappedSocket | string> {
    const sockets = this.#sockets.get(url);
    if (sockets === undefined) {
      if (countReported() > 1) return NOT_TOLD_APART;
      return "Chrome did not report the handshake, as in a worker or a frame of another site";
    }
    // Another one may have been reported only to one side so far
    const wasSent = sockets.only !== null && sockets.only.requestHeaders !== null;
    await sockets.only?.settle();
    const { only } = sockets;
    return !wasSent || only === null || only.isLost || countReported() !== 1 ? NOT_TOLD_APART : only;
  }

  #watchPreflights(session: CDPSession): void {
    const open = new Map<string, Mutable<Preflight>>();
    const early = new Map<string, HeadersOnTheWire>();
    const onHeaders = (requestId: string, headers: HeadersOnTheWire): void => {
      const preflight = open.get(requestId);
      if (preflight !== undefined) {
        Object.assign(preflight, headers);
        return;
      }
      early.set(requestId, { ...early.get(requestId), ...headers });
      const [oldest] = early.keys();
      if (early.size > MAX_EARLY_HEADERS && oldest !== undefined) early.delete(oldest);
    };
    const finish = (requestId: string, failure?: string): void => {
      const preflight = open.get(requestId);
      if (preflight === undefined) return;
      open.delete(requestId);
      if (!this.#preflights.delete(preflight)) return;
      Object.assign(preflight, { failure, finishedAt: new Date() });
      this.#listener.onPreflight(preflight);
    };
    session.on("Network.requestWillBeSent", ({ requestId, request, initiator }) => {
      if (initiator.type !== "preflight" || !this.#accepts(request.url)) return;
      const preflight = {
        url: request.url,
        method: request.method,
        startedAt: new Date(),
        finishedAt: null,
        headers: headerLines(request.headers),
        sentHeaders: null,
        response: null,
        receivedHeaders: null,
        failure: undefined,
        ...early.get(requestId),
      };
      early.delete(requestId);
      open.set(requestId, preflight);
      this.#preflights.add(preflight);
    });
    session.on("Network.requestWillBeSentExtraInfo", ({ requestId, headers }) =>
      onHeaders(requestId, { sentHeaders: headerLines(headers) }),
    );
    session.on("Network.responseReceivedExtraInfo", ({ requestId, headers }) =>
      onHeaders(requestId, { receivedHeaders: headerLines(headers) }),
    );
    session.on("Network.responseReceived", ({ requestId, response }) => {
      const preflight = open.get(requestId);
      if (preflight === undefined) return;
      const { status, statusText, headers } = response;
      preflight.response = { status, reason: statusText, headers: headerLines(headers) };
    });
    session.on("Network.loadingFinished", ({ requestId }) => finish(requestId));
    session.on("Network.loadingFailed", ({ requestId, errorText }) => finish(requestId, errorText));
  }

  #watchSockets(session: CDPSession, page: Page): void {
    const open = new Map<string, OpenSocket>();
    let isClosed = false;
    session.on("close", () => {
      isClosed = true;
    });
    const settle = async (): Promise<unknown> => (isClosed ? undefined : await session.send("Page.getFrameTree"));
    session.on("Network.webSocketCreated", ({ requestId, url }) => {
      if (!this.#accepts(url)) return;
      const sockets = this.#sockets.get(url);
      if (sockets !== undefined) {
        sockets.count++;
        sockets.only = null;
        return;
      }
      const socket = { requestHeaders: null, response: null, count: 0, empty: [], isLost: false, settle };
      open.set(requestId, socket);
      this.#sockets.set(url, { count: 1, only: socket });
    });
    page.on("framenavigated", (frame) => {
      if (frame.parentFrame() !== null) return;
      for (const socket of open.values()) socket.isLost ||= socket.requestHeaders === null;
    });
    session.on("Network.webSocketWillSendHandshakeRequest", ({ requestId, request }) => {
      const socket = open.get(requestId);
      if (socket !== undefined) socket.requestHeaders = headerLines(request.headers);
    });
    session.on("Network.webSocketHandshakeResponseReceived", ({ requestId, response }) => {
      const socket = open.get(requestId);
      if (socket === undefined) return;
      const { status, statusText, headers, requestHeaders } = response;
      socket.response = { status, reason: statusText, headers: headerLines(headers) };
      if (requestHeaders !== undefined) socket.requestHeaders = headerLines(requestHeaders);
    });
    const onMessage = (fromClient: boolean, requestId: string, opcode: number, payload: string): void => {
      const socket = open.get(requestId);
      if (socket === undefined || !MESSAGE_OPCODES.has(opcode)) return;
      if (payload !== "") socket.count++;
      else {
        const at = new Date().toISOString();
        const isText = opcode === TEXT_OPCODE;
        socket.empty.push({ fromClient, isText, mayBeBlob: fromClient && !isText, at, before: socket.count });
      }
    };
    session.on("Network.webSocketFrameSent", ({ requestId, response }) =>
      onMessage(true, requestId, response.opcode, response.payloadData),
    );
    session.on("Network.webSocketFrameReceived", ({ requestId, response }) =>
      onMessage(false, requestId, response.opcode, response.payloadData),
    );
    session.on("Network.webSocketClosed", ({ requestId }) => void open.delete(requestId));
  }
}
