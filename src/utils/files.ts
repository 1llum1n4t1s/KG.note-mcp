import { statSync } from "node:fs";
import { osErrorCode } from "../errors.ts";

const NO_SUCH_FILE_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"]);

/**
 * Tells whether nothing is at the path, or the path names no file. A symbolic link is followed.
 *
 * Unlike `!existsSync(path)`, this is false for a file the OS refuses to let be looked at, so that reading it reports
 * why.
 */
export function isMissing(path: string): boolean {
  if (path.includes("\0")) return true;
  try {
    statSync(path);
  } catch (error) {
    const code = osErrorCode(error);
    return code !== null && NO_SUCH_FILE_CODES.has(code);
  }
  return false;
}
