import { NoteAPIError, ToolError } from "../../src/errors.ts";

type ErrorClass<E extends Error> = abstract new (...args: never[]) => E;

/**
 * Returns the error of a class that an operation throws.
 *
 * The test fails if the operation succeeds; any other error is passed on.
 */
export async function errorOf<E extends Error>(type: ErrorClass<E>, operation: () => unknown): Promise<E> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof type) return error;
    throw error;
  }
  throw new Error(`Expected ${type.name}, but nothing was thrown`);
}

/** Returns the `NoteAPIError` that an operation throws. */
export function noteApiError(operation: () => unknown): Promise<NoteAPIError> {
  return errorOf(NoteAPIError, operation);
}

/** Returns the message of the `ToolError` that a tool throws, which a client gets as it is. */
export async function toolError(operation: () => unknown): Promise<string> {
  return (await errorOf(ToolError, operation)).message;
}
