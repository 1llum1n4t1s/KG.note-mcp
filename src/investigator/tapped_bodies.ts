import type { CDPSession, Request } from "playwright-core";
import { METHODS_WITHOUT_BODY, multipartBoundary } from "./capture_body.ts";

export const tappedBodyLimits = {
  /** How long a body is kept after its request ended. Longer than the recorder takes to ask for it. */
  keepMs: 10_000,
};

/** When the steps of a request took place, as the DevTools protocol tells it. */
interface StepTimes {
  readonly dnsStart: number;
  readonly dnsEnd: number;
  readonly connectStart: number;
  readonly sslStart: number;
  readonly connectEnd: number;
  readonly sendStart: number;
  readonly receiveHeadersEnd: number;
}

interface TappedBody {
  readonly method: string;
  readonly url: string;
  readonly boundary: string | null;
  /** What the request sent, or for a GET what was answered. */
  readonly bytes: Promise<Buffer | null>;
  /** Reads what was answered to a GET, once it has come. Null for another request. */
  readonly readAnswer: (() => void) | null;
  times: string | null;
}

/** What tells a request from the others. */
export interface WantedRequest {
  readonly method: string;
  readonly url: string;
  /** What {@link stepTimes} returns for the request. */
  readonly times: string | null;
  /** The boundary of a multipart body; null if the body is not one, or another request has the same. */
  readonly boundary: string | null;
}

type Headers = Readonly<Record<string, string>>;

/** What Playwright does not load again, unless it was fetched ahead of its use. */
const TYPES_LOADED_ONCE: ReadonlySet<string> = new Set(["document", "eventsource", "fetch", "xhr"]);

function headerOf(headers: Headers, name: string): string | null {
  return Object.entries(headers).find(([header]) => header.toLowerCase() === name)?.[1] ?? null;
}

function isLoadedOnce(method: string, resourceType: string, headers: Headers): boolean {
  if (method !== "GET") return true;
  return TYPES_LOADED_ONCE.has(resourceType.toLowerCase()) && headerOf(headers, "sec-purpose") === null;
}

/** Reads the length as Playwright does, which also takes what is no length, such as 1e3. */
function declaresBody(headers: Headers): boolean {
  return Boolean(Number(headerOf(headers, "content-length") ?? 0));
}

/**
 * Tells whether Playwright may load a response again when it is asked for the body.
 *
 * It does so if Chrome has no body though the response declares one, as of a broken image or what was fetched ahead. What
 * it returns is then not what the page got, and the server gets a request that the page did not send.
 */
export function mayBeLoadedAgain(request: Request, status: number, known: Headers): boolean {
  const isRedirect = status >= 300 && status <= 399;
  return (
    !isRedirect && declaresBody(known) && !isLoadedOnce(request.method(), request.resourceType(), request.headers())
  );
}

function joinTimes(times: StepTimes): string | null {
  const { dnsStart, dnsEnd, connectStart, sslStart, connectEnd, sendStart, receiveHeadersEnd } = times;
  if (sendStart < 0 || receiveHeadersEnd <= 0) return null;
  return [dnsStart, dnsEnd, connectStart, sslStart, connectEnd, sendStart, receiveHeadersEnd].join();
}

/**
 * Returns the times of the steps of a request, by which it is found among those that the DevTools protocol reports.
 *
 * They are in microseconds, and Playwright gives them as it gets them. The time of the start does not serve: Chrome
 * reports another one to each DevTools session. Null if the request was not answered by a server. Answers of the cache
 * have times too, but so short that many have the same.
 */
export function stepTimes(request: Request): string | null {
  const times = request.timing();
  return joinTimes({
    dnsStart: times.domainLookupStart,
    dnsEnd: times.domainLookupEnd,
    connectStart: times.connectStart,
    sslStart: times.secureConnectionStart,
    connectEnd: times.connectEnd,
    sendStart: times.requestStart,
    receiveHeadersEnd: times.responseStart,
  });
}

async function readSentBody(session: CDPSession, requestId: string): Promise<Buffer | null> {
  try {
    const { postData, base64Encoded } = await session.send("Network.getRequestPostData", { requestId });
    return Buffer.from(postData, base64Encoded ? "base64" : "utf8");
  } catch {
    // The caller records that the body is missing
    return null;
  }
}

async function readAnsweredBody(session: CDPSession, requestId: string): Promise<Buffer | null> {
  try {
    const { body, base64Encoded } = await session.send("Network.getResponseBody", { requestId });
    return Buffer.from(body, base64Encoded ? "base64" : "utf8");
  } catch {
    return null;
  }
}

/**
 * Keeps the bodies that Playwright does not give as they were.
 *
 * They are what the pages send with a file or a Blob, and the responses that Playwright may load again.
 */
export class TappedBodies {
  readonly #accepts: (url: string) => boolean;
  readonly #bodies = new Set<TappedBody>();

  /** @param accepts Tells whether the traffic of a URL is recorded; the rest is not read */
  constructor(accepts: (url: string) => boolean) {
    this.#accepts = accepts;
  }

  /** Reads the bodies of a page, from when its session reports the network. */
  watch(session: CDPSession): void {
    const open = new Map<string, TappedBody>();
    const keep = (requestId: string, fields: Omit<TappedBody, "times">): void => {
      const body = { ...fields, times: null };
      this.#bodies.add(body);
      open.set(requestId, body);
    };
    /** Forgets what was answered to a GET, as it is not needed or not of the network. */
    const dropAnswer = (requestId: string): void => {
      const body = open.get(requestId);
      if (body === undefined || body.readAnswer === null) return;
      this.#bodies.delete(body);
      open.delete(requestId);
    };
    const setTimes = (requestId: string, times: StepTimes | undefined): void => {
      const body = open.get(requestId);
      if (body !== undefined && times !== undefined) body.times = joinTimes(times);
    };
    const end = (requestId: string): void => {
      const body = open.get(requestId);
      if (body === undefined) return;
      open.delete(requestId);
      body.readAnswer?.();
      setTimeout(() => this.#bodies.delete(body), tappedBodyLimits.keepMs).unref();
    };
    session.on("Network.requestWillBeSent", ({ requestId, type = "Other", request, redirectResponse }) => {
      // The steps of a redirect all have one ID
      dropAnswer(requestId);
      setTimes(requestId, redirectResponse?.timing);
      end(requestId);
      const { url, method, headers, hasPostData, postDataEntries } = request;
      if (!this.#accepts(url)) return;
      if (!isLoadedOnce(method, type, headers)) {
        const { promise: bytes, resolve } = Promise.withResolvers<Buffer | null>();
        const readAnswer = (): void => resolve(readAnsweredBody(session, requestId));
        keep(requestId, { method, url, boundary: null, bytes, readAnswer });
      }
      if (hasPostData !== true || METHODS_WITHOUT_BODY.has(method)) return;
      if (postDataEntries?.every((entry) => entry.bytes !== undefined)) return;
      const boundary = multipartBoundary(headerOf(headers, "content-type"));
      keep(requestId, { method, url, boundary, bytes: readSentBody(session, requestId), readAnswer: null });
    });
    // Its times are those of the answer that the cache of the page has kept
    session.on("Network.requestServedFromCache", ({ requestId }) => dropAnswer(requestId));
    session.on("Network.responseReceived", ({ requestId, response }) => {
      if (response.fromDiskCache === true || !declaresBody(response.headers)) dropAnswer(requestId);
      setTimes(requestId, response.timing);
    });
    session.on("Network.loadingFinished", ({ requestId }) => end(requestId));
    session.on("Network.loadingFailed", ({ requestId }) => end(requestId));
    // A tab that is closed does not report the end of its requests
    session.on("close", () => {
      for (const requestId of [...open.keys()]) end(requestId);
    });
  }

  /**
   * Returns the body of a request, or for a GET that of its response, as far as Chrome gives it.
   *
   * A request is told by the times of its steps, or else by its boundary. Chrome leaves the files that are on the disk
   * out of a multipart body, which then is shorter than declared.
   *
   * @returns Null if Chrome gives none, or does not tell whose it is
   */
  async take({ method, url, times, boundary }: WantedRequest): Promise<Buffer | null> {
    const known = [...this.#bodies].filter((body) => body.method === method && body.url === url);
    const answered = known.filter((body) => times !== null && body.times === times);
    const found =
      answered.length > 0 ? answered : known.filter((body) => boundary !== null && body.boundary === boundary);
    const [body, ...others] = found;
    if (body === undefined || others.length > 0) return null;
    this.#bodies.delete(body);
    const bytes = await body.bytes;
    if (bytes === null || body.boundary === null) return bytes;
    return bytes.indexOf(`--${body.boundary}`) === 0 ? bytes : null;
  }
}
