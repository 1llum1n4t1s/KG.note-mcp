import { TimeoutError } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { closeLimits, withOwnLimit } from "../utils/cleanup.ts";
import { withTimeLimit } from "../utils/wait.ts";

const logger = getLogger("tools/running_writes");

interface RunningWrite {
  readonly tool: string;
  readonly ended: Promise<void>;
}

/** Of every server of this process: with HTTP, each request has one of its own. */
const running = new Set<RunningWrite>();

/** Runs a tool that changes something, which `finishWrites` then waits for. */
export async function runWrite<T>(tool: string, work: () => Promise<T>): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const write = { tool, ended: promise };
  running.add(write);
  try {
    return await work();
  } finally {
    running.delete(write);
    resolve();
  }
}

function runningTools(): string {
  return [...running].map(({ tool }) => tool).join(", ");
}

/**
 * Logs which tools that change something are running when the server stops. Called before anything is closed: their
 * results no longer reach the client, and the process may be ended before they are over.
 */
export function warnOfRunningWrites(): void {
  if (running.size === 0) return;
  logger.warning(
    `The server stops while ${runningTools()} is running. The client does not get the result: ` +
      "check it on note.com before trying again",
  );
}

async function allEnded(): Promise<void> {
  while (running.size > 0) await Promise.all([...running].map(({ ended }) => ended));
}

/**
 * Waits until the running tools that change something have ended, so that the end of the process does not cut a save.
 *
 * @throws {TimeoutError} With the names of the tools that still run at the limit of a close step: nobody knows then
 *   what they have changed
 */
export async function finishWrites(): Promise<void> {
  const { stepTimeoutMs } = closeLimits;
  try {
    await withOwnLimit(() => withTimeLimit(stepTimeoutMs, "The limit is reached", allEnded));
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;
    throw new TimeoutError(
      `${runningTools()} did not finish within ${stepTimeoutMs / 1000} seconds. Whether the change was made is unknown: ` +
        "check it on note.com before trying again",
      { cause: error },
    );
  }
}
