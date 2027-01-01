import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string | undefined;

/** Creates an empty folder, which the preload removes with everything in it after the last test. */
export function makeTempDir(): string {
  // Without the short names of Windows, such as RUNNER~1, which git and the code under test write out
  root ??= mkdtempSync(join(realpathSync.native(tmpdir()), "note-mcp-test-"));
  return mkdtempSync(join(root, "case-"));
}

/** Removes every folder of `makeTempDir`. */
export function removeTempDirs(): void {
  if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  root = undefined;
}
