import "../isolation.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileBasedSessionManager } from "../../src/auth/file_session.ts";
import { DEV_USER_ENV } from "../e2e/helpers/dev_account.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { temporaryFolderName } from "../helpers/test_tree.ts";

const ROOT = join(import.meta.dir, "../..");
const FOLDER = join(ROOT, "tests/e2e", temporaryFolderName("setup-check"));
const DEV_USER = "dev_user";
const KEY = "n0123456789ab";

/** Blocks the network in the child process, in which the e2e option leaves it open, before anything else runs. */
const PROLOGUE = `
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSession } from "../../helpers/session.ts";
import { blockExternalAccess } from "../../helpers/external_access.ts";
import * as deletion from "../../../src/api/deletion.ts";
import { deleteAfterTest } from "../helpers/drafts.ts";
import { realSession, setUpE2e } from "../helpers/setup.ts";
import { spyOn } from "bun:test";
blockExternalAccess();
const print = (text) => process.stdout.write(text + "\\n");
beforeEach(() => {
  spyOn(deletion, "deleteDraft").mockImplementation(async (_session, key) => print("deleted " + key));
});
setUpE2e();
`;

interface Outcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a file of e2e tests in which nothing reaches note.com, on the file session of a user. */
async function runE2e(tests: string, owner = DEV_USER, options: readonly string[] = []): Promise<Outcome> {
  const file = join(FOLDER, `${crypto.randomUUID()}.test.ts`);
  writeFileSync(file, PROLOGUE + tests);
  const dataDir = makeTempDir();
  await new FileBasedSessionManager(dataDir).save(createSession({ username: owner }));
  const child = Bun.spawn([process.execPath, "--no-env-file", "test", ...options, file], {
    cwd: ROOT,
    env: {
      ...process.env,
      NOTE_MCP_RUN_E2E: "1",
      NOTE_MCP_E2E_DELAY: "0",
      USE_FILE_SESSION: "1",
      NOTE_MCP_DATA_DIR: dataDir,
      [DEV_USER_ENV]: DEV_USER,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

beforeAll(() => {
  mkdirSync(FOLDER);
});
afterAll(() => {
  rmSync(FOLDER, { recursive: true, force: true });
});

describe("setUpE2e", () => {
  test.concurrent("deletes the drafts of a test that passes, after it", async () => {
    const { exitCode, stdout, stderr } = await runE2e(`
      test("a", async () => {
        deleteAfterTest(await realSession(), "${KEY}");
        print("tested");
      });
    `);
    expect(stdout, stderr).toContain(`tested\ndeleted ${KEY}\n`);
    expect(exitCode).toBe(0);
  });

  test.concurrent("deletes the drafts of a test that fails, before the next test", async () => {
    const { exitCode, stdout, stderr } = await runE2e(`
      test("a", async () => {
        deleteAfterTest(await realSession(), "${KEY}");
        deleteAfterTest(await realSession(), "nbbbbbbbbbbbb");
        expect(1).toBe(2);
      });
      test("b", () => print("next"));
    `);
    expect(stdout, stderr).toContain(`deleted nbbbbbbbbbbbb\ndeleted ${KEY}\nnext\n`);
    expect(exitCode).toBe(1);
  });

  test.concurrent("gives a deletion and a test more time than the limit of Bun", async () => {
    const tests = `
      test("a", async () => {
        spyOn(deletion, "deleteDraft").mockImplementation(async (_session, key) => {
          await Bun.sleep(1200);
          print("deleted " + key);
        });
        deleteAfterTest(await realSession(), "${KEY}");
        await Bun.sleep(1200);
      });
    `;
    const { exitCode, stdout, stderr } = await runE2e(tests, DEV_USER, ["--timeout", "1000"]);
    expect(stdout, stderr).toContain(`deleted ${KEY}\n`);
    expect(exitCode).toBe(0);
  }, 30_000);

  test.concurrent("goes on with the other drafts if one cannot be deleted", async () => {
    const { exitCode, stdout, stderr } = await runE2e(`
      test("a", async () => {
        spyOn(deletion, "deleteDraft").mockImplementation(async (_session, key) => {
          if (key !== "${KEY}") throw new RangeError("unexpected");
          print("deleted " + key);
        });
        deleteAfterTest(await realSession(), "${KEY}");
        deleteAfterTest(await realSession(), "nbbbbbbbbbbbb");
      });
    `);
    expect(stdout, stderr).toContain(`deleted ${KEY}\n`);
    expect(stderr).toContain("Unexpected error deleting article nbbbbbbbbbbbb: RangeError: unexpected");
    expect(exitCode).toBe(0);
  });

  test.concurrent("deletes the drafts when the run is stopped from the keyboard", async () => {
    const { exitCode, stdout, stderr } = await runE2e(`
      test("a", async () => {
        deleteAfterTest(await realSession(), "${KEY}");
        process.emit("SIGINT");
        await Bun.sleep(60_000);
      });
    `);
    expect(stdout, stderr).toContain(`deleted ${KEY}\n`);
    expect(exitCode).toBe(130);
  });

  test.concurrent("stops the run before the first test on the session of another account", async () => {
    const { exitCode, stdout, stderr } = await runE2e(
      'test("a", () => print("tested"));\ntest("b", () => print("tested"));',
      "production_user",
    );
    expect(stderr).toContain("production_user");
    expect(stdout).not.toContain("tested");
    expect(exitCode).toBe(2);
  });
});
