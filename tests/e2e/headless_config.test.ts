import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { chromium } from "playwright-core";
import { BrowserManager } from "../../src/browser/manager.ts";
import { setEnv } from "../helpers/after_test.ts";
import { errorOf } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { setUpE2e } from "./helpers/setup.ts";

setUpE2e();

/** Nothing here reaches note.com or opens a browser, so the tests of the e2e option run this file. */
describe.each([
  ["openPreview", () => openPreview(createSession(), "n7379c02632c9")],
  ["BrowserManager", () => BrowserManager.getInstance().getPage()],
])("headless_config: %s", (_name, open) => {
  test.each([
    ["true", undefined],
    ["false", "false"],
    ["true", "true"],
    ["false", "FALSE"],
    ["true", "True"],
  ])("headless is %s with NOTE_MCP_TEST_HEADLESS=%s (Issue #160)", async (headless, value) => {
    setEnv("NOTE_MCP_TEST_HEADLESS", value);
    const launch = spyOn(chromium, "launch").mockRejectedValue(new RangeError("no browser in this test"));
    await errorOf(RangeError, open);
    expect(launch.mock.calls.map(([options]) => options?.headless)).toEqual([headless === "true"]);
  });
});
