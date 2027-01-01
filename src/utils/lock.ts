import { untilAborted } from "./wait.ts";

/** Lets one piece of work run at a time within this process, in the order of the calls. Not reentrant. */
export class Lock {
  #last: Promise<void> = Promise.resolve();

  /**
   * Runs work once the work before it has ended.
   *
   * @param signal Gives up waiting for the lock; work that has started is not cut
   */
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const before = this.#last;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#last = before.then(() => promise);
    try {
      await untilAborted(before, signal);
      return await work();
    } finally {
      resolve();
    }
  }
}
