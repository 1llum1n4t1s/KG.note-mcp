import {
  contentLength,
  type EncodedBody,
  encodeBody,
  type HeaderLine,
  headerValue,
  METHODS_WITHOUT_BODY,
} from "./capture_body.ts";
import type { BodyFields, CaptureEntry, HeaderFields, MessageFields, ServedFrom } from "./capture_file.ts";

declare const judgedBody: unique symbol;
declare const judgedHeaders: unique symbol;
declare const judgedMessages: unique symbol;

/** A body of which something proves that it is whole or empty, or else with why it may not be. Only this file makes it. */
export type JudgedBody = BodyFields & { readonly [judgedBody]: true };

/** Headers that are proven to be those that were sent, or else with why they may not be. Only this file makes them. */
export type JudgedHeaders = HeaderFields & { readonly [judgedHeaders]: true };

/** The messages of a WebSocket, with why some may be missing unless none is. Only this file makes them. */
export type JudgedMessages = MessageFields & { readonly [judgedMessages]: true };

/** An entry whose every part was judged, which is the only kind the recorder writes. */
export type JudgedEntry = Omit<CaptureEntry, "request" | "response" | "messages" | "messages_missing"> & {
  readonly request: { readonly method: string; readonly url: string } & JudgedHeaders & JudgedBody;
  readonly response?:
    | ({ readonly status_code: number; readonly reason: string } & JudgedHeaders & JudgedBody)
    | undefined;
} & (JudgedMessages | { readonly messages?: undefined; readonly messages_missing?: undefined });

/** The headers that were read, and why others may be missing if the read failed. */
export interface ReadHeaders {
  readonly lines: readonly HeaderLine[];
  readonly failure: string | null;
}

/** What was read of a body: its bytes as far as Chrome gave them, or why there are none. */
export type ReadBody = { readonly bytes: Buffer } | { readonly missing: string };

/** What is known of a response, by which its body is judged. */
export interface ReceivedFacts {
  readonly method: string;
  readonly status: number;
  /** The headers as the page got them. Those of an answer that only confirmed the cache are not those of the body. */
  readonly known: readonly HeaderLine[];
  /** Whether it came in frames that mark its end, as in HTTP/2, and not as plain text like in HTTP/1.1. */
  readonly isFramed: boolean;
  readonly resourceType: string;
  /** Undefined if it is not known, as Chrome does not tell that the request was sent. */
  readonly servedFrom: ServedFrom | undefined;
  /** How many bytes came over the network with the headers, or null if Chrome did not tell. */
  readonly transferred: number | null;
  /** Why the request failed, also if that was after the response began. */
  readonly failure: string | null;
}

/** An empty message of a WebSocket, and how many messages came before it that are not empty. */
export interface EmptyMessage {
  readonly fromClient: boolean;
  readonly isText: boolean;
  /** Whether it may be a Blob, which Chrome reports without what is in it. */
  readonly mayBeBlob: boolean;
  readonly at: string;
  readonly before: number;
}

/** What the DevTools protocol told of the messages of a WebSocket. */
export interface TappedMessages {
  /** How many are not empty. */
  readonly count: number;
  readonly empty: readonly EmptyMessage[];
}

type Message = MessageFields["messages"][number];

const STATUSES_WITHOUT_BODY: ReadonlySet<number> = new Set([101, 204, 304]);
/** Of what Chrome loads for these it may report the end before all of it has come, as when an image is broken. */
const TYPES_READ_IN_PART: ReadonlySet<string> = new Set(["image", "media"]);
const REPLACEMENT_CHARACTER = Buffer.from("\ufffd");
const OWN_PAGE = "Chrome may have given a page of its own instead, such as its PDF viewer or an error page";
const NOT_AS_SENT = "Chrome did not give the headers as a server sent them, such as Set-Cookie";
const MAY_BE_BLOB = "Chrome tells a Blob that the page sends like an empty message, without what is in it";

function toJudgedBody(fields: BodyFields): JudgedBody {
  return fields as JudgedBody;
}

function whole(body: EncodedBody): JudgedBody {
  return toJudgedBody(body);
}

function partial(body: EncodedBody, reason: string): JudgedBody {
  return toJudgedBody({ ...body, body_missing: reason });
}

function unknown(reason: string): JudgedBody {
  return toJudgedBody({ body: null, body_encoding: null, body_missing: reason });
}

function empty(): JudgedBody {
  return whole({ body: "", body_encoding: "text" });
}

function toJudgedHeaders(headers: readonly HeaderLine[], reason?: string): JudgedHeaders {
  return { headers: [...headers], ...(reason === undefined ? {} : { headers_missing: reason }) } as JudgedHeaders;
}

/** Tells headers that were sent, which have the name of the host, from those known before. */
function haveHost(headers: readonly HeaderLine[]): boolean {
  return headers.some(([name]) => /^(?:host|:authority)$/i.test(name));
}

/** Tells whether headers are those that a request was sent with. */
export function wereSent({ headers, headers_missing }: JudgedHeaders): boolean {
  return headers_missing === undefined && haveHost(headers);
}

/** Judges the headers of a request: they are whole if they have the host, which Chrome adds when it sends them. */
export function judgeSentHeaders({ lines, failure }: ReadHeaders): JudgedHeaders {
  if (failure !== null) return toJudgedHeaders(lines, failure);
  if (haveHost(lines)) return toJudgedHeaders(lines);
  return toJudgedHeaders(lines, "Chrome gave only the headers known before the request was sent");
}

/** Returns what was read of the headers of a response over the DevTools protocol; null if Chrome told only those known. */
export function readHeadersAsSent(lines: readonly HeaderLine[] | null, known: readonly HeaderLine[]): ReadHeaders {
  return lines === null ? { lines: known, failure: NOT_AS_SENT } : { lines, failure: null };
}

/** Returns the headers of a WebSocket whose handshake is not known, and of which not even the response is. */
export function unknownHandshake(reason: string): JudgedHeaders {
  return toJudgedHeaders([], reason);
}

/**
 * Judges the headers of a response: they are whole if the request was sent, and nothing the page got is missing in them.
 *
 * Chrome leaves out headers such as Set-Cookie in a response that no server sent for this request.
 *
 * @param known The headers as the page got them
 */
export function judgeReceivedHeaders(
  { lines, failure }: ReadHeaders,
  known: readonly HeaderLine[],
  sent: JudgedHeaders,
): JudgedHeaders {
  if (failure !== null) return toJudgedHeaders(lines, failure);
  if (!wereSent(sent)) return toJudgedHeaders(lines, NOT_AS_SENT);
  const isOfBody =
    known.every(([name]) => headerValue(lines, name.toLowerCase()) !== null) &&
    contentLength(known) === contentLength(lines);
  if (isOfBody) return toJudgedHeaders(lines);
  return toJudgedHeaders(
    [...known, ...lines.filter(([name]) => headerValue(known, name.toLowerCase()) === null)],
    "The server only confirmed what the cache held: these are the headers of both answers",
  );
}

function missingPart(given: number, length: number | null): string | undefined {
  if (length === null) return `Chrome gave ${given} bytes, and does not tell whether that is all`;
  return given === length ? undefined : `Chrome gave only ${given} of ${length} bytes`;
}

/** Tells whether a request that was sent had no body by its headers. Over HTTP/2, they do not show a stream. */
function wasSentWithoutBody(sent: JudgedHeaders): boolean {
  const { headers } = sent;
  if (!wereSent(sent) || headerValue(headers, "transfer-encoding") !== null) return false;
  const length = headerValue(headers, "content-length");
  return length === "0" || (length === null && headerValue(headers, "host") !== null);
}

/**
 * Judges the body of a request.
 *
 * It is empty if its method has none or its headers as sent show that. It is whole if Playwright gives it, which it does
 * only for a body without a file or a Blob, or if what Chrome gives is as long as the headers declare.
 *
 * @param given What Playwright gives
 * @param readRest Reads the body that Chrome gives of this very request, if Playwright gives none
 * @throws What `readRest` throws is the reason why the body is missing
 */
export async function judgeSentBody(
  method: string,
  sent: JudgedHeaders,
  given: Buffer | null,
  readRest: () => Promise<Buffer | null>,
): Promise<JudgedBody> {
  const { headers } = sent;
  const contentType = headerValue(headers, "content-type");
  const length = contentLength(headers);
  const hasBytes = given !== null && given.length > 0;
  if (hasBytes && (length === null || given.length === length)) return whole(encodeBody(given, contentType));
  if (!hasBytes && (METHODS_WITHOUT_BODY.has(method) || wasSentWithoutBody(sent))) return empty();

  let bytes: Buffer | null;
  try {
    bytes = (await readRest()) ?? (hasBytes ? given : null);
  } catch (error) {
    return unknown(error instanceof Error ? error.message : String(error));
  }
  if (bytes !== null && bytes.length > 0) {
    const reason = missingPart(bytes.length, length);
    const body = encodeBody(bytes, contentType);
    return reason === undefined ? whole(body) : partial(body, reason);
  }
  const hadBody = length !== null || contentType !== null;
  return unknown(
    hadBody ? "Chrome did not give the body that was sent" : "Chrome does not tell whether a body was sent",
  );
}

/** Returns the body of a request that Chrome makes by itself and never with a body. */
export function bodyOfBrowserRequest(_kind: "preflight" | "handshake"): JudgedBody {
  return empty();
}

/** Returns why a body that came may not be whole, or undefined if something proves that it is. */
function doubtOf(bytes: Buffer, facts: ReceivedFacts): string | undefined {
  const { known, failure } = facts;
  if (failure !== null) return `The response broke off: ${failure}`;
  const length = contentLength(known);
  const isCompressed = (headerValue(known, "content-encoding") ?? "identity").toLowerCase() !== "identity";
  if (length !== null && !isCompressed) {
    if (bytes.length === length) return undefined;
    const converted = "text that Chrome converts to UTF-8 differs in length too";
    return `Chrome gave ${bytes.length} bytes, but the response declared ${length} (${converted})`;
  }
  const isReadInPart =
    TYPES_READ_IN_PART.has(facts.resourceType) ||
    /^(?:image|video|audio)\//i.test(headerValue(known, "content-type") ?? "");
  if (isReadInPart) return "Chrome may stop reading an image or a video before its end, and does not tell";
  if (facts.servedFrom === "service_worker")
    return "A service worker gave the body, and does not tell whether it is whole";
  // Chrome reports a failure if the end that these announce does not come
  const isChunked = /(?:^|,)\s*chunked\s*$/i.test(headerValue(known, "transfer-encoding") ?? "");
  if (!facts.isFramed && !isChunked && length === null) {
    return "The end of the connection ended the response, which does not tell whether it is whole";
  }
  if (bytes.includes(REPLACEMENT_CHARACTER)) {
    return "The body has the character U+FFFD, which Chrome also puts in place of bytes that are no text";
  }
  return undefined;
}

/** Tells whether Chrome shows a page as it came, by its type. A PDF is shown in a viewer, also one without a type. */
function isShownAsItCame(known: readonly HeaderLine[]): boolean {
  const type = /^\s*([^\s;/]+\/[^\s;,]+)/.exec(headerValue(known, "content-type") ?? "")?.[1]?.toLowerCase();
  if (type === undefined) return false;
  return !["application/pdf", "text/pdf", "application/unknown", "unknown/unknown", "*/*"].includes(type);
}

/** Tells whether what Chrome gives of a page may be a page of its own. It transfers nothing for the viewer of a PDF. */
function mayBeOwnPage({ resourceType, servedFrom, transferred, known, failure }: ReceivedFacts): boolean {
  if (resourceType !== "document") return false;
  if (failure !== null || servedFrom === undefined) return true;
  return servedFrom === "network" ? transferred === null || transferred <= 0 : !isShownAsItCame(known);
}

/** Judges the body of a response. Without bytes it is empty only if the method, the status or the length shows that. */
export function judgeReceivedBody(given: ReadBody, facts: ReceivedFacts): JudgedBody {
  const { method, status, known, servedFrom } = facts;
  const read = "bytes" in given && given.bytes.length > 0 && mayBeOwnPage(facts) ? { missing: OWN_PAGE } : given;
  if ("bytes" in read && read.bytes.length > 0) {
    const doubt = doubtOf(read.bytes, facts);
    const body = encodeBody(read.bytes, headerValue(known, "content-type"));
    return doubt === undefined ? whole(body) : partial(body, doubt);
  }
  const length = contentLength(known);
  const hasNone = length === 0 && headerValue(known, "transfer-encoding") === null && servedFrom !== "service_worker";
  if (method === "HEAD" || STATUSES_WITHOUT_BODY.has(status) || hasNone) return empty();
  if ("missing" in read) return unknown(read.missing);
  return unknown(
    length === null
      ? "Chrome gave no body, and the response does not tell whether it had one"
      : `Chrome gave no body, but the response declared ${length} bytes`,
  );
}

/** Returns a message of a WebSocket as Playwright gives it, which is always a whole one. */
export function toMessage(fromClient: boolean, at: string, payload: string | Buffer): Message {
  const body: EncodedBody =
    typeof payload === "string"
      ? { body: payload, body_encoding: "text" }
      : { body: payload.toString("base64"), body_encoding: "base64" };
  return { from_client: fromClient, at, ...body };
}

/**
 * Judges the messages of a WebSocket, of which Playwright leaves out the empty ones and the Blobs.
 *
 * @param given Those that Playwright gave
 * @param tapped What the DevTools protocol told of this very WebSocket, or null
 */
export function judgeMessages(given: readonly Message[], tapped: TappedMessages | null): JudgedMessages {
  if (tapped === null || tapped.count !== given.length) {
    return {
      messages: [...given],
      messages_missing:
        "Playwright leaves out empty messages and Blobs, and Chrome did not tell whether there were any",
    } as JudgedMessages;
  }
  const messages: Message[] = [];
  let next = 0;
  for (const { before, fromClient, at, isText, mayBeBlob } of tapped.empty) {
    messages.push(...given.slice(next, before));
    if (mayBeBlob) messages.push({ from_client: fromClient, at, ...unknown(MAY_BE_BLOB) });
    else messages.push(toMessage(fromClient, at, isText ? "" : Buffer.alloc(0)));
    next = before;
  }
  messages.push(...given.slice(next));
  const missing = tapped.empty.some(({ mayBeBlob }) => mayBeBlob) ? { messages_missing: MAY_BE_BLOB } : {};
  return { messages, ...missing } as JudgedMessages;
}
