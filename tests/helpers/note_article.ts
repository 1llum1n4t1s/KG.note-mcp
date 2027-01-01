import { itemOf, loadNoteResponse, type NoteResponse } from "./fixtures.ts";
import type { NoteCom } from "./note_com.ts";

/** The article of create_note.json and note_detail.json. */
export const ARTICLE_KEY = "n65f7c5929080";
export const ARTICLE_ID = "194309928";

export const YOUTUBE_URL = "https://www.youtube.com/watch?v=NMHcEDcympM";

export const POST_CREATE = "POST /api/v1/text_notes";
export const POST_SAVE = "POST /api/v1/text_notes/draft_save";
export const GET_ARTICLE = `GET /api/v3/notes/${ARTICLE_KEY}`;
export const PUT_PUBLISH = `PUT /api/v1/text_notes/${ARTICLE_ID}`;
export const GET_EMBED = "GET /api/v2/embed_by_external_api";
export const POST_PRESIGNED = "POST /api/v3/images/upload/presigned_post";
export const POST_S3 = "POST https://s3.amazonaws.com/note-images";
export const POST_ATTACHMENT = "POST /api/v2/attachments/upload";

/** note.com's answer with the place to upload a body image to, with made-up values. */
export const PRESIGNED_POST = {
  key: "img_789012",
  acl: "public-read",
  Expires: "2024-12-31T23:59:59Z",
  policy: "base64policy",
  "x-amz-credential": "AKIAIOSFODNN7EXAMPLE",
  "x-amz-algorithm": "AWS4-HMAC-SHA256",
  "x-amz-date": "20241220T000000Z",
  "x-amz-signature": "signature123",
};
export const IMAGE_URL = "https://assets.note.com/images/img_789012.png";

export function presignedResponse(post: Readonly<Record<string, string>> = PRESIGNED_POST): unknown {
  return { data: { action: "https://s3.amazonaws.com/note-images", url: IMAGE_URL, post } };
}

/** The title, the body and the status of the article that the fake note.com keeps. */
export interface KeptArticle {
  title: string;
  body: string;
  status?: string;
}

/**
 * Makes the fake note.com keep one article, as note.com does: it returns what was saved or published, with the embeds
 * that were registered.
 *
 * @returns The article, which a test may change
 */
export function keepArticle(noteCom: NoteCom, article: KeptArticle = { title: "T", body: "<p>b</p>" }): KeptArticle {
  const registered: unknown[] = [];
  noteCom
    .answerWith(POST_CREATE, () => Response.json(loadNoteResponse("create_note.json")))
    .answerWith(POST_SAVE, (request) => {
      article.title = String(itemOf(request.json(), "name"));
      article.body = String(itemOf(request.json(), "body"));
      return Response.json(loadNoteResponse("draft_save.json"));
    })
    .answerWith(GET_EMBED, () => {
      const response = loadNoteResponse("external_embed.json");
      registered.push(response.data);
      return Response.json(response);
    })
    .answerWith(GET_ARTICLE, () => Response.json(articleDetail(article, { embedded_contents: registered })))
    .answerWith(PUT_PUBLISH, (request) => {
      article.title = String(itemOf(request.json(), "name"));
      article.body = String(itemOf(request.json(), "free_body"));
      article.status = "published";
      return Response.json(loadNoteResponse("publish_text_note.json"));
    })
    .answer(POST_PRESIGNED, presignedResponse())
    .answerText(POST_S3, "", 204)
    .answer(POST_ATTACHMENT, loadNoteResponse("attachment_upload.json"));
  return article;
}

/** Returns the recorded article with other draft edits. */
export function articleDetail(
  { title, body, status = "draft" }: KeptArticle,
  changes: Readonly<Record<string, unknown>> = {},
): NoteResponse {
  const detail = loadNoteResponse("note_detail.json");
  Object.assign(detail.data, { status }, changes);
  const noteDraft = detail.data.note_draft;
  detail.data.note_draft = { ...(typeof noteDraft === "object" ? noteDraft : {}), name: title, body };
  return detail;
}
