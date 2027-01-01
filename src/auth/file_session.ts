import { mkdir, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ZodError } from "zod";
import { ErrorCode, errorMessage, NoteAPIError, osErrorCode } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { Session } from "../models.ts";
import { replaceWithPrivateFile } from "../utils/private_file.ts";

const logger = getLogger("auth/file_session");

const SESSION_FILENAME = "session.json";
const DATA_DIR_MODE = 0o700;
const DATA_DIR_ENV = "NOTE_MCP_DATA_DIR";

/**
 * Builds the error for a stored session that exists but cannot be used.
 *
 * @param location Where the session is stored: the path of the file or the service name in the keyring
 * @param reason Why it cannot be used, without any part of the stored content
 */
export function corruptedSessionError(location: string, reason: string): NoteAPIError {
  return new NoteAPIError({
    code: ErrorCode.SESSION_CORRUPTED,
    message:
      `保存済みのセッションが壊れています（${location}）: ${reason}。` +
      "note_logoutで削除してから、note_loginでログインし直してください。",
    details: { location },
  });
}

function reasonOf(error: ZodError): string {
  // Only the session's own field: what follows it in the path may be a key taken from the stored content
  const fields = new Set(error.issues.flatMap(({ path }) => (path[0] === undefined ? [] : [String(path[0])])));
  if (fields.size === 0) return "セッションの形ではありません";
  return `項目の値が正しくないか、ありません: ${[...fields].sort().join(", ")}`;
}

/**
 * Reads the session a backend stored as JSON.
 *
 * @throws {NoteAPIError} `SESSION_CORRUPTED` if it is not one. The error has no cause, because those of the parsers may
 *   quote the stored content, which may be login cookies, and the log shows them.
 */
export function parseStoredSession(stored: string, location: string): Session {
  let content: unknown;
  try {
    content = JSON.parse(stored);
  } catch {
    throw corruptedSessionError(location, "JSON として読めません");
  }
  let reason: string;
  try {
    return Session.fromStored(content);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    reason = reasonOf(error);
  }
  throw corruptedSessionError(location, reason);
}

/**
 * Returns `NOTE_MCP_DATA_DIR` if it is set and not empty, otherwise `~/.note-mcp`.
 *
 * Whether `/app/data`, the volume of the removed Docker setup, exists does not matter (Issue #354).
 */
export function defaultDataDir(): string {
  return process.env[DATA_DIR_ENV] || join(homedir(), ".note-mcp");
}

/**
 * Keeps the session in a JSON file instead of the keyring, selected with `USE_FILE_SESSION=1`.
 *
 * The e2e tests and the investigator use it with the development account, so that they never touch the keyring, which
 * may hold the session of the production account.
 */
export class FileBasedSessionManager {
  readonly sessionFile: string;

  constructor(readonly dataDir: string = defaultDataDir()) {
    this.sessionFile = join(dataDir, SESSION_FILENAME);
  }

  /**
   * Saves the session to the file, readable and writable only by its owner. If this fails, the previous file is left.
   *
   * The mode of an existing directory is left alone: it may hold other files.
   */
  async save(session: Session): Promise<void> {
    await mkdir(this.dataDir, { mode: DATA_DIR_MODE, recursive: true });
    const text = JSON.stringify(session.toStored(), null, 2);
    await replaceWithPrivateFile(this.sessionFile, (file) => file.writeFile(text, "utf8"));
    logger.debug(`Session saved to ${this.sessionFile}`);
  }

  /**
   * Returns the saved session, or null if there is no file.
   *
   * @throws {NoteAPIError} `SESSION_CORRUPTED` if the file cannot be read or holds no session: calling it "not logged
   *   in" would hide the broken file (Issue #282)
   */
  async load(): Promise<Session | null> {
    let stored: Buffer;
    try {
      stored = await readFile(this.sessionFile);
    } catch (error) {
      if (osErrorCode(error) === "ENOENT") return null;
      throw corruptedSessionError(this.sessionFile, errorMessage(error));
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored);
    } catch {
      throw corruptedSessionError(this.sessionFile, "UTF-8 として読めません");
    }
    return parseStoredSession(text, this.sessionFile);
  }

  /**
   * Deletes the file without reading it, so that a corrupted one can be deleted too. Does nothing if there is none.
   *
   * @throws The error of the OS if it cannot be deleted: a session must not stay after a logout unnoticed
   */
  async clear(): Promise<void> {
    try {
      await unlink(this.sessionFile);
    } catch (error) {
      if (osErrorCode(error) !== "ENOENT") throw error;
      return;
    }
    logger.debug(`Session file deleted: ${this.sessionFile}`);
  }

  /**
   * Tells whether the file exists.
   *
   * @throws The error of the OS if it does not let the file be looked at, which does not tell that no one is logged in
   */
  async hasSession(): Promise<boolean> {
    try {
      await stat(this.sessionFile);
    } catch (error) {
      if (osErrorCode(error) === "ENOENT") return false;
      throw error;
    }
    return true;
  }
}
