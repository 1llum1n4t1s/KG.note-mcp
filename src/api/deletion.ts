import {
  ErrorCode,
  type ErrorDetails,
  errorMessage,
  errorTypeName,
  NoteAPIError,
  TransportError,
  withArticleKey,
} from "../errors.ts";
import { getLogger } from "../logger.ts";
import {
  ArticleStatus,
  type ArticleSummary,
  type BulkDeletePreview,
  type BulkDeleteResult,
  DELETE_ERROR_PUBLISHED_ARTICLE,
  type DeletePreview,
  type DeleteResult,
  deleteErrorNotDraft,
  type FailedArticle,
  type KeptArticle,
  type Session,
} from "../models.ts";
import { untilAborted } from "../utils/wait.ts";
import { withArticleLock } from "./article_lock.ts";
import { mayHaveTakenEffect, NoteAPIClient } from "./client.ts";
import { fetchAllNotes } from "./listing.ts";
import { fetchNoteDetail } from "./note_ids.ts";
import { articleFromDetail, listItemTitle, requireResultTrue } from "./responses.ts";

const logger = getLogger("api/deletion");

/** How many articles the preview of a bulk deletion names. */
export const DELETE_ALL_DRAFTS_PREVIEW_LIMIT = 10;

const NOTHING_TO_DELETE = "削除対象の下書きがありません。";

async function deleteNote(client: NoteAPIClient, articleKey: string): Promise<void> {
  requireResultTrue(await client.delete(`/v1/notes/n/${articleKey}`), "下書きの削除");
}

/** Reads a draft; note.com's DELETE does not refuse the other articles, so they are refused here (Issue #465). */
async function readDraft(session: Session, articleKey: string) {
  const article = articleFromDetail(await fetchNoteDetail(session, articleKey));
  const { status } = article;
  if (status === ArticleStatus.DRAFT) return article;
  throw new NoteAPIError({
    code: ErrorCode.API_ERROR,
    message: status === ArticleStatus.PUBLISHED ? DELETE_ERROR_PUBLISHED_ARTICLE : deleteErrorNotDraft(status),
    details: { article_key: articleKey, status },
  });
}

/**
 * Returns what `deleteDraft` would delete, and deletes nothing.
 *
 * @throws NoteAPIError If the article is no draft, or cannot be read
 */
export async function previewDraftDeletion(session: Session, articleKey: string): Promise<DeletePreview> {
  const { id, key, title, status } = await readDraft(session, articleKey);
  return {
    articleId: id,
    articleKey: key,
    articleTitle: title,
    status,
    message: `下書き記事「${title}」を削除しますか？confirm=True を指定して再度呼び出してください。`,
  };
}

/**
 * Deletes a draft, which is read again right before: it may have been published since the first reading.
 *
 * Only what this process does with the article is kept out until the deletion ends; it can still be published elsewhere
 * between the reading and the deletion.
 *
 * @throws NoteAPIError If the article is no draft, cannot be read, or note.com refuses. If it is not known whether the
 *   draft was deleted, `details.article_key` is set and the message tells how to check.
 * @throws TransportError If reading fails in transfer, or the deletion was not sent
 */
export async function deleteDraft(session: Session, articleKey: string): Promise<DeleteResult> {
  const { id } = await readDraft(session, articleKey);
  return await withArticleLock(id, async () => {
    const { key, title } = await readDraft(session, articleKey);
    try {
      await deleteNote(new NoteAPIClient(session), articleKey);
    } catch (error) {
      if (!mayHaveTakenEffect(error)) throw error;
      throw withArticleKey(
        error,
        articleKey,
        `下書き（${articleKey}）が削除されたか分かりません。` +
          `note_get_article(article_id='${articleKey}') で確かめ、残っていれば削除し直してください。`,
      );
    }
    return {
      success: true,
      articleId: id,
      articleKey: key,
      articleTitle: title,
      message: `下書き記事「${title}」(${key})を削除しました。`,
    };
  });
}

async function listDrafts(session: Session, signal?: AbortSignal): Promise<ArticleSummary[]> {
  const unfinishedNote = "削除は行っていません。note_delete_draft で個別に削除してください。";
  const notes = await fetchAllNotes(session, unfinishedNote, signal);
  return notes
    .filter(({ status }) => status === ArticleStatus.DRAFT)
    .map((note) => ({ articleId: String(note.id), articleKey: note.key, title: listItemTitle(note) }));
}

/**
 * Returns what `deleteAllDrafts` would delete, and deletes nothing.
 *
 * @throws NoteAPIError If the list of the articles cannot be read to its end
 */
export async function previewAllDraftsDeletion(session: Session): Promise<BulkDeletePreview> {
  const drafts = await listDrafts(session);
  return {
    totalCount: drafts.length,
    articles: drafts.slice(0, DELETE_ALL_DRAFTS_PREVIEW_LIMIT),
    message:
      drafts.length === 0
        ? NOTHING_TO_DELETE
        : `${drafts.length}件の下書き記事を削除しますか？公開済みの記事は対象外です。` +
          "confirm=True を指定して再度呼び出してください。",
  };
}

interface Failure {
  readonly article: FailedArticle;
  /** The error in the words that may be logged. */
  readonly loggedError: string;
}

interface BulkProgress {
  readonly total: number;
  readonly deleted: readonly ArticleSummary[];
  readonly failures: readonly Failure[];
  readonly kept: readonly KeptArticle[];
}

/** The draft whose turn it is. */
interface Attempt {
  readonly draft: ArticleSummary;
  /** Whether its deletion was requested. Until then it is only read. */
  readonly deletionRequested: boolean;
}

function resultMessage({ total, deleted, failures, kept }: BulkProgress): string {
  if (total === 0) return NOTHING_TO_DELETE;
  const done = `${deleted.length}件の下書き記事を削除しました。`;
  return [
    deleted.length === total ? done : `${total}件中${done}`,
    failures.length > 0 ? `${failures.length}件の削除に失敗しました。` : "",
    kept.length > 0 ? `${kept.length}件は下書きではなくなっていたため、削除せずに残しました。` : "",
  ].join("");
}

function titleLines(heading: string, articles: readonly ArticleSummary[]): readonly string[] {
  if (articles.length === 0) return [];
  return ["", heading, ...articles.map(({ title, articleKey }) => `  - ${title} (キー: ${articleKey})`)];
}

/** Lists what was done with each draft below a summary. */
function report(
  summary: string,
  { deleted, failures, kept }: BulkProgress,
  reasonOf: (failure: Failure) => string,
): string {
  return [
    summary,
    ...titleLines("削除成功:", deleted),
    ...titleLines("下書きではなくなっていたため残した記事:", kept),
    ...(failures.length > 0 ? ["", "削除失敗:"] : []),
    ...failures.map((failure) => `  - ${failure.article.title}: ${reasonOf(failure)}`),
  ].join("\n");
}

/** Why a bulk deletion stopped. */
interface Stop {
  readonly error: unknown;
  /** The reason in the words that may be logged. */
  readonly message: string;
  /** The reason in the words for the user. */
  readonly userMessage: string;
  readonly details: ErrorDetails;
  /** The draft that the reason tells about, which does not count as one that is left. */
  readonly interrupted?: ArticleSummary;
}

/** Builds the error that tells what was deleted before the deletion stopped (Issue #374). */
function stoppedError({ error, interrupted, ...reason }: Stop, progress: BulkProgress): NoteAPIError {
  const { total, deleted, failures, kept } = progress;
  const remaining = total - deleted.length - failures.length - kept.length - (interrupted === undefined ? 0 : 1);
  const rest = remaining > 0 ? `${remaining}件は削除していません。` : "";
  return new NoteAPIError({
    code: ErrorCode.API_ERROR,
    message: report(reason.message + rest, progress, ({ loggedError }) => loggedError),
    userMessage: report(reason.userMessage + rest, progress, ({ article }) => article.error),
    details: {
      ...reason.details,
      total_count: total,
      ...(interrupted && { interrupted_article_key: interrupted.articleKey }),
      deleted_article_keys: deleted.map(({ articleKey }) => articleKey),
      failed_articles: failures.map(({ article }) => ({
        article_key: article.articleKey,
        title: article.title,
        error: article.error,
      })),
      kept_articles: kept.map(({ articleKey, title, status }) => ({ article_key: articleKey, title, status })),
      remaining_count: remaining,
    },
    cause: error,
  });
}

function interruptedError(error: unknown, { draft, deletionRequested }: Attempt, progress: BulkProgress): NoteAPIError {
  const notSent = error instanceof TransportError && error.notSent;
  const failure = deletionRequested
    ? notSent
      ? "削除を送れなかった"
      : "削除中に失敗した"
    : "状態を確かめられなかった";
  const outcome = deletionRequested && !notSent ? "削除されたか分かりません" : "削除していません";
  const stopped =
    `下書き${progress.total}件のうち「${draft.title}」(${draft.articleKey})の${failure}ため中断しました。` +
    `この下書きは${outcome}。`;
  const stop = { error, interrupted: draft };
  if (error instanceof NoteAPIError) {
    const { message, userMessage, details } = error;
    return stoppedError(
      { ...stop, message: `${message} ${stopped}`, userMessage: `${userMessage} ${stopped}`, details },
      progress,
    );
  }
  const causeType = errorTypeName(error);
  const message = `${causeType}: ${errorMessage(error)}。${stopped}`;
  return stoppedError({ ...stop, message, userMessage: message, details: { cause_type: causeType } }, progress);
}

function cancelledError(error: unknown, progress: BulkProgress): NoteAPIError {
  const message = `呼び出しの取り消しかサーバーの終了のため、下書き${progress.total}件の削除を中断しました。`;
  return stoppedError(
    { error, message, userMessage: message, details: { cause_type: errorTypeName(error) } },
    progress,
  );
}

/**
 * Deletes every draft of the user, one after another. Each is read right before, as `deleteDraft` does.
 *
 * An article that is no draft any more is in `keptArticles`, and a draft that note.com refuses to show or delete in
 * `failedArticles`; the deletion goes on. A failure in transfer, and an answer that does not tell whether the draft was
 * deleted, stop it: the next requests are likely to fail in the same way (Issue #374).
 *
 * If it is cancelled while the last draft is deleted, the result is also logged, since no client gets it.
 *
 * @param signal Stops the deletion before the next draft. A deletion that was sent is waited for.
 * @throws NoteAPIError Before anything is deleted, if the list of the articles cannot be read to its end. If the
 *   deletion is stopped, its message and details tell what was deleted, and the draft that may be deleted or not.
 * @throws The reason of the signal, if it is aborted before the list is read
 */
export async function deleteAllDrafts(session: Session, signal?: AbortSignal): Promise<BulkDeleteResult> {
  const drafts = await listDrafts(session, signal);
  const deleted: ArticleSummary[] = [];
  const failures: Failure[] = [];
  const kept: KeptArticle[] = [];
  const progress = { total: drafts.length, deleted, failures, kept };
  const client = new NoteAPIClient(session);
  for (const draft of drafts) {
    const attempt = { draft, deletionRequested: false };
    try {
      await withArticleLock(draft.articleId, async () => {
        signal?.throwIfAborted();
        const { status } = articleFromDetail(await untilAborted(fetchNoteDetail(session, draft.articleKey), signal));
        if (status !== ArticleStatus.DRAFT) {
          kept.push({ ...draft, status });
          return;
        }
        signal?.throwIfAborted();
        attempt.deletionRequested = true;
        await deleteNote(client, draft.articleKey);
        deleted.push(draft);
      });
    } catch (error) {
      if (signal?.aborted && !attempt.deletionRequested) throw cancelledError(signal.reason, progress);
      const unknown = attempt.deletionRequested && mayHaveTakenEffect(error);
      if (unknown || !(error instanceof NoteAPIError)) throw interruptedError(error, attempt, progress);
      failures.push({ article: { ...draft, error: error.userMessage }, loggedError: error.message });
    }
  }
  const message = resultMessage(progress);
  if (signal?.aborted) logger.warning(report(message, progress, ({ loggedError }) => loggedError));
  return {
    success: failures.length === 0,
    totalCount: drafts.length,
    deletedCount: deleted.length,
    failedCount: failures.length,
    deletedArticles: deleted,
    failedArticles: failures.map(({ article }) => article),
    keptArticles: kept,
    message,
  };
}
