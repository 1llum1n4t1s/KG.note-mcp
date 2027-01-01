import { basename } from "node:path";
import { z } from "zod";
import { createDraft, updateArticle } from "../api/articles.ts";
import { mayHaveTakenEffect } from "../api/client.ts";
import { uploadBodyImage, uploadEyecatchImage } from "../api/images.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ErrorCode, NoteAPIError, withArticleKey } from "../errors.ts";
import type { Article, Session } from "../models.ts";
import { ADDS } from "../tool_annotations.ts";
import { type ParsedArticle, replaceLocalImagePath } from "../utils/file_parser.ts";
import { isMissing } from "../utils/files.ts";
import { quoted } from "../utils/quoted.ts";
import { flag } from "./arguments.ts";
import { failedEmbedLines } from "./failed_embeds.ts";
import { readMarkdownFile } from "./markdown_file.ts";
import type { ToolServer } from "./tool_server.ts";

/**
 * Builds the error for a failure after the draft was created (Issue #316).
 *
 * The draft is not deleted: deleting can fail too, so the caller decides.
 */
function leftDraftError(
  error: unknown,
  { id, key }: Article,
  step: string,
  body: "saved" | "not saved" | "maybe saved",
): NoteAPIError {
  const deletion = `note_delete_draft(article_key=${quoted(key)})`;
  const left = body === "maybe saved" ? "残っている可能性があります" : "残っています";
  const state =
    body === "saved"
      ? `本文は保存済みです。アイキャッチは${mayHaveTakenEffect(error) ? "設定された可能性があります。" : " "}note_upload_eyecatch(note_id=${quoted(id)}) で設定し直すか、${deletion} で削除してください。`
      : `本文の画像はローカルのパスのまま${left}。${deletion} で削除してから作り直してください。`;
  return withArticleKey(error, key, `${step}に失敗しました。下書き（${key}）は作成済みで、${state}`);
}

/** Uploads the images of the body. An image that is refused is left as it is, and its reason added to the failures. */
async function uploadImages(
  session: Session,
  draft: Article,
  { body, localImages }: ParsedArticle,
): Promise<{ readonly body: string; readonly uploaded: number; readonly failures: readonly string[] }> {
  let updated = body;
  let uploaded = 0;
  const failures: string[] = [];
  for (const { markdownPath, absolutePath } of localImages) {
    if (isMissing(absolutePath)) {
      failures.push(`${markdownPath}: ファイルが見つかりません`);
      continue;
    }
    try {
      const { url } = await uploadBodyImage(session, absolutePath);
      updated = replaceLocalImagePath(updated, markdownPath, url);
      uploaded++;
    } catch (error) {
      if (!(error instanceof NoteAPIError)) {
        // Not specific to this image, such as a timeout
        throw leftDraftError(error, draft, `本文の画像（${markdownPath}）のアップロード`, "not saved");
      }
      failures.push(`${markdownPath}: ${error.userMessage}`);
    }
  }
  return { body: updated, uploaded, failures };
}

/** Saves the body with the URLs of the images and returns the embeds that got no key, which were looked up again. */
async function saveBody(session: Session, draft: Article, title: string, body: string): Promise<readonly string[]> {
  try {
    return (await updateArticle(session, draft.key, { title, body })).failedEmbedUrls;
  } catch (error) {
    const saved = mayHaveTakenEffect(error) ? "maybe saved" : "not saved";
    throw leftDraftError(error, draft, "画像の URL を入れた本文の保存", saved);
  }
}

/** Uploads the eyecatch and returns why it failed, or null if it did not. */
async function uploadEyecatch(session: Session, draft: Article, path: string): Promise<string | null> {
  if (isMissing(path)) return `ファイルが見つかりません: ${path}`;
  try {
    await uploadEyecatchImage(session, path, draft.id);
    return null;
  } catch (error) {
    if (error instanceof NoteAPIError) {
      // A file that is not accepted is found before anything is sent
      const maySet = error.code !== ErrorCode.INVALID_INPUT && mayHaveTakenEffect(error);
      return `${basename(path)}: ${error.userMessage}${maySet ? "（設定された可能性があります）" : ""}`;
    }
    throw leftDraftError(error, draft, `アイキャッチ画像（${basename(path)}）のアップロード`, "saved");
  }
}

async function createFromFile(session: Session, filePath: string, uploadsImages: boolean): Promise<string> {
  const parsed = readMarkdownFile(filePath);
  // Without the tags of the front matter, which note_publish_article sets from the same file (Issue #324)
  const draft = await createDraft(session, { title: parsed.title, body: parsed.body });
  const lines = [
    "✅ 下書きを作成しました",
    `   タイトル: ${draft.title}`,
    `   記事ID: ${draft.id}`,
    `   記事キー: ${draft.key}`,
  ];
  if (parsed.tags.length > 0) {
    lines.push(
      `   タグ: ${parsed.tags.join(", ")}（下書きには保存されません。` +
        "note_publish_article で article_id と file_path を渡すと、公開するときに付きます）",
    );
  }
  if (!uploadsImages) return [...lines, ...failedEmbedLines(draft.failedEmbedUrls, "   ")].join("\n");

  const images = await uploadImages(session, draft, parsed);
  const failedEmbeds =
    images.uploaded > 0 ? await saveBody(session, draft, parsed.title, images.body) : draft.failedEmbedUrls;
  const eyecatchFailure = parsed.eyecatch === null ? null : await uploadEyecatch(session, draft, parsed.eyecatch);
  const failures = [
    ...images.failures,
    ...parsed.unsupportedImages.map(
      (path) =>
        `${path}: file: の URL と別の PC のパスは開きません。ファイルをこの PC にコピーし、そのパスを書いてください`,
    ),
  ];

  if (images.uploaded > 0) lines.push(`   アップロードした画像: ${images.uploaded}件`);
  if (parsed.eyecatch !== null && eyecatchFailure === null) lines.push("   アイキャッチ画像: アップロード完了");
  if (failures.length > 0) {
    lines.push(`   ⚠️ 画像アップロード失敗: ${failures.length}件`, ...failures.map((failure) => `      - ${failure}`));
  }
  if (eyecatchFailure !== null) lines.push(`   ⚠️ アイキャッチ画像アップロード失敗: ${eyecatchFailure}`);
  return [...lines, ...failedEmbedLines(failedEmbeds, "   ")].join("\n");
}

/** Adds the tool that creates a draft from a Markdown file with its images. */
export function addDraftFromFileTool(server: ToolServer, sessions: SessionManager): void {
  server.addTextTool(
    "note_create_from_file",
    {
      description: `Markdownファイルから下書き記事を作成します。

ファイルからタイトル、本文、タグ、ローカル画像、アイキャッチ画像を抽出し、
note.comに下書きを作成します。

YAMLフロントマターがある場合:
- titleフィールドからタイトルを取得
- tagsフィールドからタグを取得（note.com は下書きにタグを保存しないため、下書きには送らない。
  公開するときに note_publish_article へ article_id と file_path を渡すと付く）
- eyecatchフィールドからアイキャッチ画像パスを取得

フロントマターがない場合:
- 最初のH1見出しをタイトルとして使用（本文から削除）
- H1がなければH2を使用

ローカル画像（./images/example.pngなど）は自動的にアップロードされ、
本文内のパスがnote.comのURLに置換されます。

アイキャッチ画像が指定されている場合、自動的にアップロードされ、
記事のアイキャッチとして設定されます。

URLだけの行は埋め込みになります。リンクにするときは <URL> と書きます。

画像ごとの失敗（形式・大きさの誤り、その画像のアップロードの拒否）では続け、
失敗した画像を結果に書きます。下書きを作った後に、接続のタイムアウトなど
画像ごとでない失敗や、画像のURLを入れた本文の保存の失敗が起きたときは、
そこで止まり、下書きの記事キーと失敗した工程を含むエラーを返します。
下書きを作った直後の、埋め込みのキーの取得や本文の保存の失敗も同じです。
下書きは消さずに残します。`,
      inputSchema: {
        file_path: z.string().describe("Markdownファイルのパス"),
        upload_images: flag(true).describe("ローカル画像をアップロードするかどうか"),
      },
      annotations: ADDS,
    },
    requireSession(
      () => sessions.load(),
      async (session, { file_path, upload_images }) => await createFromFile(session, file_path, upload_images),
    ),
  );
}
