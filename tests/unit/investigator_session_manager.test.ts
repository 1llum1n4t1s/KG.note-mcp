import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { notesOf } from "../../src/errors.ts";
import { CaptureError } from "../../src/investigator/capture_error.ts";
import { CaptureSession, CaptureSessionManager } from "../../src/investigator/core.ts";
import { afterTest, setEnv } from "../helpers/after_test.ts";
import { type FakeLaunches, fakeLaunches, useFileSession } from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

let launches: FakeLaunches;
let sessions: CaptureSessionManager;
let directory: string;

beforeEach(async () => {
  launches = fakeLaunches();
  sessions = new CaptureSessionManager();
  afterTest(() => sessions.close());
  directory = join(makeTempDir(), "captures");
  setEnv("APP_DATA_DIR", directory);
  await useFileSession();
});

test("without a session the status is inactive, and closing does nothing", async () => {
  await sessions.close();

  expect(sessions.getStatus()).toEqual({ active: false });
  expect(await sessions.getActiveSession()).toBeNull();
});

describe("getOrCreate", () => {
  test("records to a file in APP_DATA_DIR, which it creates", async () => {
    const session = await sessions.getOrCreate("note.com");

    const status = sessions.getStatus();
    expect(status).toEqual({
      active: true,
      domain: "note.com",
      output_file: expect.stringMatching(/capture_\d+\.jsonl$/),
      recording: true,
    });
    if (!status.active) throw new Error("No capture");
    expect(dirname(status.output_file)).toBe(directory);
    expect(existsSync(status.output_file)).toBe(true);
    expect(await sessions.getActiveSession()).toBe(session);
  });

  test("records the domain only, with the saved session", async () => {
    const session = await sessions.getOrCreate("note.com");
    const { context } = launches.browser;
    context.exchange({ url: "https://example.com/" }, { body: "a" });
    context.exchange({ url: "https://note.com/" }, { body: "a" });

    expect((await session.getTraffic()).map(({ url }) => url)).toEqual(["https://note.com/"]);
    expect(context.cookies).toHaveLength(2);
  });

  test.each([undefined, ""])("fails with APP_DATA_DIR=%p and starts nothing", async (value) => {
    setEnv("APP_DATA_DIR", value);

    const error = await errorOf(CaptureError, () => sessions.getOrCreate("note.com"));

    expect(error.message).toBe(
      "APP_DATA_DIR が設定されていません。キャプチャの保存先のディレクトリを APP_DATA_DIR で指定してください",
    );
    expect(launches.options).toEqual([]);
  });

  test("tells that the capture file cannot be created if APP_DATA_DIR is a file", async () => {
    const file = join(makeTempDir(), "file");
    writeFileSync(file, "");
    setEnv("APP_DATA_DIR", file);

    const error = await errorOf(CaptureError, () => sessions.getOrCreate("note.com"));

    expect(error.message).toStartWith(`Could not create the capture file ${join(file, "capture_")}`);
    expect(launches.options).toEqual([]);
  });

  test("returns the running session for the same domain, also to a call during its start", async () => {
    const [first, second] = await Promise.all([sessions.getOrCreate("note.com"), sessions.getOrCreate("note.com")]);

    expect(second).toBe(first);
    expect(launches.browsers).toHaveLength(1);
  });

  test("refuses another domain and keeps the session", async () => {
    const session = await sessions.getOrCreate("note.com");

    const error = await errorOf(CaptureError, () => sessions.getOrCreate("example.com"));

    expect(error.message).toBe(
      "A capture session is already running for domain: note.com. " +
        "Call investigator_stop_capture before starting another one.",
    );
    expect(await sessions.getActiveSession()).toBe(session);
  });

  test("refuses a session that no longer runs until it is closed", async () => {
    await sessions.getOrCreate("note.com");
    launches.browser.connected = false;

    const error = await errorOf(CaptureError, () => sessions.getOrCreate("note.com"));

    expect(error.message).toBe(
      "The existing capture session is not running: The browser is closed. " +
        "Call investigator_stop_capture, then start again.",
    );
    expect(sessions.getStatus()).toMatchObject({ active: true, recording: false });
    await sessions.close();
    await sessions.getOrCreate("note.com");
    expect(launches.browsers).toHaveLength(2);
  });
});

describe("a start that fails", () => {
  test("closes what was started, keeps no session, and lets the next one start", async () => {
    const failure = new Error("no tab");
    launches.prepare = (browser) => {
      spyOn(browser.context, "newPage").mockRejectedValue(failure);
    };

    await expect(sessions.getOrCreate("note.com")).rejects.toBe(failure);
    expect(launches.browser.closeCount).toBe(1);
    expect(sessions.getStatus()).toEqual({ active: false });

    launches.prepare = () => {};
    expect(await sessions.getOrCreate("note.com")).toBeInstanceOf(CaptureSession);
  });

  test("keeps its error over a failure of the close", async () => {
    captureLogs();
    const failure = new Error("no tab");
    launches.prepare = (browser) => {
      browser.closeFailure = new Error("still open");
      spyOn(browser.context, "newPage").mockRejectedValue(failure);
    };

    await expect(sessions.getOrCreate("note.com")).rejects.toBe(failure);
    expect(notesOf(failure)).toEqual(["Closing the session after the failed start also failed: Error: still open"]);
  });

  test("closes the browser of a request that was cancelled meanwhile", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    launches.prepare = () => controller.abort(reason);

    await expect(sessions.getOrCreate("note.com", controller.signal)).rejects.toBe(reason);
    expect(launches.browser.closeCount).toBe(1);
    expect(sessions.getStatus()).toEqual({ active: false });
  });
});

test("a session whose close fails is forgotten, and the next one starts", async () => {
  await sessions.getOrCreate("note.com");
  const failure = new Error("still open");
  launches.browser.closeFailure = failure;

  await expect(sessions.close()).rejects.toBe(failure);
  expect(sessions.getStatus()).toEqual({ active: false });

  await sessions.getOrCreate("note.com");
  expect(launches.browsers).toHaveLength(2);
});
