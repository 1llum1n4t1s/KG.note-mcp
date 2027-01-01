import { errors, type Page, type Response } from "playwright-core";
import { buildPreviewUrl, getPreviewAccessToken } from "../api/preview.ts";
import { ErrorCode, errorMessage, NoteAPIError } from "../errors.ts";
import type { Session } from "../models.ts";
import { urlWithoutQuery, withoutUrlQueries } from "../utils/urls.ts";
import { untilAborted } from "../utils/wait.ts";
import { sessionBrowserCookies } from "./cookies.ts";
import { BrowserManager } from "./manager.ts";

export interface ShowPreviewOptions {
  /** `BrowserManager.logoutCount`, noted before the session was read. */
  readonly logoutCount: number;
  /** Gives up waiting for the page, which then goes on loading until the next preview. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Opens the preview URL and returns the response, or the message of the failure.
 *
 * The error of Playwright is not passed on: it quotes the URL with the preview token, and the log shows the causes.
 */
async function navigate(
  page: Page,
  session: Session,
  previewUrl: string,
  signal: AbortSignal | undefined,
): Promise<Response | string | null> {
  try {
    await page.context().addCookies(sessionBrowserCookies(session.cookies));
    // The next preview may have the page by now
    signal?.throwIfAborted();
    const response = await page.goto(previewUrl, { waitUntil: "domcontentloaded" });
    if (response?.ok()) await page.waitForLoadState("networkidle");
    return response;
  } catch (error) {
    if (error instanceof errors.TimeoutError) return `Preview page load timed out: ${urlWithoutQuery(previewUrl)}`;
    return `Browser navigation failed: ${withoutUrlQueries(errorMessage(error))}`;
  }
}

/**
 * Shows the preview of an article in the browser.
 *
 * The previews share one page, so a second call waits until the first has ended.
 *
 * @throws {NoteAPIError} If the token cannot be got, or the page answers with an HTTP error (`NOT_AUTHENTICATED` for
 *   401, otherwise `API_ERROR`), or `LOGIN_IN_PROGRESS` during a login, without waiting for it, or `NOT_AUTHENTICATED`
 *   if there was a logout before the page was shown
 * @throws {Error} If the navigation fails. The message holds the URL without its query, which is the preview token.
 */
export async function showPreview(
  session: Session,
  articleKey: string,
  { logoutCount, signal }: ShowPreviewOptions,
): Promise<void> {
  const manager = BrowserManager.getInstance();
  const previewUrl = buildPreviewUrl(articleKey, await getPreviewAccessToken(session, articleKey));

  manager.requireNoLogin();
  const result = await manager.navigationLock.run(async () => {
    const page = await untilAborted(manager.getPage({ logoutCount }), signal);
    return await untilAborted(navigate(page, session, previewUrl, signal), signal);
  }, signal);
  manager.requireNoLogoutSince(logoutCount);

  if (typeof result === "string") throw new Error(result);
  if (result === null) throw new Error(`Browser navigation got no response: ${urlWithoutQuery(previewUrl)}`);
  if (!result.ok()) {
    throw new NoteAPIError({
      code: result.status() === 401 ? ErrorCode.NOT_AUTHENTICATED : ErrorCode.API_ERROR,
      message: `プレビューのページを表示できませんでした（HTTP ${result.status()}）。記事キー: ${articleKey}`,
      details: { article_key: articleKey, status_code: result.status() },
    });
  }
}
