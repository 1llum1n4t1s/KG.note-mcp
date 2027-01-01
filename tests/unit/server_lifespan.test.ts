import "../isolation.ts";
import { beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import * as chrome from "../../src/browser/chrome.ts";
import { notesOf } from "../../src/errors.ts";
import { captureSessions } from "../../src/investigator/core.ts";
import { exitCloseSteps } from "../../src/server.ts";
import { closeAll } from "../../src/utils/cleanup.ts";
import { setEnv } from "../helpers/after_test.ts";
import { fakeLaunches, useFileSession } from "../helpers/capture.ts";
import { FakeChromium } from "../helpers/fake_chromium.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

// What the tools opened is closed when the server stops (Issue #351, #364). tests/unit/cleanup.test.ts has how the
// steps run, and tests/integration/main.test.ts that the server runs them

let fake: FakeChromium;
let closeChrome: Mock<typeof chrome.closeLoginChrome>;
let closeCapture: Mock<typeof captureSessions.close>;

beforeEach(async () => {
  fake = new FakeChromium();
  closeChrome = spyOn(chrome, "closeLoginChrome").mockResolvedValue();
  closeCapture = spyOn(captureSessions, "close").mockResolvedValue();
  await fake.manager.getPage();
});

test("the Chrome of the login, the browser of the previews and the capture are closed once", async () => {
  // A second stop may come while the first one is closing
  await Promise.all([closeAll(exitCloseSteps()), closeAll(exitCloseSteps())]);

  expect(fake.browser(0).closed).toBe(1);
  expect(closeChrome).toHaveBeenCalled();
  expect(closeCapture).toHaveBeenCalled();
});

test("each is closed although another one fails, and every failure is told", async () => {
  closeChrome.mockRejectedValue(new Error("chrome failed"));
  fake.browser(0).onClose = () => {
    throw new Error("browser failed");
  };
  closeCapture.mockRejectedValue(new TypeError("capture failed"));
  captureLogs();

  const error = await errorOf(Error, () => closeAll(exitCloseSteps()));

  expect(error.message).toBe("chrome failed");
  expect(notesOf(error)).toEqual([
    "Closing the browser also failed: Error: browser failed",
    "Closing the capture session also failed: TypeError: capture failed",
  ]);
});

test("a running capture is closed once and forgotten", async () => {
  closeCapture.mockRestore();
  const launches = fakeLaunches();
  await useFileSession({ saved: false });
  setEnv("APP_DATA_DIR", makeTempDir());
  await captureSessions.getOrCreate("note.com");

  await Promise.all([closeAll(exitCloseSteps()), closeAll(exitCloseSteps())]);

  expect(launches.browser.closeCount).toBe(1);
  expect(captureSessions.getStatus()).toEqual({ active: false });
});
