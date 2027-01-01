import { errorMessage } from "../../../src/errors.ts";
import { withoutUrlQueries } from "../../../src/utils/urls.ts";
import { isPlaywrightError } from "./playwright_error.ts";

/** What a check of a preview page found. */
export interface ValidationResult {
  readonly success: boolean;
  /** What the page should have, such as `<strong> containing '太字'`. */
  readonly expected: string;
  /** What was found instead, or the text of the element; null if nothing was. */
  readonly actual: string | null;
  readonly message: string;
}

const SHOWN_LENGTH = 50;

/** Returns the result for an element that should exist, by the text of the first one. */
export function elementResult(expected: string, text: string | undefined): ValidationResult {
  if (text === undefined) {
    return { success: false, expected, actual: null, message: `No element found matching: ${expected}` };
  }
  const shown = text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH)}...` : text;
  return { success: true, expected, actual: text, message: `Found: ${shown}` };
}

/** Returns what a check should find: an element with a text. */
export function elementWith(tag: string, text: string): string {
  return `<${tag}> containing '${text}'`;
}

/** Describes an error of Playwright, and throws any other. The URL of the preview holds its token, which is left out. */
export function playwrightFailure(error: unknown): string {
  if (!isPlaywrightError(error)) throw error;
  return `Playwright error: ${withoutUrlQueries(errorMessage(error))}`;
}

/** Fails the test if a check did, with its message. */
export function expectValid(result: { readonly success: boolean; readonly message: string }): void {
  if (!result.success) throw new Error(result.message);
}
