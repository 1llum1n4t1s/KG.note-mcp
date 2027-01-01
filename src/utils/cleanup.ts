import { AsyncLocalStorage } from "node:async_hooks";
import { addNote, errorMessage, errorTypeName, TimeoutError } from "../errors.ts";
import { getLogger } from "../logger.ts";

const logger = getLogger("utils/cleanup");

/**
 * The limit of one close step. Closing Chrome took up to 8 seconds on a computer whose CPU was fully used.
 */
export const closeLimits = { stepTimeoutMs: 30_000 };

/** A description such as "Closing the browser" and the function that does it. */
export type CloseStep = readonly [description: string, close: () => void | Promise<void>];

/** The limit of a running close step, which does not count while work with a limit of its own runs in it. */
class StepLimit {
  readonly #expired = Promise.withResolvers<never>();
  readonly #expire: () => void;
  #timer: Timer | undefined;
  #suspensions = 0;
  #ended = false;

  constructor(description: string) {
    const timeoutMs = closeLimits.stepTimeoutMs;
    this.#expire = (): void => {
      this.#expired.reject(new TimeoutError(`${description} did not finish within ${timeoutMs / 1000} seconds`));
    };
    this.#timer = setTimeout(this.#expire, timeoutMs);
  }

  async run(close: () => void | Promise<void>): Promise<void> {
    try {
      await Promise.race([runningLimit.run(this, async () => close()), this.#expired.promise]);
    } finally {
      clearTimeout(this.#timer);
      this.#ended = true;
    }
  }

  suspend(): void {
    this.#suspensions++;
    clearTimeout(this.#timer);
  }

  resume(): void {
    this.#suspensions--;
    if (this.#suspensions === 0 && !this.#ended) this.#timer = setTimeout(this.#expire, closeLimits.stepTimeoutMs);
  }
}

const runningLimit = new AsyncLocalStorage<StepLimit>();

/** Runs work that has a limit of its own, so that the limit of the close step around it does not cut it. */
export async function withOwnLimit<T>(work: () => Promise<T>): Promise<T> {
  const outer = runningLimit.getStore();
  outer?.suspend();
  try {
    return await work();
  } finally {
    outer?.resume();
  }
}

function noteFailure(error: unknown, description: string, failure: unknown): void {
  logger.error(`${description} failed`, failure);
  if (error instanceof Error) {
    addNote(error, `${description} also failed: ${errorTypeName(failure)}: ${errorMessage(failure)}`);
  }
}

/**
 * Runs every close step in order, even when an earlier one fails.
 *
 * Each step has `closeLimits.stepTimeoutMs`; one that takes longer is left behind and counts as failed. No signal
 * cuts the steps: a cancelled caller must still close what it opened.
 *
 * @param error The error the caller is about to throw again, if any. Every close failure is then attached to it as
 *   a note and logged instead of being thrown.
 * @throws The first failure, when no error is given; later failures are attached to it as notes
 */
export async function closeAll(steps: readonly CloseStep[], error?: unknown): Promise<void> {
  const failures: unknown[] = error === undefined ? [] : [error];
  for (const [description, close] of steps) {
    try {
      await withOwnLimit(() => new StepLimit(description).run(close));
    } catch (failure) {
      if (failures.length > 0) noteFailure(failures[0], description, failure);
      else failures.push(failure);
    }
  }
  if (error === undefined && failures.length > 0) throw failures[0];
}

/**
 * Runs a close after an error was thrown, keeping that error as the one to throw.
 *
 * @param error The error the caller is about to throw again; a close failure is attached to it as a note and logged
 */
export function closeNotingFailure(description: string, close: () => void, error: unknown): void {
  try {
    close();
  } catch (failure) {
    noteFailure(error, description, failure);
  }
}
