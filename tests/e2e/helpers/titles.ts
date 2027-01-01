/** Starts the title of every draft e2e creates, which tells them apart on the development account (Issue #317). */
export const E2E_TEST_PREFIX = "[E2E-TEST-";

/**
 * Builds the title of a draft created by e2e: `[E2E-TEST-{unix seconds}] {label}`.
 *
 * @param label What the draft is for, such as "Cleanup Test"
 */
export function e2eTitle(label: string): string {
  if (label === "") throw new Error("label must not be empty: name what the e2e draft is for");
  return `${E2E_TEST_PREFIX}${Math.floor(Date.now() / 1000)}] ${label}`;
}
