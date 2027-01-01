import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { ErrorCode, NoteAPIError } from "../errors.ts";
import { sendRequest } from "../http.ts";
import { type Image, ImageType, type Session } from "../models.ts";
import { extensionOf } from "../utils/content_type.ts";
import { isMissing } from "../utils/files.ts";
import { NOTE_IMAGE_SIZE } from "../utils/markdown_text.ts";
import { appendUploadedFigure, getArticleRawHtml } from "./articles.ts";
import { NoteAPIClient } from "./client.ts";
import { reportingUnreadable } from "./local_file.ts";
import { multipartBody, type UploadFile } from "./multipart.ts";
import { resolveNumericId } from "./note_ids.ts";
import { eyecatchUploadResponse, parseResponse, presignedPostResponse } from "./responses.ts";

const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
]);

export const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

function invalidImage(
  message: string,
  filePath: string,
  details: Readonly<Record<string, unknown>> = {},
): NoteAPIError {
  return new NoteAPIError({ code: ErrorCode.INVALID_INPUT, message, details: { file_path: filePath, ...details } });
}

function contentTypeOf(filePath: string): string {
  const extension = extensionOf(basename(filePath));
  const contentType = CONTENT_TYPES.get(extension.toLowerCase());
  if (contentType !== undefined) return contentType;
  // note.com refuses WebP for body images and eyecatches alike (Issue #264)
  const advice =
    extension.toLowerCase() === ".webp"
      ? "note.com does not accept WebP images. Convert the file to JPEG or PNG. "
      : "";
  const allowed = [...CONTENT_TYPES.keys()].join(", ");
  throw invalidImage(`Invalid file format: ${extension}. ${advice}Allowed formats: ${allowed}`, filePath, {
    extension,
  });
}

/**
 * Checks an image file before it is uploaded.
 *
 * @returns Its Content-Type
 * @throws NoteAPIError INVALID_INPUT if it does not exist, is not JPEG, PNG or GIF by its name, or is unreadable, empty
 *   or too large
 */
export async function validateImageFile(filePath: string): Promise<string> {
  if (isMissing(filePath)) throw invalidImage(`File not found: ${filePath}`, filePath);
  const contentType = contentTypeOf(filePath);
  const status = await reportingUnreadable(filePath, () => stat(filePath));
  if (status.size === 0 && status.isFile()) throw invalidImage(`File is empty: ${filePath}`, filePath);
  if (status.size > MAX_IMAGE_SIZE) {
    throw invalidImage(
      `File size (${status.size} bytes) exceeds maximum allowed size (${MAX_IMAGE_SIZE} bytes)`,
      filePath,
      { size: status.size, max_size: MAX_IMAGE_SIZE },
    );
  }
  return contentType;
}

async function readImageFile(filePath: string): Promise<UploadFile> {
  const contentType = await validateImageFile(filePath);
  const content = await reportingUnreadable(filePath, () => readFile(filePath));
  return { name: basename(filePath), content, contentType };
}

function uploadedImage(
  imageType: ImageType,
  filePath: string,
  { content }: UploadFile,
  uploaded: Pick<Image, "key" | "url">,
): Image {
  return {
    key: uploaded.key,
    url: uploaded.url,
    originalPath: filePath,
    sizeBytes: content.byteLength,
    uploadedAt: Math.floor(Date.now() / 1000),
    imageType,
  };
}

/**
 * Uploads the eyecatch (header) image of an article, which replaces the one it has.
 *
 * @param articleId The key or the numeric ID
 * @throws NoteAPIError INVALID_INPUT as `validateImageFile`, before any request; or if a request fails. The upload may
 *   have taken effect then; doing it again does no harm, since it replaces the image.
 */
export async function uploadEyecatchImage(session: Session, filePath: string, articleId: string): Promise<Image> {
  const file = await readImageFile(filePath);
  const numericId = await resolveNumericId(session, articleId);
  const response = await new NoteAPIClient(session).post("/v1/image_upload/note_eyecatch", {
    data: { note_id: numericId },
    files: { file },
  });
  const uploaded = parseResponse(eyecatchUploadResponse, response, "アイキャッチ画像のアップロード").data;
  return uploadedImage(ImageType.EYECATCH, filePath, file, uploaded);
}

/**
 * Uploads an image for the body of any article, which leaves the eyecatch as it is.
 *
 * note.com signs a request to S3, which gets every signed field as received, in its order, and then the file: a field
 * that is left out makes S3 refuse the request (Issue #267).
 *
 * @throws NoteAPIError INVALID_INPUT as `validateImageFile`, before any request; or if a request fails. The image may
 *   have been uploaded then; doing it again does no harm, since no article uses it.
 */
export async function uploadBodyImage(session: Session, filePath: string): Promise<Image> {
  const file = await readImageFile(filePath);
  const response = await new NoteAPIClient(session).post("/v3/images/upload/presigned_post", {
    data: { filename: file.name },
  });
  const { action, url, post } = parseResponse(presignedPostResponse, response, "画像のアップロード先の取得").data;
  const { contentType, content } = multipartBody(post, { file });
  const headers = { "Content-Type": contentType };
  const s3Response = await sendRequest(action, { method: "POST", headers, body: content });
  if (!s3Response.ok) {
    throw new NoteAPIError({
      code: ErrorCode.API_ERROR,
      message: `Failed to upload image to S3: ${s3Response.status}`,
      details: { status: s3Response.status, response: s3Response.text },
    });
  }
  const { key = null } = post;
  return uploadedImage(ImageType.BODY, filePath, file, { key, url });
}

/** Builds the figure note.com's editor saves for an image. */
export function imageFigure(imageUrl: string, caption = ""): string {
  const id = randomUUID();
  const { width, height } = NOTE_IMAGE_SIZE;
  return (
    `<figure name="${id}" id="${id}"><img src="${Bun.escapeHTML(imageUrl)}" alt="" width="${width}" ` +
    `height="${height}" contenteditable="false" draggable="false">` +
    `<figcaption>${Bun.escapeHTML(caption)}</figcaption></figure>`
  );
}

/** The article, and the URL of the image on note.com's CDN. */
export interface InsertedImage {
  readonly articleId: string;
  readonly articleKey: string;
  readonly imageUrl: string;
  readonly caption: string | undefined;
}

/**
 * Uploads an image and adds it to the end of the body of an article's draft. Nothing is tried again.
 *
 * @throws NoteAPIError INVALID_INPUT as `validateImageFile` or for an ID that is not a key, before any request; if
 *   reading the article or uploading fails, with the body unchanged; or as `appendUploadedFigure`
 * @throws TransportError If reading the article or uploading fails in transfer
 */
export async function insertImageViaApi(
  session: Session,
  articleKey: string,
  filePath: string,
  caption?: string,
): Promise<InsertedImage> {
  await validateImageFile(filePath);
  const article = await getArticleRawHtml(session, articleKey);
  const { url } = await uploadBodyImage(session, filePath);
  await appendUploadedFigure(session, article, imageFigure(url, caption), {
    uploaded: "画像",
    added: "画像",
    again: "挿入し直すと、画像が 2 つ入る可能性があります",
  });
  return { articleId: article.id, articleKey: article.key, imageUrl: url, caption };
}
