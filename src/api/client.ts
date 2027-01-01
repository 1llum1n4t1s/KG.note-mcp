import { ErrorCode, NoteAPIError, RefusedError, TransportError } from "../errors.ts";
import { type HttpRequest, type HttpResponse, sendRequest } from "../http.ts";
import { type Session, XSRF_COOKIE } from "../models.ts";
import { firstCodePoints } from "../utils/code_points.ts";
import { multipartBody, type UploadFile } from "./multipart.ts";
import { extractHttpErrorMessage } from "./responses.ts";

export const NOTE_API_BASE = "https://note.com/api";

/** Origin of the editor, for the requests that change something. */
export const NOTE_EDITOR_ORIGIN = "https://editor.note.com";
export const NOTE_EDITOR_REFERER = `${NOTE_EDITOR_ORIGIN}/`;

export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

const ERROR_BODY_LIMIT = 500;

/** The body of a POST: JSON, a form, or a form with files. */
export type PostBody =
  | { readonly json: unknown }
  | { readonly data: Readonly<Record<string, string>>; readonly files?: Readonly<Record<string, UploadFile>> };

/** Returns the value of a Cookie header. */
export function cookieHeader(cookies: Readonly<Record<string, string>>): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function isServerError(error: unknown): boolean {
  if (!(error instanceof NoteAPIError)) return false;
  const status = error.details.status_code;
  return typeof status === "number" && status >= 500 && status < 600;
}

/**
 * Tells whether a request that changes something may have taken effect although it failed.
 *
 * It has not if it was not sent, or if note.com refused it (`RefusedError`). An answer that tells neither leaves the
 * same doubt as a lost one: an HTTP 502 or 504 of a gateway, a redirect, or a 2xx that cannot be read. Everything that
 * sends such a request decides by this function what its error says.
 *
 * @param error What `NoteAPIClient`, `parseResponse` or `requireResultTrue` threw
 * @param doubtsEvery5xx True to doubt an HTTP 5xx even if it has a reason, where a wrong "not done" costs more than a
 *   needless check
 */
export function mayHaveTakenEffect(error: unknown, { doubtsEvery5xx = false } = {}): boolean {
  if (error instanceof TransportError) return !error.notSent;
  return !(error instanceof RefusedError) || (doubtsEvery5xx && isServerError(error));
}

function noteErrorOf(response: HttpResponse): string | null {
  let body: unknown;
  try {
    body = response.json();
  } catch {
    return null;
  }
  return extractHttpErrorMessage(body);
}

/** Builds the error of a response that is not 2xx. The body of a 4xx is quoted in `userMessage` only. */
function errorOfResponse({ status, text }: HttpResponse, noteError: string | null): NoteAPIError {
  const withReason = (message: string): string => (noteError ? `${message} (note.com: ${noteError})` : message);
  const details = { status_code: status, ...(noteError ? { note_error: noteError } : {}) };
  const withBody = { ...details, response: text };
  const ErrorClass = noteError !== null || (status >= 400 && status < 500) ? RefusedError : NoteAPIError;
  if (status === 401) {
    const message = withReason("Authentication required. Please log in first.");
    return new ErrorClass({ code: ErrorCode.NOT_AUTHENTICATED, message, details });
  }
  if (status === 403) {
    return new ErrorClass({ code: ErrorCode.API_ERROR, message: withReason("Access denied."), details: withBody });
  }
  if (status === 404) {
    const message = withReason("Resource not found.");
    return new ErrorClass({ code: ErrorCode.ARTICLE_NOT_FOUND, message, details: withBody });
  }
  if (status === 429) {
    const message = withReason("Rate limit exceeded. Please wait before making more requests.");
    return new ErrorClass({ code: ErrorCode.RATE_LIMITED, message, details });
  }
  if (status >= 500) {
    const message = withReason("Server error. Please try again later.");
    return new ErrorClass({ code: ErrorCode.API_ERROR, message, details: withBody });
  }
  const summary = `API request failed with status ${status}.`;
  return new ErrorClass({
    code: ErrorCode.API_ERROR,
    message: withReason(summary),
    details: withBody,
    userMessage: withReason(`${summary} Response: ${firstCodePoints(text, ERROR_BODY_LIMIT)}`),
  });
}

/**
 * Client of note.com's API, which returns the decoded JSON of a 2xx response and throws for any other.
 *
 * The number of requests is not limited here: note.com's HTTP 429 is thrown as RATE_LIMITED. Every method throws
 * `NoteAPIError` for an HTTP error or a body that is not JSON, and `TransportError` if there is no response.
 */
export class NoteAPIClient {
  /** @param session The session whose cookies are sent, or null for a public endpoint */
  constructor(readonly session: Session | null = null) {}

  get(path: string, params: Readonly<Record<string, string>> = {}): Promise<unknown> {
    const query = new URLSearchParams(params).toString();
    return this.#request("GET", path, { headers: this.#headers() }, query);
  }

  post(path: string, body?: PostBody): Promise<unknown> {
    if (body === undefined) return this.#request("POST", path, { headers: this.#changingHeaders() });
    if ("json" in body) return this.#requestWithJson("POST", path, body.json);
    const { data, files } = body;
    const headers = this.#changingHeaders();
    if (files === undefined) return this.#request("POST", path, { headers, body: new URLSearchParams(data) });
    const { contentType, content } = multipartBody(data, files);
    return this.#request("POST", path, { headers: { ...headers, "Content-Type": contentType }, body: content });
  }

  put(path: string, json: unknown): Promise<unknown> {
    return this.#requestWithJson("PUT", path, json);
  }

  delete(path: string): Promise<unknown> {
    return this.#request("DELETE", path, { headers: this.#changingHeaders() });
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "*/*", "User-Agent": USER_AGENT };
    if (this.session !== null) headers.Cookie = cookieHeader(this.session.cookies);
    return headers;
  }

  /** The XSRF token is left out without an error if there is none: note.com accepts the requests without it. */
  #changingHeaders(): Record<string, string> {
    const headers = this.#headers();
    if (this.session === null) return headers;
    const token = this.session.cookies[XSRF_COOKIE];
    return {
      ...headers,
      ...(token ? { "X-XSRF-TOKEN": token } : {}),
      Origin: NOTE_EDITOR_ORIGIN,
      Referer: NOTE_EDITOR_REFERER,
      "X-Requested-With": "XMLHttpRequest",
      "Sec-Fetch-Site": "same-site",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Dest": "empty",
    };
  }

  #requestWithJson(method: string, path: string, json: unknown): Promise<unknown> {
    const headers = { ...this.#changingHeaders(), "Content-Type": "application/json" };
    return this.#request(method, path, { headers, body: JSON.stringify(json) });
  }

  async #request(method: string, path: string, request: HttpRequest, query = ""): Promise<unknown> {
    const url = `${NOTE_API_BASE}${path}${query && `?${query}`}`;
    const response = await sendRequest(url, { ...request, method });
    if (!response.ok) throw errorOfResponse(response, noteErrorOf(response));
    try {
      return response.json();
    } catch (cause) {
      throw new NoteAPIError({
        code: ErrorCode.API_ERROR,
        message: `note.com の応答が JSON ではありません（${method} ${path}、HTTP ${response.status}）`,
        details: { status_code: response.status, response: firstCodePoints(response.text, ERROR_BODY_LIMIT) },
        cause,
      });
    }
  }
}
