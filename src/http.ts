import { TransportError, type TransportFailure } from "./errors.ts";
import { withoutUrlQueries } from "./utils/urls.ts";

/** How long a request with a small body waits for the next byte of the response, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** 1 Mbit/s, to which Japanese mobile plans slow down when their data is used up. */
const SLOWEST_UPLOAD_BYTES_PER_SECOND = 125_000;

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const SENDABLE_HEADER_PATTERN = /^[\t\x20-\x7e]*$/;
const DEBUG_HINT_PATTERN = / For more information, pass `verbose: true`.*$/s;

const SOCKET_ERROR_PATTERN = /^E[A-Z]+$/;

/**
 * Only the codes that cannot come after the request was sent: a refused or unresolved address, a refused certificate, a
 * proxy that opens no tunnel, and a URL that is none.
 *
 * Bun also uses EPROTO ("The TLS handshake failed") for a broken record or an alert after the whole request was sent, and
 * an OS may report ENETUNREACH, EHOSTUNREACH, EADDRNOTAVAIL and ETIMEDOUT on an open connection.
 */
const FAILURES_BEFORE_SENDING: readonly (readonly [RegExp, TransportFailure])[] = [
  [/^(?:ECONNREFUSED|ENOTFOUND|EAI_\w+|ConnectionRefused|FailedToOpenSocket)$/, "ConnectError"],
  [/^(?:CERT_\w+|UNABLE_TO_\w+|DEPTH_ZERO_\w+|SELF_SIGNED_\w+|ERR_TLS_CERT_ALTNAME_INVALID)$/, "ConnectError"],
  [/^(?:ERR_PROXY_TUNNEL|UnsupportedProxyProtocol)$/, "ProxyError"],
  [/^(?:ERR_INVALID_URL|ERR_INVALID_ARG_VALUE)$/, "UnsupportedProtocol"],
];

export interface HttpRequest {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | URLSearchParams | Uint8Array<ArrayBuffer> | undefined;
  /**
   * How long to wait for the next byte of the response, from the start of the request; each byte received starts it again.
   *
   * Bun does not count what is sent as activity, so `sendRequest` adds the time the body takes at 1 Mbit/s. Bun acts on
   * the limit up to 4 seconds late.
   */
  readonly idleTimeoutMs?: number;
  /** When to give up in any case, for a limit shorter than that. */
  readonly deadlineMs?: number;
  /** Follows redirects of a GET without the Cookie header, which is for the first host only. */
  readonly followRedirects?: boolean;
  /** False for a request to this computer, which the proxy of the environment must not get. */
  readonly viaProxy?: boolean;
  /** Cancels the request; its reason is thrown. */
  readonly signal?: AbortSignal;
}

/** A complete response. */
export class HttpResponse {
  constructor(
    readonly status: number,
    readonly headers: Headers,
    readonly content: Uint8Array,
  ) {}

  /** The body as UTF-8 text, with U+FFFD for what is not UTF-8. */
  get text(): string {
    return new TextDecoder().decode(this.content);
  }

  /** Whether the status is 2xx. */
  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  /**
   * Decodes the body.
   *
   * @throws SyntaxError if it is not JSON in UTF-8; unlike the one of `JSON.parse` it does not quote the body
   */
  json(): unknown {
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(this.content));
    } catch {
      throw new SyntaxError("The body of the response is not JSON");
    }
  }
}

function asTransportError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  if (error.name === "TimeoutError") return new TransportError("ReadTimeout", "The request timed out");
  if (!("code" in error) || typeof error.code !== "string") return error;
  const code = error.code;
  const beforeSending = FAILURES_BEFORE_SENDING.find(([pattern]) => pattern.test(code));
  const failure = beforeSending?.[1] ?? (SOCKET_ERROR_PATTERN.test(code) ? "ReadError" : "RemoteProtocolError");
  return new TransportError(failure, withoutUrlQueries(error.message.replace(DEBUG_HINT_PATTERN, "")));
}

function requireSendable(headers: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(headers)) {
    if (!SENDABLE_HEADER_PATTERN.test(value)) {
      throw new TransportError("LocalProtocolError", `The value of the header ${name} has a character it cannot carry`);
    }
  }
}

/** Returns how long the body takes at the slowest speed, in whole seconds: 0 for the usual JSON. */
function uploadTimeMs(body: HttpRequest["body"]): number {
  if (body === undefined || body instanceof URLSearchParams) return 0;
  return Math.floor(Buffer.byteLength(body) / SLOWEST_UPLOAD_BYTES_PER_SECOND) * 1000;
}

async function sendOnce(url: string, request: HttpRequest): Promise<HttpResponse> {
  const { headers = {}, body, idleTimeoutMs = DEFAULT_TIMEOUT_MS, deadlineMs, signal } = request;
  requireSendable(headers);
  const signals = [signal, deadlineMs === undefined ? undefined : AbortSignal.timeout(deadlineMs)];
  try {
    const response = await globalThis.fetch(url, {
      method: request.method ?? "GET",
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
      keepalive: false,
      timeout: idleTimeoutMs + uploadTimeMs(body),
      signal: AbortSignal.any(signals.filter((each) => each !== undefined)),
      ...(request.viaProxy === false ? { proxy: false } : {}),
    });
    return new HttpResponse(response.status, response.headers, await response.bytes());
  } catch (error) {
    throw signal?.aborted ? error : asTransportError(error);
  }
}

/**
 * Sends a request and reads the whole response.
 *
 * A connection is not kept for the next request: the server may close it just then, and it would not be known whether
 * that request arrived.
 *
 * @throws TransportError if there is no complete response. Its `notSent` tells that the request did not leave this
 *   computer; the query of the URL is not in its message.
 */
export async function sendRequest(url: string, request: HttpRequest = {}): Promise<HttpResponse> {
  let target = url;
  let { headers = {} } = request;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await sendOnce(target, { ...request, headers });
    const location = response.headers.get("location");
    if (!request.followRedirects || !REDIRECT_STATUSES.has(response.status) || location === null) return response;
    const next = URL.parse(location, target);
    if (next === null) throw new TransportError("RemoteProtocolError", "Invalid URL in the location header");
    target = next.href;
    headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "cookie"));
  }
  throw new TransportError("TooManyRedirects", "Exceeded the maximum of redirects");
}
