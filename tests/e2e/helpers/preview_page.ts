import type { Page } from "playwright-core";
import { buildPreviewUrl, getPreviewAccessToken } from "../../../src/api/preview.ts";
import { getHeadlessMode } from "../../../src/browser/config.ts";
import { sessionBrowserCookies } from "../../../src/browser/cookies.ts";
import { launchChromium } from "../../../src/browser/manager.ts";
import { errorMessage } from "../../../src/errors.ts";
import { getLogger } from "../../../src/logger.ts";
import type { Session } from "../../../src/models.ts";
import { afterTest } from "../../helpers/after_test.ts";

const logger = getLogger("e2e/preview_page");

const NAVIGATION_TIMEOUT_MS = 30_000;

/** A preview page, which is closed at the latest when the current test ends. */
export interface PreviewPage {
  readonly page: Page;
  close(): Promise<void>;
}

/** Opens the preview of an article in a browser of its own, and waits until its scripts have drawn it. */
export async function openPreview(session: Session, articleKey: string): Promise<PreviewPage> {
  const browser = await launchChromium({ headless: getHeadlessMode() });
  const close = async (): Promise<void> => {
    try {
      await browser.close();
    } catch (error) {
      logger.warning(`Browser cleanup errors: ${errorMessage(error)}`);
    }
  };
  afterTest(close);

  const context = await browser.newContext();
  await context.addCookies(sessionBrowserCookies(session.cookies));
  const page = await context.newPage();
  const url = buildPreviewUrl(articleKey, await getPreviewAccessToken(session, articleKey));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
  // The scripts draw the formulas
  await page.waitForLoadState("networkidle", { timeout: NAVIGATION_TIMEOUT_MS });
  return { page, close };
}
