import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrokenSecretError, Secret, secretLimits, secretLock } from "../../src/auth/secret_store.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { ErrorCode, TimeoutError } from "../../src/errors.ts";
import { ProcessLock } from "../../src/utils/process_lock.ts";
import { afterTest } from "../helpers/after_test.ts";
import { type FakeKeyring, fakeKeyring } from "../helpers/fake_keyring.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const MAX_BYTES = 100;
const SHORT = "short";
const FIRST = "1".repeat(250);
const SECOND = "2".repeat(330);
const THIRD = "3".repeat(150);

let keyring: FakeKeyring;
let secret: Secret;

function limitEntries(maxBytes: number): void {
  const previous = secretLimits.maxBytes;
  afterTest(() => {
    secretLimits.maxBytes = previous;
  });
  secretLimits.maxBytes = maxBytes;
}

beforeEach(() => {
  limitEntries(MAX_BYTES);
  keyring = fakeKeyring();
  secret = new Secret("service", "name");
});

/** Makes the keyring fail at each step of an operation in turn, until the operation succeeds. */
async function failAtEachStep(work: () => Promise<unknown>, check: (step: number) => Promise<void>): Promise<number> {
  for (let step = 0; ; step++) {
    let calls = 0;
    keyring.before = () => {
      if (calls++ === step) throw new Error("killed");
    };
    let failed = false;
    await work().catch(() => {
      failed = true;
    });
    const reached = calls > step;
    keyring.before = () => {};
    if (!reached) return step;
    await check(failed ? step : -1);
  }
}

/** Ends an operation at each step in turn, as a server that is killed, and runs the check on what it has left. */
async function killAtEachStep(work: () => Promise<unknown>, check: () => Promise<void>): Promise<number> {
  const before = new Map(keyring.entries);
  const locks: ProcessLock[] = [];
  const take = ProcessLock.take;
  spyOn(ProcessLock, "take").mockImplementation((file) => {
    const lock = take(file);
    if (lock !== null) locks.push(lock);
    return lock;
  });
  for (let step = 0; ; step++) {
    keyring.entries.clear();
    for (const [name, value] of before) keyring.entries.set(name, value);
    let calls = 0;
    const killed = Promise.withResolvers<"killed">();
    keyring.before = async () => {
      if (calls++ < step) return;
      killed.resolve("killed");
      await new Promise(() => {});
    };
    const end = await Promise.race([killed.promise, work()]);
    keyring.before = () => {};
    if (end !== "killed") return step;
    // As the OS does
    locks.at(-1)?.release();
    await check();
  }
}

test("a value that fits is one entry", async () => {
  await secret.write(SHORT);

  expect(Object.fromEntries(keyring.entries)).toEqual({ "service/name": SHORT });
  expect(await secret.read()).toBe(SHORT);
});

test("a long value is split into entries that fit", async () => {
  await secret.write(FIRST);

  expect(keyring.entries.size).toBe(5);
  for (const value of keyring.entries.values()) expect(value.length).toBeLessThanOrEqual(MAX_BYTES);
  expect(await secret.read()).toBe(FIRST);
});

test("nothing is split without a limit", async () => {
  limitEntries(Number.POSITIVE_INFINITY);

  await secret.write(FIRST);
  expect(Object.fromEntries(keyring.entries)).toEqual({ "service/name": FIRST });
  expect(await secret.delete()).toBe(true);

  expect(keyring.calls.every(({ name }) => name === "name")).toBe(true);
});

test("the longest value that fits is not split, and a longer one is", async () => {
  await secret.write("x".repeat(MAX_BYTES));
  expect(keyring.entries.size).toBe(1);

  await secret.write("x".repeat(MAX_BYTES + 1));
  expect(keyring.entries.size).toBe(3);
});

test("a value that is too long keeps the one before", async () => {
  await secret.write(SHORT);

  expect((await errorOf(Error, () => secret.write("x".repeat(MAX_BYTES * 8)))).message).toContain("too long");

  expect(await secret.read()).toBe(SHORT);
});

test.each([
  ["a shorter one", SECOND, THIRD],
  ["a longer one", THIRD, SECOND],
  ["one that fits", FIRST, SHORT],
])("nothing is left of a value that is replaced by %s", async (_, before, after) => {
  await secret.write(SHORT);
  await secret.write(before);
  await secret.write(after);

  expect(await secret.read()).toBe(after);
  expect(await secret.delete()).toBe(true);
  expect(keyring.entries.size).toBe(0);

  await secret.write(after);
  const alone = keyring.entries.size;
  await secret.write(before);
  await secret.write(after);
  expect(keyring.entries.size).toBe(alone);
});

describe("a write that fails at any step", () => {
  test.each([
    ["long by long", FIRST, SECOND],
    ["short by long", SHORT, SECOND],
    ["long by short", FIRST, SHORT],
  ])("keeps the value before, or has written the new one: %s", async (_, before, after) => {
    captureLogs();
    await secret.write(before);

    const steps = await failAtEachStep(
      () => secret.write(after),
      async (step) => {
        expect(await secret.read()).toBe(step === -1 ? after : before);
        await secret.write(before);
      },
    );

    expect(steps).toBeGreaterThan(5);
  });

  test("leaves none of its parts", async () => {
    await secret.write(SHORT);
    keyring.before = ({ operation, name }) => {
      if (operation === "set" && name === "name") throw new Error("locked");
    };

    await errorOf(Error, () => secret.write(FIRST));

    expect(Object.fromEntries(keyring.entries)).toEqual({ "service/name": SHORT });
  });

  test("only logs that it could not delete what is no longer read", async () => {
    const logs = captureLogs();
    await secret.write(FIRST);
    keyring.before = ({ operation }) => {
      if (operation === "delete") throw new Error("locked");
    };

    await secret.write(SECOND);

    expect(await secret.read()).toBe(SECOND);
    expect(logs.text).toContain("locked");
    expect(logs.text).not.toContain("111");
  });
});

describe("a server that is killed at any step", () => {
  test("of a write leaves the value before or the new one", async () => {
    await secret.write(FIRST);

    const steps = await killAtEachStep(
      () => secret.write(SECOND),
      async () => {
        expect([FIRST, SECOND]).toContain((await secret.read()) ?? "");
        await secret.write(THIRD);
        expect(await secret.read()).toBe(THIRD);
        expect(await secret.delete()).toBe(true);
        expect(keyring.entries.size).toBe(0);
      },
    );

    expect(steps).toBeGreaterThan(5);
  });

  test("of a deletion leaves the value, none, or one that is found to be broken", async () => {
    await secret.write(FIRST);

    await killAtEachStep(
      () => secret.delete(),
      async () => {
        const exists = keyring.entries.has("service/name");
        expect(await secret.exists()).toBe(exists);
        if (!exists) expect(keyring.entries.size).toBe(0);
        else if (keyring.entries.size === 5) expect(await secret.read()).toBe(FIRST);
        else await errorOf(BrokenSecretError, () => secret.read());
        expect(await secret.delete()).toBe(true);
      },
    );
  });
});

describe("several servers", () => {
  const values = [FIRST, SECOND, THIRD, SHORT];

  test("that write at once leave one of the values", async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.all(values.map((value) => new Secret("service", "name").write(value)));

      expect(values).toContain((await secret.read()) ?? "");
      expect(await secret.delete()).toBe(true);
      expect(keyring.entries.size).toBe(0);
    }
  });

  test("do not take a value that is being deleted for a broken one", async () => {
    for (let step = 1; step < 6; step++) {
      await secret.write(FIRST);
      let calls = 0;
      const reached = Promise.withResolvers<void>();
      keyring.before = async ({ operation }) => {
        if (operation !== "delete" || calls++ !== step) return;
        reached.resolve();
        await Bun.sleep(5);
      };

      const deletion = new Secret("service", "name").delete();
      await reached.promise;

      expect(await secret.read()).toBeNull();
      expect(await deletion).toBe(true);
    }
  });

  test.each([
    ["write", () => secret.write(SECOND)],
    ["delete", () => secret.delete()],
  ])("do not wait for ever to %s, and keep the value then", async (_, work) => {
    await secret.write(FIRST);
    const lock = ProcessLock.take(join(secretLock.directory, "keyring.lock"));
    secretLock.limitMs = 5;

    await errorOf(TimeoutError, work);

    expect(await secret.read()).toBe(FIRST);
    lock?.release();
    await work();
  });

  test("need no lock where a value is always one entry", async () => {
    secretLock.directory = join(makeTempDir(), "missing");
    limitEntries(Number.POSITIVE_INFINITY);

    await secret.write(FIRST);
    expect(await secret.read()).toBe(FIRST);
    await secret.delete();

    expect(readdirSync(join(secretLock.directory, ".."))).toEqual([]);
  });

  test("create the file of the lock, which holds nothing", async () => {
    secretLock.directory = join(makeTempDir(), "new");

    await secret.write(FIRST);

    expect(readdirSync(secretLock.directory)).toEqual(["keyring.lock"]);
    expect(Bun.file(join(secretLock.directory, "keyring.lock")).size).toBe(0);
  });

  test.each(["a folder that is a file", "a file that is no lock"])("tell the path of the lock: %s", async (broken) => {
    const file = join(secretLock.directory, "keyring.lock");
    if (broken === "a folder that is a file") {
      rmSync(secretLock.directory, { recursive: true, force: true });
      writeFileSync(secretLock.directory, "");
    } else {
      mkdirSync(secretLock.directory, { recursive: true });
      writeFileSync(file, "this is the content of another file, not a database".repeat(20));
    }

    const error = await errorOf(Error, () => secret.write(FIRST));
    expect(error.message).toStartWith(`The lock file ${file} cannot be used: `);
  });

  test("do not write without the lock", async () => {
    mkdirSync(join(secretLock.directory, "keyring.lock"));

    await errorOf(Error, () => secret.write(FIRST));

    expect(keyring.entries.size).toBe(0);
  });
});

describe("a value that is replaced by another process", () => {
  test("while it is read is read anew", async () => {
    await secret.write(FIRST);
    const other = new Secret("service", "name");
    let replaced = false;
    keyring.before = async ({ operation, name }) => {
      if (replaced || operation !== "get" || name === "name") return;
      replaced = true;
      await other.write(SECOND);
      await other.write(THIRD);
    };

    expect(await secret.read()).toBe(THIRD);
  });

  test("is never put together from the parts of two writes", async () => {
    await secret.write(FIRST);
    const [name = "", value = ""] = [...keyring.entries].find(([entry]) => entry.endsWith(".0")) ?? [];
    await secret.write(SECOND);
    await secret.write(THIRD);
    expect(keyring.entries.has(name)).toBe(true);

    keyring.entries.set(name, value);

    await errorOf(BrokenSecretError, () => secret.read());
  });
});

test("a session with a part missing is reported as corrupted and can be deleted", async () => {
  const manager = new SessionManager();
  const session = createSession({ cookies: { _note_session_v5: "SECRETCOOKIE476".repeat(20) } });
  await manager.save(session);
  expect(await manager.load()).toEqual(session);
  const part = [...keyring.entries.keys()].find((name) => name.endsWith(".1")) ?? "";
  keyring.entries.delete(part);

  const error = await noteApiError(() => manager.load());

  expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
  expect(error.message).toContain("note_logout");
  expect(error.message).not.toContain("SECRETCOOKIE476");
  expect(await manager.hasSession()).toBe(true);
  await manager.clear();
  expect(keyring.entries.size).toBe(0);
});
