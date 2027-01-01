import { afterAll, afterEach, beforeEach, mock } from "bun:test";
import { realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { undoChangesOfTest } from "./helpers/after_test.ts";
import { blockExternalAccess } from "./helpers/external_access.ts";
import { makeTempDir, removeTempDirs } from "./helpers/temp_dir.ts";

const REPOSITORY = resolve(import.meta.dir, "..");

/** Set by the script that runs the e2e tests against note.com with the development account. */
const RUN_E2E_VARIABLE = "NOTE_MCP_RUN_E2E";

const runsE2e = process.env[RUN_E2E_VARIABLE] === "1";

function isE2e(testFile: string): boolean {
  return !/^\.\.|^[A-Za-z]:/.test(relative(resolve(import.meta.dir, "e2e"), testFile));
}

if (!runsE2e) {
  delete process.env.USE_FILE_SESSION;
  process.env.NOTE_MCP_DATA_DIR = join(makeTempDir(), "data");
  blockExternalAccess();
}

// Bun reads bunfig.toml, which has this file as the preload, only in the current folder. Without the preload this file is
// imported by the tests, and Bun runs the hooks below for the first test file alone.
if (relative(REPOSITORY, realpathSync(process.cwd())) !== "") {
  throw new Error(
    `リポジトリの直下（${REPOSITORY}）で bun test を走らせてください。ほかの場所では通信が遮断されません`,
  );
}

beforeEach(() => {
  if (isE2e(Bun.main) !== runsE2e) {
    throw new Error(
      runsE2e
        ? `${RUN_E2E_VARIABLE}=1 のときは tests/e2e だけを走らせてください。ほかのテストの通信が遮断されません`
        : "tests/e2e は scripts/run_e2e_dev.sh から走らせてください",
    );
  }
});

afterEach(async () => {
  mock.restore();
  await undoChangesOfTest();
});

// On a busy computer, deleting the folders takes longer than the 5 seconds of Bun
afterAll(removeTempDirs, 60_000);
