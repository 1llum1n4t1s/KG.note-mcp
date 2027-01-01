import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chromium } from "playwright-core";
import { BrowserManager, launchChromium } from "../../src/browser/manager.ts";
import { setEnv } from "../helpers/after_test.ts";
import { FakeChromium } from "../helpers/fake_chromium.ts";
import { errorOf } from "../helpers/rejection.ts";

let fake: FakeChromium;
let manager: BrowserManager;

beforeEach(() => {
  fake = new FakeChromium();
  manager = fake.manager;
});

test("there is one manager", () => {
  spyOn(BrowserManager, "getInstance").mockRestore();

  expect(BrowserManager.getInstance()).toBe(BrowserManager.getInstance());
});

describe("the page", () => {
  test("is opened in a new browser, and used again", async () => {
    const page = await manager.getPage();

    expect(page).toBe(fake.page(0).page);
    expect(await manager.getPage()).toBe(page);
    expect(fake.browsers).toHaveLength(1);
  });

  test("is the same for calls at the same time", async () => {
    fake.onLaunch = () => Bun.sleep(1);

    const [first, second] = await Promise.all([manager.getPage(), manager.getPage()]);

    expect(first).toBe(second);
    expect(fake.browsers).toHaveLength(1);
  });

  test.each([true, false])("has a window as the caller tells: headless %p", async (headless) => {
    await manager.getPage({ headless });

    expect(fake.browser(0).headless).toBe(headless);
  });

  test.each([
    ["true", true],
    ["false", false],
  ])("has a window as NOTE_MCP_TEST_HEADLESS tells by default: %s", async (value, headless) => {
    setEnv("NOTE_MCP_TEST_HEADLESS", value);

    await manager.getPage();

    expect(fake.browser(0).headless).toBe(headless);
  });

  test("is the one that is open, whatever the caller tells about a window", async () => {
    const page = await manager.getPage({ headless: true });

    expect(await manager.getPage({ headless: false })).toBe(page);
    expect(fake.browsers).toHaveLength(1);
  });

  test("is a new one in the same browser after it was closed", async () => {
    await manager.getPage();
    fake.page(0).isClosed = true;

    const page = await manager.getPage();

    expect(fake.browser(0).pages.map((opened) => opened.page)).toEqual([expect.anything(), page]);
  });
});

describe("closing", () => {
  test("closes the browser", async () => {
    await manager.getPage();

    await manager.close();
    await manager.close();

    expect(fake.browser(0).closed).toBe(1);
  });

  test("does nothing without a browser", async () => {
    await manager.close();
  });

  test("throws its failure, after which the next page gets a new browser", async () => {
    await manager.getPage();
    const failure = new Error("browser close failed");
    fake.browser(0).onClose = () => {
      throw failure;
    };

    expect(await errorOf(Error, () => manager.close())).toBe(failure);

    expect(await manager.getPage()).toBe(fake.page(1).page);
  });
});

test("Chromium leaves the signals to the server, whatever the caller asks for", async () => {
  const handled = { handleSIGINT: true, handleSIGTERM: true, handleSIGHUP: true };

  await launchChromium({ headless: true });
  await launchChromium({ headless: true, ...handled });

  const left = { headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
  expect(fake.launches).toMatchObject([left, left]);
});

test("Chromium gets 30 seconds to start", async () => {
  await launchChromium({ headless: true });

  expect(fake.launches).toMatchObject([{ timeout: 30_000 }]);
});

describe("a Chromium that does not start", () => {
  test("because it is missing is reported with the command that installs it", async () => {
    const missing = new Error("browserType.launch: Executable doesn't exist at chrome.exe");
    spyOn(chromium, "launch").mockRejectedValue(missing);

    const error = await errorOf(Error, () => launchChromium({ headless: true }));

    expect(error.message).toContain("bun x playwright-core install chromium");
    expect(error.cause).toBe(missing);
  });

  test("for another reason is reported as it is", async () => {
    const failure = new Error("browserType.launch: Target closed");
    spyOn(chromium, "launch").mockRejectedValue(failure);

    expect(await errorOf(Error, () => launchChromium({ headless: true }))).toBe(failure);
  });
});
