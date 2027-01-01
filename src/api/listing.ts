import { ErrorCode, NoteAPIError } from "../errors.ts";
import type { ArticleListResult, ArticleStatus, Session } from "../models.ts";
import { untilAborted } from "../utils/wait.ts";
import { NoteAPIClient } from "./client.ts";
import { articleFromListItem, type NoteListItem, noteListResponse, parseResponse } from "./responses.ts";

/** How many pages are read before the list is given up as one that never reports its last page. */
export const NOTE_LIST_MAX_PAGES = 100;

/** The largest number of articles `listArticles` returns at once. */
export const LIST_ARTICLES_MAX_LIMIT = 10;

/**
 * Reads the list of the user's articles to the page marked last, in note.com's order.
 *
 * It mixes drafts and published articles, and no parameter for the status is sent: note.com returned the same list for
 * each of them (Issue #465). The callers select by the status of each article.
 *
 * An article is returned once, also if the order changes between two pages and it is on both.
 *
 * @param unfinishedNote What the error for a list that cannot be read to its end says besides
 * @param signal Stops the reading; its reason is thrown
 * @throws NoteAPIError If a request fails, an article has no id or key, a page is empty but not marked last, or there
 *   are more than `NOTE_LIST_MAX_PAGES` pages (Issue #307)
 */
export async function fetchAllNotes(
  session: Session,
  unfinishedNote = "",
  signal?: AbortSignal,
): Promise<NoteListItem[]> {
  const client = new NoteAPIClient(session);
  const notes = new Map<string, NoteListItem>();
  const unfinished = (reason: string, details: Record<string, number>): NoteAPIError =>
    new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message: `記事の一覧${reason}ため、すべての記事を読めません。${unfinishedNote}`,
      details: { ...details, listed_count: notes.size },
    });
  for (let page = 1; page <= NOTE_LIST_MAX_PAGES; page++) {
    const response = await untilAborted(client.get("/v2/note_list/contents", { page: String(page) }), signal);
    const { data } = parseResponse(noteListResponse, response, "記事の一覧の取得");
    for (const note of data.notes) if (!notes.has(note.key)) notes.set(note.key, note);
    if (data.isLastPage) return [...notes.values()];
    if (data.notes.length === 0) {
      throw unfinished(`の${page}ページ目が空なのに最後のページではない`, { page });
    }
  }
  throw unfinished(`が${NOTE_LIST_MAX_PAGES}ページを超えた`, { max_pages: NOTE_LIST_MAX_PAGES });
}

/** Which articles `listArticles` returns. */
export interface ListArticlesOptions {
  /** Every status if it is not given. */
  readonly status?: ArticleStatus | undefined;
  /** Starts at 1, in pages of `limit` articles. */
  readonly page?: number;
  /** 1 to `LIST_ARTICLES_MAX_LIMIT`. */
  readonly limit?: number;
}

/**
 * Lists the user's articles.
 *
 * The pages are cut from the whole list after selecting by the status. note.com's own pages hold another number of
 * articles and every status, so cutting each of them would drop articles (Issue #465).
 *
 * @throws NoteAPIError INVALID_INPUT, before any request, for a page or limit out of range, or as `fetchAllNotes`
 */
export async function listArticles(
  session: Session,
  { status, page = 1, limit = 10 }: ListArticlesOptions = {},
): Promise<ArticleListResult> {
  if (page < 1) {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message: `page は 1 以上を指定してください: ${page}`,
      details: { page },
    });
  }
  if (limit < 1 || limit > LIST_ARTICLES_MAX_LIMIT) {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message: `limit は 1 から ${LIST_ARTICLES_MAX_LIMIT} までを指定してください: ${limit}`,
      details: { limit },
    });
  }
  const notes = await fetchAllNotes(session);
  const matching = notes.filter((note) => status === undefined || note.status === status);
  const end = page * limit;
  return {
    articles: matching.slice(end - limit, end).map(articleFromListItem),
    total: matching.length,
    page,
    hasMore: end < matching.length,
  };
}
