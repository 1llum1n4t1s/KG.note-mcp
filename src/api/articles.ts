import { z } from "zod";
import { ErrorCode, NoteAPIError, withArticleKey, withDraftMayExist } from "../errors.ts";
import { type Article, type ArticleInput, ArticleStatus, createArticle, type Session } from "../models.ts";
import { codePointLength } from "../utils/code_points.ts";
import { htmlToMarkdown } from "../utils/html_to_markdown.ts";
import { markdownToHtml } from "../utils/markdown_to_html.ts";
import { hasTableOfContents } from "../utils/table_of_contents.ts";
import { withArticleLock } from "./article_lock.ts";
import { mayHaveTakenEffect, NoteAPIClient } from "./client.ts";
import { findEmbedFigures } from "./embed_urls.ts";
import { type EmbedResolution, resolveEmbedKeys } from "./embeds.ts";
import { fetchNoteDetail, isArticleKey, isNumericId, resolveNumericId } from "./note_ids.ts";
import {
  articleFromCreated,
  articleFromDetail,
  type CreateNote,
  createNoteResponse,
  parseResponse,
  requireResultTrue,
} from "./responses.ts";

const OP_CREATE_NOTE = "記事の作成";

const responseWithKey = z.object({ data: z.object({ key: z.string().min(1) }) });

/**
 * Saves the title and the body of a draft. Neither this request nor the creation carries tags: note.com saves none on a
 * draft and still answers that it succeeded (Issue #324).
 */
async function saveDraft(session: Session, numericId: string, title: string, html: string): Promise<void> {
  const response = await new NoteAPIClient(session).post(
    `/v1/text_notes/draft_save?id=${numericId}&is_temp_saved=true`,
    {
      json: {
        name: title,
        index: hasTableOfContents(html),
        is_lead_form: false,
        body: html,
        body_length: codePointLength(html),
      },
    },
  );
  requireResultTrue(response, "下書きの保存");
}

/** Builds the article that was saved: note.com does not return it (Issue #155). */
function savedDraft(articleId: string, numericId: string, title: string, body: string): Article {
  const key = isArticleKey(articleId) ? articleId : "";
  return createArticle({ id: numericId, key, title, body, status: ArticleStatus.DRAFT });
}

/**
 * Reads an article with its body as HTML.
 *
 * @throws NoteAPIError As `fetchNoteDetail`
 */
export async function getArticleRawHtml(session: Session, articleKey: string): Promise<Article> {
  return articleFromDetail(await fetchNoteDetail(session, articleKey));
}

/**
 * Saves a body that is HTML.
 *
 * It does not take the article's lock: `appendUploadedFigure` holds it from reading the body until this save ends.
 *
 * @param articleId The key or the numeric ID
 */
export async function updateArticleRawHtml(
  session: Session,
  articleId: string,
  title: string,
  html: string,
): Promise<Article> {
  const numericId = await resolveNumericId(session, articleId);
  await saveDraft(session, numericId, title, html);
  return savedDraft(articleId, numericId, title, html);
}

/** What the error says about an uploaded file that is not in the body. */
export interface UploadWords {
  /** What was uploaded, such as "ファイル". */
  readonly uploaded: string;
  /** What the figure is in the body, such as "添付". */
  readonly added: string;
  /** What uploading again would cause. */
  readonly again: string;
}

function unsavedUploadNote(articleKey: string, figure: string, { uploaded, added, again }: UploadWords): string {
  return (
    `${uploaded}はアップロード済みですが、記事（${articleKey}）の本文に${added}を保存できていない可能性があります。` +
    `note_get_article(article_id='${articleKey}') で本文を確認し、次の行が無ければ、` +
    `前後に空行を置いて本文に足し、note_update_article で保存してください（${again}）。\n` +
    htmlToMarkdown(figure)
  );
}

/**
 * Saves the figure of an uploaded file at the end of the body of an article's draft.
 *
 * The article is read again after the upload, with its lock held until the save ends, so that what another tool saved
 * during the upload is kept. Nothing is tried again.
 *
 * @param article The article as read before the upload
 * @throws NoteAPIError If reading or saving fails, with the key in `details.article_key`. Its message has the line of
 *   Markdown that puts the figure in the body.
 */
export async function appendUploadedFigure(
  session: Session,
  article: Article,
  figure: string,
  words: UploadWords,
): Promise<void> {
  try {
    await withArticleLock(article.id, async () => {
      const { title, body } = await getArticleRawHtml(session, article.key);
      await updateArticleRawHtml(session, article.id, title, body + figure);
    });
  } catch (error) {
    throw withArticleKey(error, article.key, unsavedUploadNote(article.key, figure, words));
  }
}

/** Tells about the draft left by a failure. Whether its body was saved is unknown after a timeout (Issue #338). */
function leftDraftNote(step: string, articleKey: string): string {
  return (
    `${step}に失敗しました。下書き（${articleKey}）は作成済みで、本文は保存されていない可能性があります。` +
    `note_update_article(article_id='${articleKey}', ...) で本文を保存し直すか、` +
    `note_delete_draft(article_key='${articleKey}') で削除してください。`
  );
}

function unknownDraftNote(title: string): string {
  return (
    "下書きが作成されたか分かりません。" +
    `note_list_articles(status='draft') で「${title}」の下書きを確かめ、` +
    "あれば note_update_article で本文を保存するか、note_delete_draft で削除してください。"
  );
}

function createdDraftNote(articleKey: string): string {
  return (
    `下書き（${articleKey}）は作成済みの可能性があり、本文は保存していません。` +
    `note_update_article(article_id='${articleKey}', ...) で本文を保存するか、` +
    `note_delete_draft(article_key='${articleKey}') で削除してください。`
  );
}

/**
 * Creates an article without a body: the creation would clean the HTML of one.
 *
 * A failure after which note.com may have created the draft tells how to find it (Issue #340): creating it again would
 * leave two. Every HTTP 5xx counts as one, also with a reason (Issue #410).
 */
async function createNote(session: Session, title: string): Promise<CreateNote> {
  const json = { name: title, index: false, is_lead_form: false };
  let response: unknown;
  try {
    response = await new NoteAPIClient(session).post("/v1/text_notes", { json });
    return parseResponse(createNoteResponse, response, OP_CREATE_NOTE).data;
  } catch (error) {
    if (!mayHaveTakenEffect(error, { doubtsEvery5xx: true })) throw error;
    const key = responseWithKey.safeParse(response).data?.data.key;
    throw key === undefined
      ? withDraftMayExist(error, unknownDraftNote(title))
      : withArticleKey(error, key, createdDraftNote(key));
  }
}

/**
 * Creates a draft from Markdown: the article, then the keys of its embeds, then its body.
 *
 * The tags of the input are not sent; they are set by publishing.
 *
 * @returns The draft without its body. `failedEmbedUrls` has the embeds that could not be registered.
 * @throws NoteAPIError If a request fails. After the draft was created its key is in `details.article_key` and in the
 *   message, and the draft is not deleted; if it may have been created, `details.draft_may_exist` is true.
 * @throws TransportError If the creation was not sent
 */
export async function createDraft(session: Session, { title, body }: ArticleInput): Promise<Article> {
  const html = markdownToHtml(body);
  const created = await createNote(session, title);
  const { key } = created;
  let resolution: EmbedResolution;
  try {
    resolution = await resolveEmbedKeys(session, html, key);
  } catch (error) {
    throw withArticleKey(error, key, leftDraftNote("埋め込みのキーの取得", key));
  }
  try {
    await saveDraft(session, String(created.id), title, resolution.html);
  } catch (error) {
    throw withArticleKey(error, key, leftDraftNote("本文の保存", key));
  }
  return { ...articleFromCreated(created), failedEmbedUrls: resolution.failedUrls };
}

/**
 * Replaces the title and the body of an article's draft.
 *
 * A failed save is thrown as it is, also if it may have taken effect: saving the same again does no harm.
 *
 * The save waits until an insertion into the same article, or its publishing, ends. The tags of the input are not sent.
 *
 * @param articleId The key, or the numeric ID if the body has no embed
 * @returns The article as saved. `failedEmbedUrls` has the embeds that could not be registered.
 * @throws NoteAPIError INVALID_INPUT, before any request, for a numeric ID with embeds, whose keys are registered for an
 *   article key; or if a request fails
 */
export async function updateArticle(
  session: Session,
  articleId: string,
  { title, body }: ArticleInput,
): Promise<Article> {
  const html = markdownToHtml(body);
  if (isNumericId(articleId) && findEmbedFigures(html).length > 0) {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message:
        `数字の ID（${articleId}）では、埋め込みを含む本文を更新できません。` +
        "埋め込みの登録に記事キーが必要なためです。" +
        "記事キー（例: n1234567890ab）を指定してください。記事キーは note_list_articles で確認できます。",
      details: { article_id: articleId },
    });
  }
  const numericId = await resolveNumericId(session, articleId);
  const resolution = await resolveEmbedKeys(session, html, articleId);
  await withArticleLock(numericId, () => saveDraft(session, numericId, title, resolution.html));
  return { ...savedDraft(articleId, numericId, title, resolution.html), failedEmbedUrls: resolution.failedUrls };
}

/**
 * Reads an article with its body as Markdown.
 *
 * For a published article with draft edits these are the title and the body of the edits, which publishing would
 * publish.
 *
 * @throws NoteAPIError As `fetchNoteDetail`
 */
export async function getArticle(session: Session, articleKey: string): Promise<Article> {
  const article = await getArticleRawHtml(session, articleKey);
  return { ...article, body: htmlToMarkdown(article.body) };
}
