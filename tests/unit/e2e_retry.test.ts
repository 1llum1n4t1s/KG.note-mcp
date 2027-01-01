import "../isolation.ts";
import { describe, expect, type Mock, mock, spyOn, test } from "bun:test";
import { errors } from "playwright-core";
import { ErrorCode, NoteAPIError, TimeoutError, TransportError, type TransportFailure } from "../../src/errors.ts";
import {
  isRateLimitedError,
  isRetryable,
  isTransientAccessDeniedError,
  type RetryOptions,
  withRetry,
} from "../e2e/helpers/retry.ts";
import { type CapturedLogs, captureLogs } from "../helpers/logs.ts";

const ACCESS_DENIED = apiError("Access denied.", 403, "Access denied");
const PERMISSION_DENIED = apiError("Forbidden.", 403, "Permission denied for this resource");
const SERVER_ERROR = apiError("Server error.", 500, "");
const RATE_LIMITED = new NoteAPIError({
  code: ErrorCode.RATE_LIMITED,
  message: "Rate limit exceeded.",
  details: { status_code: 429 },
});

function apiError(message: string, status: number, response: string): NoteAPIError {
  return new NoteAPIError({ code: ErrorCode.API_ERROR, message, details: { status_code: status, response } });
}

/** Creates an operation that fails with each of the errors, then succeeds; the last error repeats if it never does. */
function failing(failures: readonly Error[], succeeds = true): Mock<() => Promise<string>> {
  let call = 0;
  return mock(async () => {
    const failure = failures[call++] ?? (succeeds ? undefined : failures.at(-1));
    if (failure !== undefined) throw failure;
    return "success";
  });
}

/** Runs `withRetry` without waiting, and returns its outcome, the waits in seconds and the logs. */
async function retry(
  operation: () => Promise<string>,
  options?: RetryOptions,
): Promise<{ result: unknown; waits: number[]; logs: CapturedLogs }> {
  const logs = captureLogs();
  const waits: number[] = [];
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void waits.push(Number(ms) / 1000));
  const result: unknown = await withRetry(operation, options).catch((error: unknown) => error);
  return { result, waits, logs };
}

describe("isTransientAccessDeniedError", () => {
  test.each([
    ["403 with 'Access denied' in the response", ACCESS_DENIED, true],
    ["403 with another response", PERMISSION_DENIED, false],
    ["403 with an empty response", apiError("Access denied.", 403, ""), false],
    ["another status", apiError("Server error.", 500, "Access denied"), false],
    ["no status", new NoteAPIError({ code: ErrorCode.INVALID_INPUT, message: "Invalid input." }), false],
    ["another type", new Error("error"), false],
    ["a timeout", new TimeoutError("timeout"), false],
  ])("%s", (_id, error, expected) => {
    expect(isTransientAccessDeniedError(error)).toBe(expected);
  });
});

describe("isRateLimitedError", () => {
  test.each([
    ["RATE_LIMITED", RATE_LIMITED, true],
    ["another code", SERVER_ERROR, false],
    ["another type", new Error("error"), false],
    ["a timeout", new TimeoutError("timeout"), false],
  ])("%s", (_id, error, expected) => {
    expect(isRateLimitedError(error)).toBe(expected);
  });
});

describe("isRetryable", () => {
  test.each([
    new TimeoutError("timeout"),
    new TimeoutError(),
    new DOMException("The operation timed out.", "TimeoutError"),
    new TransportError("ReadTimeout", "timeout"),
    new TransportError("ConnectError", "network error"),
    new TransportError("ReadError", "network error"),
    new errors.TimeoutError("Timeout 30000ms exceeded"),
    new Error("Element timed out"),
    new Error("TIMEOUT 30000ms exceeded"),
    new Error("Timeout exceeded"),
    new Error("Element TIMED OUT waiting for click"),
    ACCESS_DENIED,
    RATE_LIMITED,
  ])("is true for %s", (error) => {
    expect(isRetryable(error)).toBe(true);
  });

  test.each([
    new Error("Element not found"),
    new RangeError("invalid"),
    new TypeError("the timeout is no number"),
    PERMISSION_DENIED,
    SERVER_ERROR,
    ...(["RemoteProtocolError", "UnsupportedProtocol", "TooManyRedirects"] as const satisfies TransportFailure[]).map(
      (failure) => new TransportError(failure, "failed"),
    ),
  ])("is false for %s", (error) => {
    expect(isRetryable(error)).toBe(false);
  });
});

describe("withRetry", () => {
  test("returns the result of the first attempt", async () => {
    const operation = failing([]);
    const { result, waits } = await retry(operation);
    expect({ result, waits }).toEqual({ result: "success", waits: [] });
    expect(operation).toHaveBeenCalledTimes(1);
  });

  test.each([
    new TimeoutError(),
    new TransportError("ReadTimeout", "timeout"),
    new TransportError("ReadError", "connection reset"),
    new errors.TimeoutError("Timeout 30000ms exceeded"),
    ACCESS_DENIED,
    RATE_LIMITED,
  ])("tries again after %s", async (failure) => {
    const operation = failing([failure]);
    expect((await retry(operation)).result).toBe("success");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test.each([new RangeError("invalid"), PERMISSION_DENIED, SERVER_ERROR])("fails at once after %s", async (failure) => {
    const operation = failing([failure], false);
    const { result, waits } = await retry(operation);
    expect({ result, waits }).toEqual({ result: failure, waits: [] });
    expect(operation).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["by default", undefined, 3],
    ["with maxAttempts 3", { maxAttempts: 3 }, 3],
    ["with maxAttempts 5", { maxAttempts: 5 }, 5],
    ["with maxAttempts 1", { maxAttempts: 1 }, 1],
  ])("gives up after the last attempt %s", async (_id, options, calls) => {
    const failure = new TimeoutError("timeout");
    const operation = failing([failure], false);
    expect((await retry(operation, options)).result).toBe(failure);
    expect(operation).toHaveBeenCalledTimes(calls);
  });

  test("waits twice as long each time", async () => {
    const operation = failing([new TimeoutError(), new TimeoutError()]);
    expect((await retry(operation)).waits).toEqual([1, 2]);
  });

  test("starts with the given wait", async () => {
    expect((await retry(failing([new TimeoutError()]), { backoffSeconds: 2 })).waits).toEqual([2]);
  });

  test("retries other errors as told, besides its own", async () => {
    const operation = failing([new RangeError("key"), new TimeoutError("timeout")]);
    const { result } = await retry(operation, { alsoRetry: (error) => error instanceof RangeError });
    expect(result).toBe("success");
    expect(operation).toHaveBeenCalledTimes(3);
  });

  test("logs a retry with the error", async () => {
    const { logs } = await retry(failing([new TimeoutError("connection timed out")]));
    expect(logs.records.map(({ level }) => level)).toEqual(["warning"]);
    expect(logs.text).toContain("Attempt 1/3 failed: TimeoutError: connection timed out. Retrying in 1.0s...");
  });

  test("logs that it gives up", async () => {
    const { logs } = await retry(failing([new TimeoutError("timeout")], false), { maxAttempts: 2 });
    expect(logs.records.map(({ level }) => level)).toEqual(["warning", "error"]);
    expect(logs.text).toContain("Attempt 2/2 failed: TimeoutError: timeout. No more retries.");
  });
});
