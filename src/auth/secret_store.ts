import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { errorMessage, TimeoutError } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { ProcessLock } from "../utils/process_lock.ts";

const logger = getLogger("auth/secret_store");

/**
 * How long one entry of the keyring may be, in bytes.
 *
 * Windows Credential Manager keeps at most 2560 bytes (`CRED_MAX_CREDENTIAL_BLOB_SIZE`); Bun 1.5.0 stored 2560 and
 * failed with 2561 on Windows 11 (2027-01-01). Keychain and libsecret have no such limit, so nothing is split there.
 */
export const secretLimits = { maxBytes: process.platform === "win32" ? 2500 : Number.POSITIVE_INFINITY };

/**
 * The lock the servers of one user share, and how long they wait for it. A write takes about half a second.
 *
 * The file is in the home directory, where only the user can write. It does not follow `NOTE_MCP_DATA_DIR` or the
 * temporary directory, which may differ between servers that use the same keyring.
 */
export const secretLock = { directory: join(homedir(), ".note-mcp"), limitMs: 10_000, retryMs: 100 };

const LOCK_FILE = "keyring.lock";

const SLOTS = ["a", "b"] as const;
const MAX_PARTS = 8;
const ID_BYTES = 8;
const HEADER_PATTERN = /^split:v1:([ab]):([0-9a-f]{16}):([1-8])$/;

type Slot = (typeof SLOTS)[number];

interface Header {
  readonly slot: Slot;
  readonly id: string;
  readonly parts: number;
}

/** A split value whose parts are not all there, or not all from the same write. */
export class BrokenSecretError extends Error {
  override readonly name = "BrokenSecretError";
}

function parseHeader(value: string | null): Header | null {
  const [, slot, id, parts] = HEADER_PATTERN.exec(value ?? "") ?? [];
  if (slot === undefined || id === undefined || parts === undefined) return null;
  return { slot: slot === "a" ? "a" : "b", id, parts: Number(parts) };
}

/**
 * One ASCII value in the keyring of the OS, split into several entries if it is too long for one.
 *
 * The parts are written beside those in use, and then the entry with the name of the value is replaced by a header
 * that names them: until then the old value is read, and from then on the new one. Each part carries the ID of its
 * write, so that parts of two writes are never put together. The names of all possible parts are known, so that a
 * deletion also finds those a killed process left.
 *
 * Where values are split, writes and deletions of several processes run one at a time, so that the last one counts.
 */
export class Secret {
  constructor(
    readonly service: string,
    readonly name: string,
  ) {}

  async #get(name: string): Promise<string | null> {
    return await Bun.secrets.get({ service: this.service, name });
  }

  async #set(name: string, value: string): Promise<void> {
    await Bun.secrets.set({ service: this.service, name, value });
  }

  /** Returns the names of the parts that may exist. */
  #partNames(slots: readonly Slot[], from = 0): string[] {
    if (secretLimits.maxBytes === Number.POSITIVE_INFINITY) return [];
    const indexes = Array.from({ length: MAX_PARTS - from }, (_, index) => from + index);
    return slots.flatMap((slot) => indexes.map((index) => this.#partName(slot, index)));
  }

  #partName(slot: Slot, index: number): string {
    return `${this.name}.${slot}.${index}`;
  }

  /**
   * Runs work while no other process writes or deletes. Nothing is locked where each value is one entry.
   *
   * A failure of the file of the lock is told with its path: it looks like one of the keyring otherwise.
   */
  async #alone<T>(work: () => Promise<T>): Promise<T> {
    if (secretLimits.maxBytes === Number.POSITIVE_INFINITY) return await work();
    const { directory, limitMs, retryMs } = secretLock;
    const file = join(directory, LOCK_FILE);
    let isLocked = false;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      closeSync(openSync(file, "a", 0o600));
      return await ProcessLock.run(file, { limitMs, retryMs }, () => {
        isLocked = true;
        return work();
      });
    } catch (error) {
      if (isLocked || error instanceof TimeoutError) throw error;
      throw new Error(`The lock file ${file} cannot be used: ${errorMessage(error)}`, { cause: error });
    }
  }

  /**
   * Returns the value, or null if there is none.
   *
   * @throws {BrokenSecretError} If its parts do not belong together
   * @throws {TimeoutError} If parts are missing, and another process keeps the lock too long to tell why
   */
  async read(): Promise<string | null> {
    try {
      return await this.#readOnce();
    } catch (error) {
      if (!(error instanceof BrokenSecretError)) throw error;
      // Another process may have been replacing or deleting the value
      return await this.#alone(() => this.#readOnce());
    }
  }

  async #readOnce(): Promise<string | null> {
    const stored = await this.#get(this.name);
    const header = parseHeader(stored);
    if (header === null) return stored;
    let value = "";
    for (let index = 0; index < header.parts; index++) {
      const part = await this.#get(this.#partName(header.slot, index));
      if (!part?.startsWith(`${header.id}:`)) throw new BrokenSecretError("A part of the stored value is missing");
      value += part.slice(header.id.length + 1);
    }
    return value;
  }

  /**
   * Replaces the value. If this fails, the previous one is kept.
   *
   * @throws {TimeoutError} If another process keeps the lock too long
   */
  async write(value: string): Promise<void> {
    await this.#alone(() => this.#write(value));
  }

  /**
   * Replaces the value with what `change` makes of it, or of null. Where values are split, no other process writes or
   * deletes in between. If this fails, the previous one is kept.
   *
   * @throws {BrokenSecretError} If the parts of the value do not belong together
   * @throws {TimeoutError} If another process keeps the lock too long
   * @throws What `change` throws
   */
  async update(change: (value: string | null) => string): Promise<void> {
    await this.#alone(async () => this.#write(change(await this.#readOnce())));
  }

  async #write(value: string): Promise<void> {
    if (value.length <= secretLimits.maxBytes) {
      await this.#set(this.name, value);
      await this.#tidy(this.#partNames(SLOTS));
      return;
    }
    const [slot, other]: [Slot, Slot] = parseHeader(await this.#get(this.name))?.slot === "a" ? ["b", "a"] : ["a", "b"];
    const id = randomBytes(ID_BYTES).toString("hex");
    const length = secretLimits.maxBytes - id.length - 1;
    const parts = Math.ceil(value.length / length);
    if (parts > MAX_PARTS) throw new Error(`The value is too long to store: ${value.length} bytes`);
    try {
      for (let index = 0; index < parts; index++) {
        const part = value.slice(index * length, (index + 1) * length);
        await this.#set(this.#partName(slot, index), `${id}:${part}`);
      }
      await this.#set(this.name, `split:v1:${slot}:${id}:${parts}`);
    } catch (error) {
      await this.#tidy(this.#partNames([slot]));
      throw error;
    }
    await this.#tidy([...this.#partNames([slot], parts), ...this.#partNames([other])]);
  }

  /** Deletes entries that are no longer read. A failure is logged only: `delete` tries again. */
  async #tidy(names: readonly string[]): Promise<void> {
    for (const name of names) {
      try {
        await Bun.secrets.delete({ service: this.service, name });
      } catch (error) {
        logger.warning(`Could not delete the unused entry ${name} of ${this.service} from the keyring`, error);
      }
    }
  }

  /**
   * Deletes the value with every part a write may have left.
   *
   * The entry with the name of the value is deleted last: if this is cut, the rest is found to be broken instead of
   * staying unnoticed.
   *
   * @returns Whether nothing is left
   * @throws {TimeoutError} If another process keeps the lock too long; nothing is deleted then
   */
  async delete(): Promise<boolean> {
    return await this.#alone(() => this.#delete());
  }

  async #delete(): Promise<boolean> {
    const names = [...this.#partNames(SLOTS), this.name];
    for (const name of names) await Bun.secrets.delete({ service: this.service, name });
    for (const name of names) {
      if ((await this.#get(name)) !== null) return false;
    }
    return true;
  }

  /** Tells whether there is a value, which may be broken. */
  async exists(): Promise<boolean> {
    return (await this.#get(this.name)) !== null;
  }
}
