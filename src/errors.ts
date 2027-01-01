/** Codes of `NoteAPIError`, shown to the user. */
export const ErrorCode = {
  NOT_AUTHENTICATED: "not_authenticated",
  SESSION_EXPIRED: "session_expired",
  ARTICLE_NOT_FOUND: "article_not_found",
  RATE_LIMITED: "rate_limited",
  API_ERROR: "api_error",
  UPLOAD_FAILED: "upload_failed",
  INVALID_INPUT: "invalid_input",
  SESSION_CORRUPTED: "session_corrupted",
  LOGIN_IN_PROGRESS: "login_in_progress",
  CONVERSION_FAILED: "conversion_failed",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export type ErrorDetails = Readonly<Record<string, unknown>>;

export interface NoteAPIErrorInit {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: ErrorDetails | undefined;
  /** The message for the user, if it says more than `message`. */
  readonly userMessage?: string | undefined;
  readonly cause?: unknown;
}

/**
 * A failure of an operation on note.com.
 *
 * `message` is also logged, so it holds no body of a response except the reason note.com gives for an error.
 * `userMessage` may also quote the body. `details` may hold the whole body and is never logged as it is.
 */
export class NoteAPIError extends Error {
  override readonly name: string = "NoteAPIError";
  readonly code: ErrorCode;
  readonly userMessage: string;
  readonly details: ErrorDetails;

  constructor({ code, message, details = {}, userMessage = message, cause }: NoteAPIErrorInit) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.userMessage = userMessage;
    this.details = details;
  }
}

/** note.com's answer that it did not do what was asked: an HTTP 4xx, an error with a reason, or a result that is false. */
export class RefusedError extends NoteAPIError {}

/** The failure of an MCP tool. The client gets its message as it is, in a result with `isError` true. */
export class ToolError extends Error {
  override readonly name = "ToolError";
}

export type LoginErrorCode =
  | "RECAPTCHA_DETECTED"
  | "TWO_FACTOR_REQUIRED"
  | "INVALID_CREDENTIALS"
  | "FORM_NOT_FOUND"
  | "LOGIN_TIMEOUT"
  | "BROWSER_CLOSED"
  | "BROWSER_START_FAILED";

/** A failure of the login, with what the user can do about it. */
export class LoginError extends Error {
  override readonly name = "LoginError";

  constructor(
    readonly code: LoginErrorCode,
    message: string,
    readonly resolution: string | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Something did not finish within its limit. */
export class TimeoutError extends Error {
  override readonly name = "TimeoutError";
}

const NOT_SENT_FAILURES = ["ConnectError", "ProxyError", "UnsupportedProtocol", "LocalProtocolError"] as const;

export type TransportFailure =
  (typeof NOT_SENT_FAILURES)[number] | "ReadTimeout" | "ReadError" | "RemoteProtocolError" | "TooManyRedirects";

/** A request that got no complete HTTP response. */
export class TransportError extends Error {
  override readonly name: TransportFailure;

  constructor(failure: TransportFailure, message: string) {
    super(message);
    this.name = failure;
  }

  /** Whether the request never left this computer. Otherwise the server may have received it (Issue #340). */
  get notSent(): boolean {
    return NOT_SENT_FAILURES.some((failure) => failure === this.name);
  }
}

const OS_ERROR_NAMES: Readonly<Record<string, string>> = {
  ENOENT: "FileNotFoundError",
  EACCES: "PermissionError",
  EPERM: "PermissionError",
  EEXIST: "FileExistsError",
  EISDIR: "IsADirectoryError",
  ENOTDIR: "NotADirectoryError",
};

/** Returns the code of an error of the OS, such as `ENOENT`, or null for any other error. */
export function osErrorCode(error: unknown): string | null {
  if (!(error instanceof Error) || !("syscall" in error) || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

/** Returns the name of an error's type, such as `ReadTimeout`, or `PermissionError` for an OS error. */
export function errorTypeName(error: unknown): string {
  const code = osErrorCode(error);
  if (code !== null) return OS_ERROR_NAMES[code] ?? "OSError";
  return error instanceof Error ? error.name : typeof error;
}

/** Returns an error's message; for an OS error only its reason, such as `Permission denied`. */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (osErrorCode(error) === null) return error.message;
  const reason = /^E\w+: ([^,]+)/.exec(error.message)?.[1];
  return reason === undefined ? error.message : reason.charAt(0).toUpperCase() + reason.slice(1);
}

const notes = new WeakMap<Error, string[]>();

/** Attaches a note to an error, which the log shows with it. */
export function addNote(error: Error, note: string): void {
  const attached = notes.get(error);
  if (attached === undefined) notes.set(error, [note]);
  else attached.push(note);
}

/** Returns the notes attached to an error, in the order they were added. */
export function notesOf(error: unknown): readonly string[] {
  return (error instanceof Error && notes.get(error)) || [];
}

function withNote(error: unknown, note: string, details: ErrorDetails): NoteAPIError {
  if (error instanceof NoteAPIError) {
    return new NoteAPIError({
      code: error.code,
      message: `${error.message} ${note}`,
      details: { ...error.details, ...details },
      userMessage: `${error.userMessage} ${note}`,
      cause: error,
    });
  }
  const causeType = errorTypeName(error);
  return new NoteAPIError({
    code: ErrorCode.API_ERROR,
    message: `${causeType}: ${errorMessage(error)}。${note}`,
    details: { ...details, cause_type: causeType },
    cause: error,
  });
}

/**
 * Builds the error that reports a failure after an article was created, with its key in `details.article_key`.
 *
 * A `NoteAPIError` keeps its code and details; any other error becomes `API_ERROR` with its type in
 * `details.cause_type`.
 *
 * @param note What the caller must know about the article, appended to the message
 */
export function withArticleKey(error: unknown, articleKey: string, note: string): NoteAPIError {
  return withNote(error, note, { article_key: articleKey });
}

/**
 * Builds the error for a creation that may have created a draft without telling its key, with
 * `details.draft_may_exist` set to true. Otherwise as `withArticleKey`.
 *
 * @param note How the caller finds the draft, appended to the message
 */
export function withDraftMayExist(error: unknown, note: string): NoteAPIError {
  return withNote(error, note, { draft_may_exist: true });
}
