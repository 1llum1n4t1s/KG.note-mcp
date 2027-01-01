import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { ErrorCode, NoteAPIError, withArticleKey } from "../errors.ts";
import type { Session } from "../models.ts";
import { decodeReferences } from "../utils/character_references.ts";
import { guessContentType } from "../utils/content_type.ts";
import { isMissing } from "../utils/files.ts";
import { appendUploadedFigure, getArticleRawHtml } from "./articles.ts";
import { mayHaveTakenEffect, NoteAPIClient } from "./client.ts";
import { reportingUnreadable } from "./local_file.ts";
import { type AttachmentUpload, attachmentUploadResponse, parseResponse } from "./responses.ts";

/** 50MB in note.com's help (Issue #148), read as the larger of its meanings so that no file it takes is refused. */
export const MAX_ATTACHMENT_SIZE = 50 * 1024 * 1024;

const OP_UPLOAD = "ファイルのアップロード";

/** The type of every recorded upload. The editor also knows "note-slide", which it handles differently. */
const ATTACHMENT_TYPE = "attachment";

/**
 * Checks a file before it is uploaded. Its extension is not checked: no limit of note.com on it is recorded.
 *
 * @throws NoteAPIError INVALID_INPUT if there is no such file, or it is unreadable, not a regular file, empty or too large
 */
export async function validateAttachmentFile(filePath: string): Promise<void> {
  const invalid = (message: string, details: Readonly<Record<string, unknown>> = {}): NoteAPIError =>
    new NoteAPIError({ code: ErrorCode.INVALID_INPUT, message, details: { file_path: filePath, ...details } });
  const status = isMissing(filePath) ? null : await reportingUnreadable(filePath, () => stat(filePath));
  if (status === null || status.isDirectory()) throw invalid(`ファイルが見つかりません: ${filePath}`);
  if (!status.isFile()) throw invalid(`通常のファイルではないため添付できません: ${filePath}`);
  const { size } = status;
  if (size === 0) throw invalid(`空のファイルは添付できません: ${filePath}`);
  if (size > MAX_ATTACHMENT_SIZE) {
    throw invalid(`ファイルが上限（${MAX_ATTACHMENT_SIZE} バイト）を超えています（${size} バイト）: ${filePath}`, {
      size,
      max_size: MAX_ATTACHMENT_SIZE,
    });
  }
}

/** Builds the error for a failure after which it is not known whether note.com received the file. */
function unknownUploadError(error: unknown, articleKey: string): NoteAPIError {
  return withArticleKey(
    error,
    articleKey,
    "ファイルは note.com に届いた可能性があり、届いていれば 1 日のアップロードの回数を 1 回使っています。" +
      `記事（${articleKey}）の本文は変えていません。通信の状態と残りの回数を確認してから、添付し直してください。`,
  );
}

async function upload(session: Session, articleKey: string, filePath: string): Promise<AttachmentUpload> {
  const name = basename(filePath);
  const content = await reportingUnreadable(filePath, () => readFile(filePath));
  let response: unknown;
  let uploaded: AttachmentUpload;
  try {
    response = await new NoteAPIClient(session).post("/v2/attachments/upload", {
      data: { file_name: name, note_key: articleKey },
      files: { file: { name, content, contentType: guessContentType(name) } },
    });
    uploaded = parseResponse(attachmentUploadResponse, response, OP_UPLOAD).data;
  } catch (error) {
    throw mayHaveTakenEffect(error) ? unknownUploadError(error, articleKey) : error;
  }
  const { type } = uploaded;
  if (type !== ATTACHMENT_TYPE) {
    throw new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message:
        `アップロードしたファイルの種類が ${type} でした（${ATTACHMENT_TYPE} だけに対応しています）。` +
        `記事（${articleKey}）の本文は変えていません。1 日のアップロードの回数を 1 回使いました。`,
      details: { article_key: articleKey, type, response },
    });
  }
  return uploaded;
}

/** Builds the figure note.com's editor saves for an attachment. */
function attachmentFigure({ embedded_content_key: key, html_for_embed: html }: AttachmentUpload): string {
  const id = randomUUID();
  return (
    `<figure name="${id}" id="${id}" embedded-service="${ATTACHMENT_TYPE}" ` +
    `embedded-content-key="${Bun.escapeHTML(key)}">${html}</figure>`
  );
}

/** The article, and the file as note.com returned it. */
export interface InsertedAttachment {
  readonly articleId: string;
  readonly articleKey: string;
  readonly filename: string;
  /** For display, such as "2.14 KB". */
  readonly size: string;
}

/**
 * Uploads a file and adds it to the end of the body of an article's draft.
 *
 * Neither the upload nor the save is tried again: each upload uses one of the day's uploads.
 *
 * @throws NoteAPIError INVALID_INPUT as `validateAttachmentFile` or for an ID that is not a key, before any request; if
 *   reading the article or uploading fails, with the body unchanged (`details.article_key` if it is not known whether
 *   note.com received the file); or as `appendUploadedFigure`
 * @throws TransportError If reading the article fails in transfer, or the upload was not sent
 */
export async function insertAttachment(
  session: Session,
  articleKey: string,
  filePath: string,
): Promise<InsertedAttachment> {
  await validateAttachmentFile(filePath);
  const article = await getArticleRawHtml(session, articleKey);
  const uploaded = await upload(session, article.key, filePath);
  await appendUploadedFigure(session, article, attachmentFigure(uploaded), {
    uploaded: "ファイル",
    added: "添付",
    again: "アップロードし直すと、1 日の回数をもう 1 回使います",
  });
  const filename = decodeReferences(uploaded.filename);
  return { articleId: article.id, articleKey: article.key, filename, size: uploaded.size };
}
