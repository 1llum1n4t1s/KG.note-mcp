import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string | undefined;

/** Creates an empty folder, which the preload removes with everything in it after the last test. */
export function makeTempDir(): string {
  root ??= mkdtempSync(join(realpathSync.native(tmpdir()), "note-mcp-test-"));
  return mkdtempSync(join(root, "case-"));
}

/** Removes every folder of `makeTempDir`. */
export function removeTempDirs(): void {
  if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  root = undefined;
}
