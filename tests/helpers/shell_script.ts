/** Returns the start of the command that runs a script of scripts/, with bash on Windows, which cannot start one. */
export function scriptCommand(script: string): string[] {
  if (process.platform !== "win32") return [script];
  const bash = Bun.which("bash");
  if (bash === null) throw new Error("bash is not in PATH");
  return [bash, script.replaceAll("\\", "/")];
}
