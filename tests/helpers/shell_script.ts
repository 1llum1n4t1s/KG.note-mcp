import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Returns the bash of Git for Windows, which its installer leaves out of the PATH, or null without one. */
function bashOfGit(): string | null {
  const git = Bun.which("git");
  if (git === null) return null;
  const libraries = Bun.spawnSync([git, "--exec-path"]).stdout.toString().trim();
  const bash = resolve(libraries, "../../../bin/bash.exe");
  return existsSync(bash) ? bash : null;
}

/** Returns the start of the command that runs a script of scripts/, with bash on Windows, which cannot start one. */
export function scriptCommand(script: string): string[] {
  if (process.platform !== "win32") return [script];
  const bash = Bun.which("bash") ?? bashOfGit();
  if (bash === null) throw new Error("bash is not in PATH, and Git for Windows is not installed");
  return [bash, script.replaceAll("\\", "/")];
}
