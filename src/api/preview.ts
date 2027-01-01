import { ErrorCode, NoteAPIError } from "../errors.ts";
import { type HttpResponse, sendRequest } from "../http.ts";
import { getLogger } from "../logger.ts";
import type { Session } from "../models.ts";
import { firstCodePoints } from "../utils/code_points.ts";
import { cookieHeader, NoteAPIClient, USER_AGENT } from "./client.ts";
import { requireArticleKey } from "./note_ids.ts";
import { accessTokenResponse, parseResponse } from "./responses.ts";

const logger = getLogger("api/preview");

const AUTH_ERROR_STATUSES: ReadonlySet<number> = new Set([401, 403]);
const TRANSIENT_ERROR_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
const TRANSIENT_RETRY_DELAYS_MS = [500, 1000, 2000] as const;
const QUOTED_LENGTH = 500;

/**
 * Gets the token with which the preview of an article can be read.
 *
 * @throws {NoteAPIError} `INVALID_INPUT` if the key is none, before any request, or if the request fails
 */
export async function getPreviewAccessToken(session: Session, articleKey: string): Promise<string> {
  requireArticleKey(articleKey);
  const response = await new NoteAPIClient(session).post(`/v2/notes/${articleKey}/access_tokens`, {
    json: { key: articleKey },
  });
  return parseResponse(accessTokenResponse, response, "プレビュー用トークンの取得").data.preview_access_token;
}

/** Returns the URL of the preview, which shows the article to anyone who has it. */
export function buildPreviewUrl(articleKey: string, previewAccessToken: string): string {
  return `https://note.com/preview/${articleKey}?prev_access_key=${previewAccessToken}`;
}

/**
 * Gets the HTML of the preview of an article.
 *
 * With a new token each time, it asks once more after HTTP 401 or 403, and up to three times, waiting longer each time,
 * after HTTP 502, 503 or 504.
 *
 * @throws {NoteAPIError} If the token or the page cannot be got
 */
export async function getPreviewHtml(session: Session, articleKey: string): Promise<string> {
  const headers = { Cookie: cookieHeader(session.cookies), "User-Agent": USER_AGENT };
  let authRetryUsed = false;
  let transientRetryCount = 0;
  let response: HttpResponse;
  while (true) {
    const url = buildPreviewUrl(articleKey, await getPreviewAccessToken(session, articleKey));
    response = await sendRequest(url, { headers, followRedirects: true });
    if (response.ok) return response.text;

    const { status } = response;
    if (AUTH_ERROR_STATUSES.has(status) && !authRetryUsed) {
      logger.warning(`Preview HTML fetch got auth error ${status}, retrying with fresh token`);
      authRetryUsed = true;
      continue;
    }
    const delayMs = TRANSIENT_RETRY_DELAYS_MS[transientRetryCount];
    if (!TRANSIENT_ERROR_STATUSES.has(status) || delayMs === undefined) break;
    transientRetryCount++;
    const attempt = `${transientRetryCount}/${TRANSIENT_RETRY_DELAYS_MS.length}`;
    logger.warning(`Preview HTML fetch got transient error ${status}, retrying in ${delayMs / 1000}s (${attempt})`);
    await Bun.sleep(delayMs);
  }

  throw new NoteAPIError({
    code: response.status === 401 ? ErrorCode.NOT_AUTHENTICATED : ErrorCode.API_ERROR,
    message: `Failed to fetch preview HTML. Status: ${response.status}`,
    details: {
      article_key: articleKey,
      status_code: response.status,
      response_text: firstCodePoints(response.text, QUOTED_LENGTH) || "(empty)",
      auth_retry_used: authRetryUsed,
      transient_retry_count: transientRetryCount,
    },
  });
}
