import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FileBasedSessionManager } from "../../src/auth/file_session.ts";
import { DEV_USER_ENV, E2E_REFUSED_EXIT_CODE, FILE_SESSION_ENABLED } from "../e2e/helpers/dev_account.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const ROOT = join(import.meta.dir, "../..");
/** Needs neither the network nor a browser, so a broken guard cannot reach note.com through it. */
const E2E_FILE = "./tests/e2e/headless_config.test.ts";
const UNIT_FILE = "./tests/unit/e2e_titles.test.ts";
const DEV_USER = "dev_user";
const CHILD_LIMIT_MS = 30_000;

interface Outcome {
  readonly exitCode: number;
  readonly output: string;
  readonly passed: number;
}

async function bunTest(args: readonly string[], environment: Readonly<Record<string, string>> = {}): Promise<Outcome> {
  // The one the preload left: no USE_FILE_SESSION, and a temporary NOTE_MCP_DATA_DIR
  const { [DEV_USER_ENV]: _devUser, NOTE_MCP_RUN_E2E: _runE2e, ...env } = process.env;
  const child = Bun.spawn([process.execPath, "--no-env-file", "test", ...args], {
    cwd: ROOT,
    env: { ...env, NOTE_MCP_E2E_DELAY: "0", ...environment },
    stdout: "pipe",
    stderr: "pipe",
  });
  const texts = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const output = texts.join("\n");
  const passed = Number(/^ *(\d+) pass$/m.exec(output)?.[1] ?? 0);
  return { exitCode: await child.exited, output, passed };
}

async function fileSessionOf(owner: string): Promise<Record<string, string>> {
  const dataDir = makeTempDir();
  await new FileBasedSessionManager(dataDir).save(createSession({ username: owner }));
  return {
    NOTE_MCP_RUN_E2E: "1",
    USE_FILE_SESSION: FILE_SESSION_ENABLED,
    NOTE_MCP_DATA_DIR: dataDir,
    [DEV_USER_ENV]: DEV_USER,
  };
}

describe("without NOTE_MCP_RUN_E2E", () => {
  test.concurrent.each([
    ["a file", [E2E_FILE]],
    ["a test by its name", [E2E_FILE, "-t", "headless is true"]],
  ])(
    "no e2e test of %s runs, and the run fails",
    async (_id, args) => {
      const { exitCode, output, passed } = await bunTest(args);
      expect(exitCode, output).toBe(1);
      expect(output).toContain("scripts/run_e2e_dev.sh");
      expect(passed).toBe(0);
    },
    CHILD_LIMIT_MS,
  );

  test.concurrent(
    "the run fails if e2e is among the other tests, as it is for bun test without a path",
    async () => {
      const alone = await bunTest([UNIT_FILE]);
      const { exitCode, output, passed } = await bunTest([UNIT_FILE, E2E_FILE]);
      expect(alone.exitCode, alone.output).toBe(0);
      expect(exitCode, output).toBe(1);
      expect(passed).toBe(alone.passed);
    },
    CHILD_LIMIT_MS,
  );
});

describe("with NOTE_MCP_RUN_E2E", () => {
  test.concurrent(
    "e2e runs on the file session of the development account",
    async () => {
      const { exitCode, output, passed } = await bunTest([E2E_FILE], await fileSessionOf(DEV_USER));
      expect(exitCode, output).toBe(0);
      expect(passed).toBeGreaterThan(0);
    },
    CHILD_LIMIT_MS,
  );

  test.concurrent(
    "the isolated tests do not run beside e2e, since nothing would block their network",
    async () => {
      const env = await fileSessionOf(DEV_USER);
      const alone = await bunTest([E2E_FILE], env);
      const { exitCode, output, passed } = await bunTest([E2E_FILE, UNIT_FILE], env);
      expect(exitCode, output).toBe(1);
      expect(output).toContain("tests/e2e だけを走らせてください");
      expect(passed).toBe(alone.passed);
    },
    CHILD_LIMIT_MS,
  );

  test.concurrent(
    "a name that no test has is a failure",
    async () => {
      const { exitCode, output } = await bunTest([E2E_FILE, "-t", "no such test"], await fileSessionOf(DEV_USER));
      expect(exitCode, output).toBe(1);
    },
    CHILD_LIMIT_MS,
  );

  test.concurrent.each([
    ["outside the file session", async () => ({ NOTE_MCP_RUN_E2E: "1" }), "USE_FILE_SESSION"],
    ["on the session of another account", () => fileSessionOf("production_user"), "production_user"],
  ])(
    "the run stops before the first test %s",
    async (_id, environment, reason) => {
      const { exitCode, output, passed } = await bunTest([E2E_FILE], await environment());
      expect(exitCode, output).toBe(E2E_REFUSED_EXIT_CODE);
      expect(output).toContain(reason);
      expect(output).not.toContain("(pass)");
      expect(passed).toBe(0);
    },
    CHILD_LIMIT_MS,
  );
});

describe("every file of e2e", () => {
  const files = [...new Bun.Glob("**/*.ts").scanSync(join(ROOT, "tests/e2e"))].map((file) =>
    file.replaceAll("\\", "/"),
  );
  const readE2e = (file: string): string => readFileSync(join(ROOT, "tests/e2e", file), "utf-8");

  test("checks the account first, but the one of the investigator, which uses no account", () => {
    const unchecked = files.filter((file) => file.endsWith(".test.ts") && !/^setUpE2e\(\);$/m.test(readE2e(file)));
    expect(unchecked.filter((file) => !file.includes("setup-check-"))).toEqual(["investigator.test.ts"]);
  });

  test("leaves the other drafts of the account alone", () => {
    expect(files.filter((file) => /delete_?all/i.test(readE2e(file)))).toEqual([]);
  });
});
