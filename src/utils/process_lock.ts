import { Database, SQLiteError } from "bun:sqlite";
import { TimeoutError } from "../errors.ts";
import { monotonicMs, sleep } from "./wait.ts";

export interface LockWait {
  /** How long to wait for the lock. */
  readonly limitMs: number;
  /** How long to sleep between two tries. On Windows, one that fails blocks this process for about 30 ms. */
  readonly retryMs: number;
}

/**
 * The lock of one process on a file: an exclusive transaction of SQLite, since Bun has no file lock.
 *
 * SQLite takes it with the locks of the OS, which end with the process however it ends.
 */
export class ProcessLock {
  readonly #database: Database;

  private constructor(database: Database) {
    this.#database = database;
  }

  /**
   * Locks an existing file without waiting.
   *
   * The journal is kept in memory: as a file, it would be left beside the locked one when the process is killed.
   *
   * @returns Null if another process has it
   */
  static take(file: string): ProcessLock | null {
    const database = new Database(file, { readwrite: true });
    try {
      database.run("PRAGMA journal_mode = MEMORY");
      database.run("BEGIN EXCLUSIVE");
    } catch (error) {
      database.close();
      if (error instanceof SQLiteError && error.code?.startsWith("SQLITE_BUSY") === true) return null;
      throw error;
    }
    return new ProcessLock(database);
  }

  /**
   * Runs work with an existing file locked.
   *
   * @throws {TimeoutError} If another process still has it at the limit; the work is not run then
   */
  static async run<T>(file: string, { limitMs, retryMs }: LockWait, work: () => Promise<T>): Promise<T> {
    const deadline = monotonicMs() + limitMs;
    let lock = ProcessLock.take(file);
    while (lock === null) {
      if (monotonicMs() >= deadline)
        throw new TimeoutError(`Another process has kept ${file} locked for ${limitMs} ms`);
      await sleep(retryMs);
      lock = ProcessLock.take(file);
    }
    try {
      return await work();
    } finally {
      lock.release();
    }
  }

  release(): void {
    this.#database.close();
  }
}
