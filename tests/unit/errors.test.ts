import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import {
  addNote,
  ErrorCode,
  errorMessage,
  errorTypeName,
  NoteAPIError,
  notesOf,
  TransportError,
  withArticleKey,
  withDraftMayExist,
} from "../../src/errors.ts";

describe("ErrorCode", () => {
  test("has the codes shown to the user", () => {
    expect(ErrorCode).toEqual({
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
    });
  });

  test("the code of a broken session can be given to a NoteAPIError", () => {
    expect(new NoteAPIError({ code: ErrorCode.SESSION_CORRUPTED, message: "broken" }).code).toBe("session_corrupted");
  });
});

describe("an error after an article was created (Issue #322, #316)", () => {
  const note = "下書きは残っています。";

  test("a NoteAPIError keeps its code and details", () => {
    const error = new NoteAPIError({
      code: ErrorCode.RATE_LIMITED,
      message: "Too many requests",
      details: { status: 429 },
      userMessage: "Too many requests: body",
    });

    const result = withArticleKey(error, "n1234567890ab", note);

    expect(result.code).toBe(ErrorCode.RATE_LIMITED);
    expect(result.message).toBe(`Too many requests ${note}`);
    expect(result.userMessage).toBe(`Too many requests: body ${note}`);
    expect(result.details).toEqual({ status: 429, article_key: "n1234567890ab" });
    expect(result.cause).toBe(error);
  });

  test("any other error becomes API_ERROR with its type", () => {
    const result = withArticleKey(new TransportError("ReadTimeout", "timed out"), "n1234567890ab", note);

    expect(result.code).toBe(ErrorCode.API_ERROR);
    expect(result.message).toBe(`ReadTimeout: timed out。${note}`);
    expect(result.details).toEqual({ article_key: "n1234567890ab", cause_type: "ReadTimeout" });
  });

  test("a creation whose result is unknown says that a draft may exist", () => {
    const result = withDraftMayExist(new TransportError("ReadError", "reset"), note);

    expect(result.message).toBe(`ReadError: reset。${note}`);
    expect(result.details).toEqual({ draft_may_exist: true, cause_type: "ReadError" });
  });
});

test.each([
  ["ConnectError", true],
  ["ProxyError", true],
  ["UnsupportedProtocol", true],
  ["LocalProtocolError", true],
  ["ReadTimeout", false],
  ["ReadError", false],
  ["RemoteProtocolError", false],
  ["TooManyRedirects", false],
] as const)("%s: whether the request was not sent is %p", (failure, notSent) => {
  expect(new TransportError(failure, "x").notSent).toBe(notSent);
});

describe("the name and message of an error", () => {
  const osError = (code: string, message: string): Error =>
    Object.assign(new Error(`${code}: ${message}`), { code, syscall: "open" });

  test.each([
    [osError("ENOENT", "no such file or directory, open 'x'"), "FileNotFoundError", "No such file or directory"],
    [osError("EACCES", "permission denied, open 'x'"), "PermissionError", "Permission denied"],
    [osError("EPERM", "operation not permitted, open 'x'"), "PermissionError", "Operation not permitted"],
    [
      osError("EISDIR", "illegal operation on a directory, read"),
      "IsADirectoryError",
      "Illegal operation on a directory",
    ],
    [osError("EMFILE", "too many open files, open 'x'"), "OSError", "Too many open files"],
    [new TypeError("bad"), "TypeError", "bad"],
    ["text", "string", "text"],
  ])("%p", (error, name, message) => {
    expect(errorTypeName(error)).toBe(name);
    expect(errorMessage(error)).toBe(message);
  });
});

test("notes stay with their error in the order they were added", () => {
  const error = new Error("x");
  addNote(error, "first");
  addNote(error, "second");

  expect(notesOf(error)).toEqual(["first", "second"]);
  expect(notesOf(new Error("x"))).toEqual([]);
});
