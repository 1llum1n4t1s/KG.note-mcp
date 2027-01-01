import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { type FileHandle, open, rename } from "node:fs/promises";
import { closeNotingFailure } from "./cleanup.ts";

const PRIVATE_FILE_MODE = 0o600;

/**
 * Replaces a file with one that only its owner may read and write, whatever the umask.
 *
 * The content goes to a temporary file beside it, never into the existing file: whoever opened that while others
 * could read it would see the new content. When writing or replacing fails, the previous file is left as it was. A
 * symbolic link is replaced by a regular file; its target is not changed.
 *
 * @param path The file to create or replace; its directory must exist
 * @param write Writes the content to the open file
 */
export async function replaceWithPrivateFile(path: string, write: (file: FileHandle) => Promise<void>): Promise<void> {
  const temporary = `${path}.${randomUUID()}`;
  const file = await open(temporary, "wx", PRIVATE_FILE_MODE);
  try {
    try {
      await file.chmod(PRIVATE_FILE_MODE);
      await write(file);
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    closeNotingFailure(`Removing the temporary file ${temporary}`, () => unlinkSync(temporary), error);
    throw error;
  }
}
