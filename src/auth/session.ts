import { release } from "node:os";
import { errorMessage, NoteAPIError, ToolError } from "../errors.ts";
import type { Session } from "../models.ts";
import { Lock } from "../utils/lock.ts";
import { corruptedSessionError, FileBasedSessionManager, parseStoredSession } from "./file_session.ts";
import { BrokenSecretError, Secret } from "./secret_store.ts";

const USE_FILE_SESSION_ENV = "USE_FILE_SESSION";

/** The service name in the keyring. Not `note-mcp`, whose entry is the one of the Python version. */
export const DEFAULT_SERVICE_NAME = "note-mcp-bun";

const SESSION_KEY = "session";

const FILE_SESSION_INSTRUCTION =
  "Where no keyring is available (a headless server), set USE_FILE_SESSION=1 to store the session " +
  "in a file that only you can read; the login cookies in it are not encrypted";

interface KeyringInfo {
  readonly os: string;
  readonly backend: string;
  readonly setupInstructions: readonly string[];
}

/** Returns how the keyring of an OS is called and set up. */
export function keyringInfo(platform: NodeJS.Platform = process.platform): KeyringInfo {
  if (platform === "win32") {
    return {
      os: "Windows",
      backend: "Windows Credential Manager",
      setupInstructions: [
        "Windows should use Windows Credential Manager automatically",
        "If issues persist, check Windows Credential Manager",
        "Try running as administrator if access is denied",
      ],
    };
  }
  if (platform === "darwin") {
    return {
      os: "Darwin",
      backend: "Keychain",
      setupInstructions: [
        "macOS should use Keychain automatically",
        "If issues persist, try: security unlock-keychain",
        "Check Keychain Access app for any locked keychains",
      ],
    };
  }
  return {
    os: platform === "linux" ? "Linux" : platform,
    backend: "libsecret",
    setupInstructions: [
      "Install libsecret and a keyring (Ubuntu/Debian): sudo apt install libsecret-1-0 gnome-keyring",
      "Run the server in a desktop session in which the keyring is unlocked",
      FILE_SESSION_INSTRUCTION,
    ],
  };
}

export interface KeyringErrorInit {
  readonly message: string;
  readonly osInfo: string;
  readonly backendInfo: string;
  readonly setupInstructions: readonly string[];
  readonly cause?: unknown;
}

/** A failure of the keyring. Its message also tells how to set the keyring up. */
export class KeyringError extends Error {
  override readonly name = "KeyringError";
  readonly osInfo: string;
  readonly backendInfo: string;
  readonly setupInstructions: readonly string[];

  constructor({ message, osInfo, backendInfo, setupInstructions, cause }: KeyringErrorInit) {
    const instructions = setupInstructions.map((instruction) => `  - ${instruction}`);
    const text = [message, `\nOS: ${osInfo}`, `Backend: ${backendInfo}`, "\nSetup instructions:", ...instructions];
    super(text.join("\n"), cause === undefined ? undefined : { cause });
    this.osInfo = osInfo;
    this.backendInfo = backendInfo;
    this.setupInstructions = setupInstructions;
  }
}

function keyringError(message: string, cause?: unknown): KeyringError {
  const { os, backend, setupInstructions } = keyringInfo();
  return new KeyringError({ message, osInfo: `${os} ${release()}`, backendInfo: backend, setupInstructions, cause });
}

async function useKeyring<T>(operation: string, use: () => Promise<T>): Promise<T> {
  try {
    return await use();
  } catch (error) {
    if (error instanceof BrokenSecretError || error instanceof NoteAPIError || error instanceof ToolError) throw error;
    throw keyringError(
      `Failed to ${operation} session ${operation === "save" ? "to" : "from"} keyring: ${errorMessage(error)}`,
      error,
    );
  }
}

/** One character is then one byte, which the limit of the keyring counts. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Shared by all instances: a login reads the session with another one than the tools. */
const lock = new Lock();

/**
 * Keeps the login session in the keyring of the OS, or with `USE_FILE_SESSION=1` in a file.
 *
 * The operations run one at a time, in the order of the calls. So a login that starts during a logout does not read
 * the session that is being deleted.
 */
export class SessionManager {
  readonly #secret: Secret;
  readonly #file: FileBasedSessionManager | null;

  constructor(readonly serviceName: string = DEFAULT_SERVICE_NAME) {
    this.#secret = new Secret(serviceName, SESSION_KEY);
    this.#file = process.env[USE_FILE_SESSION_ENV] === "1" ? new FileBasedSessionManager() : null;
  }

  /**
   * Saves the session. If this fails, the one saved before is kept.
   *
   * @throws {KeyringError} If the keyring fails
   * @throws The error of the OS if the file cannot be written
   */
  async save(session: Session): Promise<void> {
    await lock.run(async () => {
      if (this.#file !== null) return await this.#file.save(session);
      await useKeyring("save", () => this.#secret.write(asciiJson(session.toStored())));
    });
  }

  /**
   * Replaces the saved session with what `change` makes of it, or of null if there is none.
   *
   * Nothing else of this process happens to the session in between, so that a logout or a login at the same time is not
   * undone, nor of another process in a keyring that splits long values (Windows).
   *
   * @param change May refuse with a `NoteAPIError` or a `ToolError`, which is passed on; nothing is saved then
   * @throws What `load` and `save` throw
   */
  async update(change: (session: Session | null) => Session): Promise<void> {
    await lock.run(async () => {
      if (this.#file !== null) return await this.#file.save(change(await this.#file.load()));
      await this.#useStored("save", () =>
        this.#secret.update((stored) => asciiJson(change(this.#parse(stored)).toStored())),
      );
    });
  }

  /**
   * Returns the saved session, or null if there is none.
   *
   * @throws {KeyringError} If the keyring cannot be read
   * @throws {NoteAPIError} `SESSION_CORRUPTED` if something is stored but it is no session (Issue #282)
   */
  async load(): Promise<Session | null> {
    return await lock.run(async () => {
      if (this.#file !== null) return await this.#file.load();
      return this.#parse(await this.#useStored("load", () => this.#secret.read()));
    });
  }

  get #location(): string {
    return `キーリング: ${this.serviceName}`;
  }

  #parse(stored: string | null): Session | null {
    return stored === null ? null : parseStoredSession(stored, this.#location);
  }

  /** Uses the keyring for work that reads the session. */
  async #useStored<T>(operation: string, use: () => Promise<T>): Promise<T> {
    try {
      return await useKeyring(operation, use);
    } catch (error) {
      if (!(error instanceof BrokenSecretError)) throw error;
      throw corruptedSessionError(this.#location, "分けて保存した一部が欠けています");
    }
  }

  /**
   * Deletes the session without reading it, so that a corrupted one can be deleted too. Does nothing if there is none.
   *
   * @throws {KeyringError} If it cannot be deleted, is still there afterwards, or this cannot be checked: a session
   *   must not stay after a logout unnoticed
   * @throws The error of the OS if the file cannot be deleted
   */
  async clear(): Promise<void> {
    await lock.run(async () => {
      if (this.#file !== null) return await this.#file.clear();
      if (!(await useKeyring("clear", () => this.#secret.delete()))) {
        throw keyringError("Failed to clear session from keyring, the session is still stored");
      }
    });
  }

  /**
   * Tells whether a session is stored, which may be corrupted or expired.
   *
   * @throws {KeyringError} If the keyring cannot be read
   * @throws The error of the OS if it does not let the file be looked at
   */
  async hasSession(): Promise<boolean> {
    return await lock.run(async () => {
      if (this.#file !== null) return await this.#file.hasSession();
      return await useKeyring("read", () => this.#secret.exists());
    });
  }
}
