import { ErrorCode, NoteAPIError, withArticleKey } from "../errors.ts";
import { type Article, type ArticleInput, ArticleStatus, normalizeTag, type Session } from "../models.ts";
import { codePointLength } from "../utils/code_points.ts";
import { quoted } from "../utils/quoted.ts";
import { hasTableOfContents } from "../utils/table_of_contents.ts";
import { stripSpace } from "../utils/whitespace.ts";
import { withArticleLock } from "./article_lock.ts";
import { createDraft, getArticle } from "./articles.ts";
import { mayHaveTakenEffect, NoteAPIClient } from "./client.ts";
import { FAILED_EMBED_ADVICE, findUnregisteredEmbedUrls } from "./embeds.ts";
import { fetchDraftDetail, fetchNoteDetail } from "./note_ids.ts";
import { draftBody, draftTitle, isPaid, type NoteDetail, parseResponse, publishUpdateResponse } from "./responses.ts";

const OP_PUBLISH = "記事の公開";

type Tags = readonly string[];

/** An error whose message already tells about the article, so that the note of the other failures is not added. */
class ExplainedError extends NoteAPIError {}

/**
 * Writes the call that publishes the article, for the advice in an error.
 *
 * It carries the tags: note.com saves them only when publishing, so a call without them would publish the article
 * untagged (Issue #470).
 */
function publishCall(articleKey: string, tags: Tags): string {
  const tagsArgument = tags.length > 0 ? `, tags=[${tags.map(quoted).join(", ")}]` : "";
  return `note_publish_article(article_id='${articleKey}'${tagsArgument})`;
}

function unregisteredEmbedError(articleKey: string, urls: readonly string[], state: string, tags: Tags): NoteAPIError {
  return new ExplainedError({
    code: ErrorCode.API_ERROR,
    message:
      `note.com に登録されていない埋め込みがあるため公開しませんでした: ${urls.join(", ")}。` +
      `${state}${FAILED_EMBED_ADVICE}直した後に ${publishCall(articleKey, tags)} で公開してください。`,
    details: { article_key: articleKey, failed_embed_urls: urls },
  });
}

/**
 * Throws for a paid article: the publish request would not keep the price and the paid part.
 *
 * Both reads are checked, since the price is only in the one without draft=true, and the border of a paid part can be
 * in the draft edits alone.
 */
function requireNotPaid(article: NoteDetail, articleKey: string): void {
  if (!isPaid(article)) return;
  throw new ExplainedError({
    code: ErrorCode.INVALID_INPUT,
    message:
      `記事（${articleKey}）は有料の設定（価格か、有料部分の区切り）があるため、公開しませんでした。` +
      "このツールで公開すると、その設定を保てません。note.com のエディタで公開してください。",
    details: { article_key: articleKey },
  });
}

function unknownResultNote(articleKey: string, tags: Tags, wasPublished: boolean): string {
  const unknown = `記事（${articleKey}）が公開されたか分かりません。`;
  const publishAgain = `${publishCall(articleKey, tags)} で公開し直してください。`;
  // note_get_article cannot tell for an article published before: it returns the unpublished edits
  if (wasPublished) {
    return `${unknown}公開中の記事のページで内容を確かめ、変更が反映されていなければ ${publishAgain}`;
  }
  return (
    `${unknown}note_get_article('${articleKey}') で確かめてください。` +
    `ステータスが published なら公開済みです。draft なら ${publishAgain}`
  );
}

/** Builds the error for a request that was sent and may have published the article (Issue #470). */
function unknownPublishError(error: unknown, articleKey: string, tags: Tags, wasPublished: boolean): NoteAPIError {
  const noted = withArticleKey(error, articleKey, unknownResultNote(articleKey, tags, wasPublished));
  const { code, message, userMessage, details, cause } = noted;
  return new ExplainedError({ code, message, userMessage, details: { ...details, may_be_published: true }, cause });
}

/** Throws for a tag without a name, which would be sent as "#" (Issue #474). */
function requireTagNames(tags: Tags): void {
  const nameless = tags.filter((tag) => normalizeTag(tag) === "");
  if (nameless.length > 0) {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message:
        `名前のないタグがあります: ${nameless.map(quoted).join(", ")}。` +
        "何も送信していません。タグの名前を指定するか、そのタグを外してください。",
      details: { tags },
    });
  }
}

function createdDraftState(articleKey: string): string {
  return `下書き（${articleKey}）は作成済みで、未公開のまま残っています。`;
}

/**
 * Publishes the draft edits of an article. The caller holds its lock: what another tool saves after the draft is read
 * here would be replaced by the content that was read.
 *
 * @param state What the error for embeds that are not registered says about the article (Issue #457)
 */
async function publishDraft(session: Session, articleKey: string, tags: Tags, state: string): Promise<void> {
  const detail = await fetchDraftDetail(session, articleKey);
  requireNotPaid(detail, articleKey);
  const title = draftTitle(detail);
  const body = draftBody(detail);
  if (stripSpace(title) === "") {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message:
        `記事（${articleKey}）にタイトルがないため公開できません。` +
        "note_update_article でタイトルを保存してから公開してください。",
      details: { article_id: articleKey },
    });
  }
  const unregisteredUrls = findUnregisteredEmbedUrls(body, new Set(detail.embedded_contents.map(({ key }) => key)));
  if (unregisteredUrls.length > 0) throw unregisteredEmbedError(articleKey, unregisteredUrls, state, tags);

  const json = {
    name: title,
    free_body: body,
    body_length: codePointLength(body),
    status: ArticleStatus.PUBLISHED,
    index: hasTableOfContents(body),
    ...(tags.length > 0 ? { hashtags: tags.map((tag) => `#${normalizeTag(tag)}`) } : {}),
  };
  const wasPublished = detail.status === ArticleStatus.PUBLISHED;
  let response: unknown;
  let status: ArticleStatus;
  try {
    response = await new NoteAPIClient(session).put(`/v1/text_notes/${detail.id}`, json);
    status = parseResponse(publishUpdateResponse, response, OP_PUBLISH).data.status;
  } catch (error) {
    // A wrong "not published" would leave an article live that the user takes for a draft (Issue #470)
    if (!mayHaveTakenEffect(error, { doubtsEvery5xx: true })) throw error;
    throw unknownPublishError(error, articleKey, tags, wasPublished);
  }
  // The response is the article, which tells whether it went live (Issue #322)
  if (status !== ArticleStatus.PUBLISHED) {
    throw new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message: `記事（${articleKey}）を公開できませんでした。公開の応答の status が ${status} です。`,
      details: { article_id: articleKey, status, response },
    });
  }
}

async function readPublished(session: Session, articleKey: string): Promise<Article> {
  try {
    return await getArticle(session, articleKey);
  } catch (error) {
    throw withArticleKey(
      error,
      articleKey,
      `記事（${articleKey}）の公開は済んでいます。公開後の記事の読み直しに失敗しました。` +
        `note_get_article('${articleKey}') で確かめてください。`,
    );
  }
}

/**
 * Publishes an article as its draft is now, and reads it back.
 *
 * @param tags The tags to set; without any, none are sent
 * @throws NoteAPIError INVALID_INPUT if a tag has no name, before any request, or if the article has no title or is
 *   paid; API_ERROR if an embed is not registered (`details.failed_embed_urls`, Issue #457). Nothing is published then.
 *   After the request was sent, `details.may_be_published` is true if its result is unknown; if only reading back
 *   failed, the message says that the article is published (Issue #470).
 * @throws TransportError If reading the draft fails in transfer, or the publish request was not sent
 */
export async function publishArticle(session: Session, articleKey: string, tags: Tags = []): Promise<Article> {
  requireTagNames(tags);
  const article = await fetchNoteDetail(session, articleKey);
  requireNotPaid(article, articleKey);
  const state = `記事（${articleKey}）に保存した内容は変えていません。`;
  await withArticleLock(String(article.id), () => publishDraft(session, articleKey, tags, state));
  return await readPublished(session, articleKey);
}

/**
 * Creates an article as a draft, publishes it with the tags of the input (Issue #322), and reads it back.
 *
 * @throws NoteAPIError INVALID_INPUT, before any request, if it has no title or a tag has no name; as `createDraft`; or
 *   as `publishArticle`. Once the draft was created, every error has its key in `details.article_key` and in the
 *   message, and the draft is left.
 * @throws TransportError If the creation was not sent
 */
export async function publishNewArticle(session: Session, input: ArticleInput): Promise<Article> {
  const { title, tags = [] } = input;
  requireTagNames(tags);
  if (stripSpace(title) === "") {
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message: "タイトルが空の記事は公開できません。何も送信していません。タイトルを指定してください。",
      details: { title },
    });
  }
  const { id, key, failedEmbedUrls } = await createDraft(session, input);
  const state = createdDraftState(key);
  if (failedEmbedUrls.length > 0) throw unregisteredEmbedError(key, failedEmbedUrls, state, tags);
  try {
    await withArticleLock(id, () => publishDraft(session, key, tags, state));
  } catch (error) {
    if (error instanceof ExplainedError) throw error;
    throw withArticleKey(error, key, `${state}${publishCall(key, tags)} で公開し直すか、削除してください。`);
  }
  return await readPublished(session, key);
}
