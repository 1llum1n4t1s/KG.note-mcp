import { closeSync, lstatSync, mkdtempSync, openSync, readdirSync, rmdirSync } from "node:fs";
import { readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { osErrorCode } from "../errors.ts";
import { ProcessLock } from "../utils/process_lock.ts";
import { monotonicMs, sleep } from "../utils/wait.ts";
import { chromeLimits } from "./chrome_limits.ts";
import { ACTIVE_PORT_FILE } from "./devtools.ts";

/** Not `note-mcp-login-` of the Python version, whose servers would not see the lock and delete a login in progress. */
const DIRECTORY_PREFIX = "note-mcp-bun-login-";

/** Locked by the server whose login uses the directory; the OS releases the lock when that server ends. */
export const OWNER_FILE = "owner";

/** The temporary directory of a login, with the lock that tells other servers that it is in use. */
export interface LoginDirectory {
  readonly path: string;
  readonly lock: ProcessLock;
}

/** The profile of Chrome in the directory of a login. */
export function profileOf(directory: string): string {
  return join(directory, "profile");
}

/** Creates the directory of a login, which only its owner can enter, with its locked owner file. */
export function createLoginDirectory(): LoginDirectory {
  for (let attempt = 1; ; attempt++) {
    const path = mkdtempSync(join(tmpdir(), DIRECTORY_PREFIX));
    const ownerFile = join(path, OWNER_FILE);
    closeSync(openSync(ownerFile, "wx", 0o600));
    const lock = ProcessLock.take(ownerFile);
    if (lock !== null) return { path, lock };
    // Another server looking for stale logins took it in between and is deleting the directory
    if (attempt === 2) throw new Error(`The login directory is in use: ${path}`);
  }
}

/** Returns the directories of every login, also of other servers, in the temporary directory. */
export function loginDirectories(): string[] {
  const parent = tmpdir();
  return readdirSync(parent)
    .filter((name) => name.startsWith(DIRECTORY_PREFIX))
    .map((name) => join(parent, name));
}

/**
 * Tells whether nothing is at the path; false if the OS does not let it be looked at.
 *
 * Windows refuses that for a directory which it deletes only once its last open file is closed.
 */
export function isGone(path: string): boolean {
  try {
    lstatSync(path);
  } catch (error) {
    return osErrorCode(error) === "ENOENT";
  }
  return false;
}

/** Tells whether the path leads elsewhere: a symbolic link, or a junction of Windows, which needs no special right. */
export function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/** Deletes a directory with its content. Of a link in it, only the link is deleted. */
export async function removeTree(directory: string): Promise<void> {
  await rm(directory, { recursive: true });
}

/**
 * Deletes the directory of a login once. Of a link in it, only the link is deleted.
 *
 * The profile is deleted before the owner file, by which the next login finds the directory, and the file with the
 * DevTools address last in the profile: a Chrome that still runs keeps its files from being deleted on Windows, and the
 * next login can close it only by this address.
 */
async function deleteDirectory(directory: string): Promise<void> {
  const profile = profileOf(directory);
  if (isLink(profile)) {
    await unlink(profile);
  } else if (!isGone(profile)) {
    for (const name of await readdir(profile)) {
      const path = join(profile, name);
      // False for a link, also for a junction
      if (lstatSync(path).isDirectory()) await removeTree(path);
      else if (name !== ACTIVE_PORT_FILE) await unlink(path);
    }
    await removeTree(profile);
  }
  await removeTree(directory);
}

/**
 * Deletes the directory of a login, whose profile holds the login cookies.
 *
 * Tried again until the limit, because Chrome's child processes keep files open, or delete them themselves, for a
 * moment.
 *
 * @throws The error of the OS if files are still in use then
 */
export async function removeLoginDirectory(directory: string, limitMs: number): Promise<void> {
  const deadline = monotonicMs() + limitMs;
  while (!isGone(directory)) {
    try {
      await deleteDirectory(directory);
    } catch (error) {
      if (!isGone(directory) && monotonicMs() >= deadline) throw error;
      await sleep(chromeLimits.retryMs);
    }
  }
}

/**
 * Takes over the directory of a login whose server was killed.
 *
 * A link is left alone: no login makes one, and what it leads to is not a login's. So is a directory of another user,
 * with whom the temporary directory may be shared.
 *
 * @returns The lock on it, or null if it is in use, is none of a login's, or was without an owner file: the server was
 *   killed just before it created the file, or just after deleting it, and nothing else is left
 */
export function takeStaleDirectory(directory: string): ProcessLock | null {
  const status = lstatSync(directory);
  const user = process.getuid?.();
  if ((user !== undefined && status.uid !== user) || !status.isDirectory()) return null;
  const ownerFile = join(directory, OWNER_FILE);
  if (isGone(ownerFile)) {
    if (Date.now() - status.mtimeMs > chromeLimits.abandonedAfterMs) rmdirSync(directory);
    return null;
  }
  return ProcessLock.take(ownerFile);
}
