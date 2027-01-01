import { afterAll, afterEach, beforeAll, beforeEach, setDefaultTimeout } from "bun:test";
import { SessionManager } from "../../../src/auth/session.ts";
import { BrowserManager } from "../../../src/browser/manager.ts";
import type { Session } from "../../../src/models.ts";
import { afterTest, undoChangesOfTest } from "../../helpers/after_test.ts";
import {
  acquireDevSession,
  DevAccountError,
  E2E_REFUSED_EXIT_CODE,
  requireDevEnvironment,
  requireDevSession,
} from "./dev_account.ts";

const DEFAULT_DELAY_SECONDS = "0.5";
const INTERRUPTED_EXIT_CODE = 130;

/** Ends the whole run if it is not on the development account, so that no later test reaches another one. */
async function orStop<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (!(error instanceof DevAccountError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(E2E_REFUSED_EXIT_CODE);
  }
}

let devUser: Promise<string> | undefined;
let session: Promise<Session> | undefined;

/** Checks the account once per run: the tools reach note.com with the saved session, whoever it belongs to. */
function requireDevUser(): Promise<string> {
  devUser ??= orStop(async () => {
    const user = requireDevEnvironment(process.env);
    const saved = await new SessionManager().load();
    if (saved !== null) requireDevSession(saved, user);
    return user;
  });
  return devUser;
}

/**
 * Returns the session of the development account.
 *
 * Without a saved one that is valid, it logs in once per run: with `NOTE_USERNAME` and `NOTE_PASSWORD` if both are set,
 * otherwise by the user.
 *
 * @throws {DevSessionError} If the login fails, so that every test that needs it does too
 */
export function realSession(): Promise<Session> {
  session ??= orStop(async () => {
    const { NOTE_USERNAME: username, NOTE_PASSWORD: password } = process.env;
    const credentials = username && password ? { username, password } : undefined;
    return await acquireDevSession(await requireDevUser(), credentials, new SessionManager());
  });
  return session;
}

/** Takes the saved session away until the current test ends. */
export async function removeSessionForTest(): Promise<void> {
  const sessions = new SessionManager();
  const saved = await sessions.load();
  if (saved !== null) afterTest(() => sessions.save(saved));
  await sessions.clear();
}

async function finishTest(): Promise<void> {
  // The next test must not get the page of this one, or wait for it
  await BrowserManager.getInstance().close();
  // note.com refuses many requests in a row (Issue #166)
  await Bun.sleep(Number(process.env.NOTE_MCP_E2E_DELAY ?? DEFAULT_DELAY_SECONDS) * 1000);
}

let undoing: Promise<void> = Promise.resolve();

/** Runs what `afterTest` was given, after an earlier call of this has ended. */
function undoTest(): Promise<void> {
  const previous = undoing.catch(() => {});
  undoing = previous.then(undoChangesOfTest);
  return undoing;
}

async function stopRun(): Promise<void> {
  try {
    await undoTest();
  } finally {
    process.exit(INTERRUPTED_EXIT_CODE);
  }
}

/**
 * Prepares a file of e2e tests. Each of them calls this first.
 *
 * It ends the run before the first test unless it is on the file session of the development account. It also lifts the
 * time limits of Bun, and runs the functions of `afterTest` in this file: the hook of the preload keeps its limit of
 * five seconds, which the deletion of a draft may exceed. They also run when the run is stopped from the keyboard,
 * which would end the process without any hook.
 */
export function setUpE2e(): void {
  setDefaultTimeout(0);
  beforeAll(() => {
    process.once("SIGINT", stopRun);
  });
  beforeEach(async () => {
    await requireDevUser();
    afterTest(finishTest);
  });
  afterEach(undoTest);
  afterAll(() => {
    process.off("SIGINT", stopRun);
  });
}
