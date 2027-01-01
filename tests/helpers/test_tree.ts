import { readdirSync } from "node:fs";
import { join, posix } from "node:path";

/** What a test writes in tests/ for the time it runs. */
type TemporaryKind = "setup-check" | "isolation-check" | "isolation-import-check";

const TEMPORARY_NAME = /^(?:setup-check|isolation-check|isolation-import-check)-\d+$/;

/** Returns the name of a folder that a test of this process writes in tests/ and then removes. */
export function temporaryFolderName(kind: TemporaryKind): string {
  return `${kind}-${process.pid}`;
}

/**
 * Returns the paths of the files in a folder, with "/" between their parts.
 *
 * It does not enter the folders of `temporaryFolderName`, which tests that run at the same time remove, nor those named
 * in `skipped` by their path in the folder.
 */
export function filesIn(folder: string, skipped: readonly string[] = []): readonly string[] {
  const walk = (directory: string): string[] =>
    readdirSync(join(folder, directory), { withFileTypes: true }).flatMap((entry) => {
      const path = posix.join(directory, entry.name);
      if (!entry.isDirectory()) return [path];
      return TEMPORARY_NAME.test(entry.name) || skipped.includes(path) ? [] : walk(path);
    });
  return walk("");
}
