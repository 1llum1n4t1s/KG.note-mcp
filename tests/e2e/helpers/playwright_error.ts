/**
 * Tells whether an error is, or may be, one of Playwright or of a time limit.
 *
 * Except for `TimeoutError`, Playwright throws plain errors. Those of `src` and of JavaScript have a name of their own.
 */
export function isPlaywrightError(error: unknown): error is Error {
  return error instanceof Error && (error.name === "Error" || error.name === "TimeoutError");
}
