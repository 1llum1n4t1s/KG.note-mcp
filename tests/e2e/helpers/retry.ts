import { ErrorCode, NoteAPIError, TransportError } from "../../../src/errors.ts";
import { getLogger } from "../../../src/logger.ts";
import { isPlaywrightError } from "./playwright_error.ts";

const logger = getLogger("e2e/retry");

const HTTP_FORBIDDEN = 403;
const RETRYABLE_FAILURES: ReadonlySet<string> = new Set(["ConnectError", "ReadTimeout", "ReadError"]);

export interface RetryOptions {
  /** 3 by default. */
  readonly maxAttempts?: number;
  /** The wait before the second attempt, 1 by default. It doubles each time. */
  readonly backoffSeconds?: number;
  /** Tells whether to try again after an error that `isRetryable` refuses. */
  readonly alsoRetry?: (error: unknown) => boolean;
}

/** Tells whether note.com refused a request because there were too many, and not for lack of a permission (HTTP 403). */
export function isTransientAccessDeniedError(error: unknown): boolean {
  if (!(error instanceof NoteAPIError) || error.details.status_code !== HTTP_FORBIDDEN) return false;
  const { response } = error.details;
  return typeof response === "string" && response.includes("Access denied");
}

/** Tells whether note.com refused a request with HTTP 429. */
export function isRateLimitedError(error: unknown): boolean {
  return error instanceof NoteAPIError && error.code === ErrorCode.RATE_LIMITED;
}

/** Tells whether the same operation may succeed a moment later: time limits, the network and too many requests. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof TransportError) return RETRYABLE_FAILURES.has(error.name);
  if (isPlaywrightError(error)) return error.name === "TimeoutError" || /timeout|timed out/i.test(error.message);
  return isRateLimitedError(error) || isTransientAccessDeniedError(error);
}

/**
 * Runs an operation again after an error that may pass (Issue #166).
 *
 * @throws The last error if every attempt fails, or the first one that is not retryable
 */
export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { maxAttempts = 3, backoffSeconds = 1, alsoRetry = () => false } = options;
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof Error) || !(isRetryable(error) || alsoRetry(error))) throw error;
      const failure = `Attempt ${attempt}/${maxAttempts} failed: ${error.name}: ${error.message}.`;
      if (attempt >= maxAttempts) {
        logger.error(`${failure} No more retries.`);
        throw error;
      }
      const seconds = backoffSeconds * 2 ** (attempt - 1);
      logger.warning(`${failure} Retrying in ${seconds.toFixed(1)}s...`);
      await Bun.sleep(seconds * 1000);
    }
  }
}
