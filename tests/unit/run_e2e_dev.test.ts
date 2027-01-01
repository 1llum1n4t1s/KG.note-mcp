import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { FileBasedSessionManager } from "../../src/auth/file_session.ts";
import { createSession } from "../helpers/session.ts";
import { scriptCommand } from "../helpers/shell_script.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const SCRIPT = join(import.meta.dir, "../../scripts/run_e2e_dev.sh");
const DEV_USER = "dev_user";
const REFUSED_EXIT_CODE = 2;

/** Stands in for bun: it prints the user of the session, or records how the tests are run. */
const FAKE_BUN = `#!/usr/bin/env bash
case " $* " in
  *" test "*)
    {
      echo "args=$*"
      echo "NOTE_MCP_RUN_E2E=\${NOTE_MCP_RUN_E2E:-}"
      echo "USE_FILE_SESSION=\${USE_FILE_SESSION:-}"
      echo "NOTE_MCP_DATA_DIR=$(cygpath -w "$NOTE_MCP_DATA_DIR" 2>/dev/null || echo "$NOTE_MCP_DATA_DIR")"
    } > "$FAKE_RECORD"
    echo "fake test output"
    exit "\${FAKE_TEST_EXIT:-0}"
    ;;
  *" -e "*)
    if [ -n "\${FAKE_SESSION_ERROR:-}" ]; then echo "no session" >&2; exit 1; fi
    if [ -n "\${REAL_BUN:-}" ]; then exec "$REAL_BUN" "$@"; fi
    echo "$FAKE_SESSION_USER"
    ;;
esac
`;

/** The folders of PATH without bun, so that the script cannot start the real e2e tests if the fake one is not found. */
const PATH_WITHOUT_BUN = (process.env.PATH ?? "")
  .split(delimiter)
  .filter((folder) => !["bun", "bun.exe", "bun.cmd"].some((name) => existsSync(join(folder, name))));

let folder: string;
let dataDir: string;
let env: Record<string, string | undefined>;

beforeEach(() => {
  folder = makeTempDir();
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "bun"), FAKE_BUN);
  chmodSync(join(bin, "bun"), 0o755);
  dataDir = join(folder, "dev-data");
  mkdirSync(dataDir);
  env = {
    PATH: [bin, ...PATH_WITHOUT_BUN].join(delimiter),
    HOME: folder,
    FAKE_RECORD: join(folder, "test-call.txt"),
    FAKE_SESSION_USER: DEV_USER,
    NOTE_MCP_E2E_DEV_USER: DEV_USER,
    NOTE_MCP_DATA_DIR: dataDir,
  };
});

interface Outcome {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** How the tests were run, or null if they were not. */
  readonly record: string | null;
}

function run(...args: string[]): Outcome {
  return runIn(process.cwd(), ...args);
}

function runIn(cwd: string, ...args: string[]): Outcome {
  const { exitCode, stdout, stderr } = Bun.spawnSync([...scriptCommand(SCRIPT), ...args], { cwd, env });
  const path = String(env.FAKE_RECORD);
  const record = existsSync(path) ? readFileSync(path, "utf-8") : null;
  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString(), record };
}

describe("run_e2e_dev.sh refuses", () => {
  test.each([
    ["no data directory", { NOTE_MCP_DATA_DIR: undefined }, "NOTE_MCP_DATA_DIR"],
    ["a data directory that does not exist", { NOTE_MCP_DATA_DIR: "missing" }, "missing"],
    ["no name of the development account", { NOTE_MCP_E2E_DEV_USER: undefined }, "NOTE_MCP_E2E_DEV_USER"],
    ["the session of another account", { FAKE_SESSION_USER: "production_user" }, "production_user"],
    ["a session that cannot be read", { FAKE_SESSION_ERROR: "1" }, "セッションを読めませんでした"],
  ])("%s", (_id, changes, reason) => {
    Object.assign(env, changes);
    const { exitCode, stderr, record } = run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain(reason);
    expect(record).toBeNull();
  });

  test("a data directory without a session, as the real bun reads it", () => {
    env.REAL_BUN = process.execPath;
    const { exitCode, stderr, record } = run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain("セッションがありません");
    expect(record).toBeNull();
  });
});

describe("run_e2e_dev.sh runs e2e", () => {
  test("on the file session of the data directory, with the other arguments", () => {
    const { exitCode, stdout, stderr, record } = run("-t", "a name");
    expect(exitCode, stderr).toBe(0);
    expect(record).toBe(
      "args=--no-env-file test ./tests/e2e -t a name\n" +
        `NOTE_MCP_RUN_E2E=1\nUSE_FILE_SESSION=1\nNOTE_MCP_DATA_DIR=${dataDir}\n`,
    );
    expect(stdout).toContain(DEV_USER);
  });

  test("for the user that the real bun reads from the session", async () => {
    await new FileBasedSessionManager(dataDir).save(createSession({ username: DEV_USER }));
    env.REAL_BUN = process.execPath;
    const { exitCode, stderr, record } = run();
    expect(exitCode, stderr).toBe(0);
    expect(record).not.toBeNull();
  });

  test("on the data directory of the argument rather than the one of the environment", () => {
    const other = join(folder, "other-dev-data");
    mkdirSync(other);
    const { exitCode, stderr, record } = run(other);
    expect(exitCode, stderr).toBe(0);
    expect(record).toContain("args=--no-env-file test ./tests/e2e\n");
    expect(record).toContain(`NOTE_MCP_DATA_DIR=${other}\n`);
  });

  test("on a data directory relative to the current folder, which is not that of the repository", async () => {
    await new FileBasedSessionManager(dataDir).save(createSession({ username: DEV_USER }));
    env.REAL_BUN = process.execPath;
    const { exitCode, stderr, record } = runIn(folder, "dev-data");
    expect(exitCode, stderr).toBe(0);
    expect(record).toContain(`NOTE_MCP_DATA_DIR=${realpathSync(dataDir)}\n`);
  });

  test("and writes the output to a log with the time in its name", () => {
    run();
    const logs = readdirSync(join(dataDir, "e2e-logs"));
    expect(logs).toEqual([expect.stringMatching(/^e2e-\d{8}-\d{6}\.log$/)]);
    expect(readFileSync(join(dataDir, "e2e-logs", String(logs[0])), "utf-8")).toContain("fake test output");
  });

  test("and returns the exit code of the tests", () => {
    env.FAKE_TEST_EXIT = "3";
    expect(run().exitCode).toBe(3);
  });
});
