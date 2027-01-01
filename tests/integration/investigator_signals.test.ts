import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { afterTest } from "../helpers/after_test.ts";

const CHILD = join(import.meta.dir, "investigator_capture_child.ts");

/** Starts a capture in a process of its own, whose output is read up to a word with the returned function. */
function startCapture(mode: "ends" | "hangs"): {
  readonly child: Bun.Subprocess<"ignore", "pipe", "inherit">;
  readUntil(word: string): Promise<string>;
} {
  const child = Bun.spawn([process.execPath, CHILD, mode], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  afterTest(async () => {
    child.kill("SIGKILL");
    await child.exited;
  });
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let output = "";
  const readUntil = async (word: string): Promise<string> => {
    while (!output.includes(word)) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`The capture ended before "${word}": ${output}`);
      output += value;
    }
    return output;
  };
  return { child, readUntil };
}

// Windows sends no signals to a process; the handlers are covered there by the unit tests of the CLI
describe.skipIf(process.platform === "win32")("a capture that gets a signal", () => {
  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("closes the browser on %s and exits with %i", async (signal, code) => {
    const { child, readUntil } = startCapture("ends");
    await readUntil("ready");

    child.kill(signal);

    const output = await readUntil("Capture interrupted");
    expect(output).toContain("closed");
    expect(output).not.toContain("Capture saved");
    expect(await child.exited).toBe(code);
  });

  test("ends on a second signal although the close hangs", async () => {
    const { child, readUntil } = startCapture("hangs");
    await readUntil("ready");
    child.kill("SIGTERM");
    await readUntil("closing");

    child.kill("SIGTERM");

    await child.exited;
    expect(child.signalCode).toBe("SIGTERM");
  });
});
