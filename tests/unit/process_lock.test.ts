import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { TimeoutError } from "../../src/errors.ts";
import { ProcessLock } from "../../src/utils/process_lock.ts";
import { errorOf } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const WAIT = { limitMs: 10_000, retryMs: 1 };
const MODULE = resolve(import.meta.dir, "../../src/utils/process_lock.ts");

let directory: string;
let file: string;

beforeEach(() => {
  directory = makeTempDir();
  file = join(directory, "lock");
  writeFileSync(file, "");
});

test("is free again when the process that has it is killed", async () => {
  const code = `
    const { ProcessLock } = await import(${JSON.stringify(MODULE)});
    globalThis.lock = ProcessLock.take(${JSON.stringify(file)});
    console.log(globalThis.lock === null ? "busy" : "taken");
    setInterval(() => {}, 1000);
  `;
  const other = Bun.spawn([process.execPath, "--no-env-file", "-e", code], { stdout: "pipe" });
  try {
    const { value } = await other.stdout.getReader().read();
    expect(new TextDecoder().decode(value).trim()).toBe("taken");
    expect(ProcessLock.take(file)).toBeNull();
  } finally {
    other.kill("SIGKILL");
    await other.exited;
  }

  expect(await ProcessLock.run(file, WAIT, async () => "done")).toBe("done");
  expect(readdirSync(directory)).toEqual(["lock"]);
});

describe("work with the lock", () => {
  test("runs one at a time", async () => {
    const events: string[] = [];
    const work = (name: string) => async (): Promise<void> => {
      events.push(name);
      await Bun.sleep(5);
      events.push(name);
    };

    await Promise.all(["a", "b", "c"].map((name) => ProcessLock.run(file, WAIT, work(name))));

    expect(events).toHaveLength(6);
    for (const index of [0, 2, 4]) expect(events[index]).toBe(events[index + 1] ?? "");
  });

  test("is not run if the lock is not free in time", async () => {
    const held = ProcessLock.take(file);
    let runs = 0;

    await errorOf(TimeoutError, () => ProcessLock.run(file, { limitMs: 5, retryMs: 1 }, async () => void runs++));

    expect(runs).toBe(0);
    held?.release();
    await ProcessLock.run(file, WAIT, async () => void runs++);
    expect(runs).toBe(1);
  });

  test("frees the lock when it fails", async () => {
    const failure = new Error("failed");

    expect(await errorOf(Error, () => ProcessLock.run(file, WAIT, () => Promise.reject(failure)))).toBe(failure);

    const lock = ProcessLock.take(file);
    expect(lock).not.toBeNull();
    lock?.release();
  });
});
