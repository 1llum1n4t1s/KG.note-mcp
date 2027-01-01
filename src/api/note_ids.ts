import { ErrorCode, NoteAPIError } from "../errors.ts";
import { ArticleStatus, type Session } from "../models.ts";
import { NoteAPIClient } from "./client.ts";
import {
  type DraftDetail,
  draftDetailResponse,
  type NoteDetail,
  noteDetailResponse,
  parseResponse,
} from "./responses.ts";

const OP_GET_NOTE = "記事の取得";
const ARTICLE_KEY_PATTERN = /^n[a-z0-9]+$/;
const NUMERIC_ID_PATTERN = /^[0-9]+$/;
const EXAMPLE_KEY = "n1234567890ab";

/** Tells whether the ID is a numeric article ID (ASCII digits only), which `draft_save` and the uploads take. */
export function isNumericId(articleId: string): boolean {
  return NUMERIC_ID_PATTERN.test(articleId);
}

/** Tells whether the ID is an article key such as "n1234567890ab", which the endpoints that read an article take. */
export function isArticleKey(articleId: string): boolean {
  return ARTICLE_KEY_PATTERN.test(articleId);
}

/**
 * Throws unless the ID is an article key.
 *
 * @throws NoteAPIError INVALID_INPUT for a numeric ID (the key endpoints do not accept it, Issue #154) or another format
 */
export function requireArticleKey(articleId: string): void {
  if (isArticleKey(articleId)) return;
  const message = isNumericId(articleId)
    ? `Numeric article ID '${articleId}' is not supported. Please use the article key format (e.g., '${EXAMPLE_KEY}'). ` +
      "You can get the article key from note_create_draft or note_list_articles."
    : `Invalid article ID format: '${articleId}'. Use the article key format (e.g., '${EXAMPLE_KEY}').`;
  throw new NoteAPIError({ code: ErrorCode.INVALID_INPUT, message, details: { article_id: articleId } });
}

/** note.com returns the status "deleted" for a deleted article instead of HTTP 404 (Issue #209). */
function requireNotDeleted(detail: NoteDetail, articleKey: string): void {
  if (detail.status === ArticleStatus.DELETED) {
    throw new NoteAPIError({
      code: ErrorCode.ARTICLE_NOT_FOUND,
      message: "Article has been deleted (status='deleted')",
      details: { article_key: articleKey },
    });
  }
}

async function getNote(session: Session, articleKey: string, params?: Readonly<Record<string, string>>) {
  requireArticleKey(articleKey);
  return await new NoteAPIClient(session).get(`/v3/notes/${articleKey}`, params);
}

/**
 * Reads an article with GET /v3/notes/{key}.
 *
 * @throws NoteAPIError INVALID_INPUT if the ID is not a key, ARTICLE_NOT_FOUND if the article is deleted, API_ERROR if
 *   the response has another shape
 */
export async function fetchNoteDetail(session: Session, articleKey: string): Promise<NoteDetail> {
  const detail = parseResponse(noteDetailResponse, await getNote(session, articleKey), OP_GET_NOTE).data;
  requireNotDeleted(detail, articleKey);
  return detail;
}

/**
 * Reads what publishing would publish with GET /v3/notes/{key}?draft=true.
 *
 * The title, the body and the registered embeds come from one response, so the embeds are those of the body that is
 * published (Issue #457).
 *
 * @throws NoteAPIError As `fetchNoteDetail`, and API_ERROR if the response has no `embedded_contents`
 */
export async function fetchDraftDetail(session: Session, articleKey: string): Promise<DraftDetail> {
  const response = await getNote(session, articleKey, { draft: "true" });
  const detail = parseResponse(draftDetailResponse, response, OP_GET_NOTE).data;
  requireNotDeleted(detail, articleKey);
  return detail;
}

/**
 * Returns the numeric ID of an article given by a numeric ID, without a request, or by its key.
 *
 * @throws NoteAPIError INVALID_INPUT for any other format, or as `fetchNoteDetail`
 */
export async function resolveNumericId(session: Session, articleId: string): Promise<string> {
  if (isNumericId(articleId)) return articleId;
  return String((await fetchNoteDetail(session, articleId)).id);
}
