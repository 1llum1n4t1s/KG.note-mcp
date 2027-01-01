import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { errors } from "playwright-core";
import * as browser from "../../src/auth/browser.ts";
import { LoginError, TimeoutError } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import {
  acquireDevSession,
  DevAccountError,
  DevSessionError,
  loginDevSession,
  requireDevEnvironment,
  requireDevSession,
} from "../e2e/helpers/dev_account.ts";
import { errorOf } from "../helpers/rejection.ts";
import { createSession, nowInSeconds } from "../helpers/session.ts";

const DEV_USER = "dev_user";
const GUIDANCE_DOC = "docs/development/testing.md";
const GUIDANCE_SECTION = "開発用アカウントのセッションの作成";

/** Stands for the place of the saved session, and keeps what is saved. */
class FakeStore {
  readonly saved: Session[] = [];

  constructor(readonly stored: Session | null = null) {}

  async load(): Promise<Session | null> {
    return this.stored;
  }

  async save(session: Session): Promise<void> {
    this.saved.push(session);
  }
}

const sessionOf = (username: string): Session => createSession({ username });

describe("requireDevEnvironment", () => {
  test("returns the development user on a file session", () => {
    expect(requireDevEnvironment({ USE_FILE_SESSION: "1", NOTE_MCP_E2E_DEV_USER: DEV_USER })).toBe(DEV_USER);
  });

  test.each([
    ["the keyring", { NOTE_MCP_E2E_DEV_USER: DEV_USER }, "USE_FILE_SESSION"],
    ["a flag other than 1", { USE_FILE_SESSION: "true", NOTE_MCP_E2E_DEV_USER: DEV_USER }, "USE_FILE_SESSION"],
    ["no development user", { USE_FILE_SESSION: "1" }, "NOTE_MCP_E2E_DEV_USER"],
    ["an empty development user", { USE_FILE_SESSION: "1", NOTE_MCP_E2E_DEV_USER: "" }, "NOTE_MCP_E2E_DEV_USER"],
  ])("refuses %s", async (_id, environment, missing) => {
    const error = await errorOf(DevAccountError, () => requireDevEnvironment(environment));
    expect(error.message).toContain(missing);
  });
});

describe("requireDevSession", () => {
  test("accepts the session of the development user", () => {
    requireDevSession(sessionOf(DEV_USER), DEV_USER);
  });

  test("refuses the session of another account", async () => {
    const error = await errorOf(DevAccountError, () => requireDevSession(sessionOf("production_user"), DEV_USER));
    expect(error.message).toContain("production_user");
  });
});

describe("loginDevSession", () => {
  test("saves the session of the development user", async () => {
    const session = sessionOf(DEV_USER);
    const store = new FakeStore();
    spyOn(browser, "loginWithBrowser").mockResolvedValue(session);

    expect(await loginDevSession(DEV_USER, undefined, store)).toBe(session);
    expect(store.saved).toEqual([session]);
  });

  test("refuses the session of another account and does not save it", async () => {
    const store = new FakeStore();
    spyOn(browser, "loginWithBrowser").mockResolvedValue(sessionOf("production_user"));

    const error = await errorOf(DevAccountError, () => loginDevSession(DEV_USER, undefined, store));
    expect(error.message).toContain("production_user");
    expect(store.saved).toEqual([]);
  });

  test("passes the credentials to the login", async () => {
    const credentials = { username: "dev@example.com", password: "password" };
    const login = spyOn(browser, "loginWithBrowser").mockResolvedValue(sessionOf(DEV_USER));
    await loginDevSession(DEV_USER, credentials, new FakeStore());

    expect(login.mock.calls).toEqual([[{ timeout: 300, credentials }]]);
  });
});

describe("acquireDevSession", () => {
  test("returns the saved session without a login", async () => {
    const saved = sessionOf(DEV_USER);
    const login = spyOn(browser, "loginWithBrowser");

    expect(await acquireDevSession(DEV_USER, undefined, new FakeStore(saved))).toBe(saved);
    expect(login).not.toHaveBeenCalled();
  });

  test.each([
    ["nothing is saved", null],
    ["the saved one has expired", createSession({ username: DEV_USER, expiresAt: nowInSeconds() - 3600 })],
  ])("logs in and saves the session if %s", async (_id, saved) => {
    const session = sessionOf(DEV_USER);
    const store = new FakeStore(saved);
    spyOn(browser, "loginWithBrowser").mockResolvedValue(session);

    expect(await acquireDevSession(DEV_USER, undefined, store)).toBe(session);
    expect(store.saved).toEqual([session]);
  });

  test.each([
    new LoginError("RECAPTCHA_DETECTED", "reCAPTCHAが検出されました", "手動で"),
    new Error("browser closed"),
    new errors.TimeoutError("page.waitForURL: Timeout 300000ms exceeded."),
    new TimeoutError("login timed out"),
  ])("tells how to get a session if the login fails: %s", async (failure) => {
    const store = new FakeStore();
    spyOn(browser, "loginWithBrowser").mockRejectedValue(failure);

    const error = await errorOf(DevSessionError, () => acquireDevSession(DEV_USER, undefined, store));
    expect(error.cause).toBe(failure);
    for (const part of [DEV_USER, "note_login", GUIDANCE_DOC, GUIDANCE_SECTION]) expect(error.message).toContain(part);
    const guidance = readFileSync(join(import.meta.dir, "../..", GUIDANCE_DOC), "utf8").replaceAll("\r\n", "\n");
    expect(guidance).toContain(`# ${GUIDANCE_SECTION}\n`);
    // The script refuses to start without a session (Issue #428), and the login itself saves none (Issue #311)
    for (const part of ["scripts/run_e2e_dev.sh", "loginWithBrowser"]) expect(error.message).not.toContain(part);
    expect(store.saved).toEqual([]);
  });

  test("tells the code and the message of a login error", async () => {
    const failure = new LoginError("TWO_FACTOR_REQUIRED", "二段階認証が要求されました");
    spyOn(browser, "loginWithBrowser").mockRejectedValue(failure);

    const error = await errorOf(DevSessionError, () => acquireDevSession(DEV_USER, undefined, new FakeStore()));
    expect(error.message).toContain("TWO_FACTOR_REQUIRED: 二段階認証が要求されました");
  });

  test("refuses the session of another account", async () => {
    const store = new FakeStore();
    spyOn(browser, "loginWithBrowser").mockResolvedValue(sessionOf("production_user"));

    const error = await errorOf(DevAccountError, () => acquireDevSession(DEV_USER, undefined, store));
    expect(error.message).toContain("production_user");
    expect(store.saved).toEqual([]);
  });
});
