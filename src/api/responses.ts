import { z } from "zod";
import { ErrorCode, NoteAPIError, RefusedError } from "../errors.ts";
import { type Article, ArticleStatus, createArticle, integerSchema, normalizeTag } from "../models.ts";

/** Fields the S3 presigned POST cannot work without (the policy may require more). */
export const REQUIRED_PRESIGNED_FIELDS = [
  "key",
  "policy",
  "x-amz-credential",
  "x-amz-algorithm",
  "x-amz-date",
  "x-amz-signature",
] as const;

const objectSchema = z.record(z.string(), z.unknown());

function fieldOf(body: unknown, name: string): unknown {
  const object = objectSchema.safeParse(body);
  return object.success ? object.data[name] : undefined;
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Returns `error.code` of a note.com error body, or null if it has none. */
export function extractNoteErrorCode(body: unknown): string | null {
  const code = fieldOf(fieldOf(body, "error"), "code");
  return typeof code === "string" ? code : null;
}

/**
 * Returns the message of a note.com error body, its code if there is no message, or null if it is not one.
 *
 * note.com reports errors as `{"error": {"code": ..., "message": ...}}` (also with HTTP 200) and sometimes as
 * `{"error": "message"}`. `{"data": {"error": "message"}}` is not read here, because in a successful body it may be a
 * field of the result: see `extractHttpErrorMessage`.
 */
export function extractNoteError(body: unknown): string | null {
  const error = fieldOf(body, "error");
  return nonEmptyText(error) ?? nonEmptyText(fieldOf(error, "message")) ?? nonEmptyText(extractNoteErrorCode(body));
}

/**
 * Returns note.com's message in the body of an HTTP error (4xx, 5xx), or null if it has none.
 *
 * Besides the shapes of `extractNoteError` it reads `{"data": {"error": "message"}}`, recorded with HTTP 500 from
 * POST /v2/attachments/upload at the daily limit (Issue #500).
 */
export function extractHttpErrorMessage(body: unknown): string | null {
  return extractNoteError(body) ?? nonEmptyText(fieldOf(fieldOf(body, "data"), "error"));
}

/**
 * Throws if a successful (HTTP 2xx) body is a note.com error.
 *
 * @param operation What was being done, shown in the error
 * @throws RefusedError API_ERROR with note.com's message
 */
export function raiseForNoteError(body: unknown, operation: string): void {
  const noteError = extractNoteError(body);
  if (noteError !== null) {
    throw new RefusedError({
      code: ErrorCode.API_ERROR,
      message: `${operation}に失敗しました: ${noteError}`,
      details: { operation, response: body },
    });
  }
}

/**
 * Validates the body of a successful (HTTP 2xx) response of note.com.
 *
 * @param schema The schema of the endpoint
 * @param operation What was being done, shown in the error (such as "記事の取得")
 * @throws NoteAPIError API_ERROR if the body does not match the schema, or as `raiseForNoteError`. The message names the
 *   paths of the fields that failed and quotes no value.
 */
export function parseResponse<S extends z.ZodType>(schema: S, body: unknown, operation: string): z.output<S> {
  raiseForNoteError(body, operation);
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  const summary = problems.map(({ path, message }) => `${path || "(本文)"}: ${message}`).join("; ");
  throw new NoteAPIError({
    code: ErrorCode.API_ERROR,
    message: `${operation}の応答が想定と違います（note.com の仕様が変わった可能性があります）: ${summary}`,
    details: { operation, fields: problems.map(({ path }) => path), response: body },
    cause: result.error,
  });
}

const requiredText = z.string().min(1);
const optionalText = z.string().nullable().default(null);
const articleStatus = z.enum(ArticleStatus);

const noteDraftSchema = z.object({
  name: optionalText,
  body: optionalText,
  separator: z.unknown().optional(),
});

type NoteDraft = z.output<typeof noteDraftSchema>;

const noteDetailSchema = z.object({
  id: integerSchema,
  key: requiredText,
  status: articleStatus,
  name: optionalText,
  body: optionalText,
  hashtag_notes: z.array(z.object({ hashtag: z.object({ name: requiredText }) })),
  created_at: optionalText,
  publish_at: optionalText,
  note_url: optionalText,
  note_draft: noteDraftSchema.nullable().default(null),
  price: integerSchema.nullable().default(null),
  separator: z.unknown().optional(),
});

/** An article as GET /v3/notes/{key} returns it. */
export type NoteDetail = z.output<typeof noteDetailSchema>;

/** GET /v3/notes/{key}. */
export const noteDetailResponse = z.object({ data: noteDetailSchema });

const draftDetailSchema = noteDetailSchema.extend({
  embedded_contents: z.array(z.object({ key: requiredText })),
});

/** An article with the registered embeds of its draft edits, read before publishing (Issue #457). */
export type DraftDetail = z.output<typeof draftDetailSchema>;

/**
 * GET /v3/notes/{key}?draft=true.
 *
 * `embedded_contents` is required here and not in `noteDetailResponse`, because only publishing reads it.
 */
export const draftDetailResponse = z.object({ data: draftDetailSchema });

function titleWithDraft(noteDraft: NoteDraft | null, name: string | null): string {
  return noteDraft?.name || name || "";
}

/**
 * Tells whether the response shows a price, or a border of a paid part.
 *
 * With draft=true the response has no price; showing neither does not tell that the article is free.
 */
export function isPaid(detail: NoteDetail): boolean {
  const separators = [detail.separator, detail.note_draft?.separator];
  return (detail.price !== null && detail.price > 0) || separators.some((each) => each !== null && each !== undefined);
}

/** Returns the title of the draft edits, or the article's title when they have none (Issue #261). */
export function draftTitle(detail: NoteDetail): string {
  return titleWithDraft(detail.note_draft, detail.name);
}

/** Returns the body of the draft edits, or the article's body when they have none. */
export function draftBody(detail: NoteDetail): string {
  return detail.note_draft?.body || detail.body || "";
}

/** Returns the article with its draft edits, not the published title and body (Issue #318). */
export function articleFromDetail(detail: NoteDetail): Article {
  return createArticle({
    id: String(detail.id),
    key: detail.key,
    title: draftTitle(detail),
    body: draftBody(detail),
    status: detail.status,
    tags: detail.hashtag_notes.map(({ hashtag }) => normalizeTag(hashtag.name)),
    createdAt: detail.created_at,
    publishedAt: detail.publish_at,
    url: detail.note_url,
  });
}

const createNoteSchema = z.object({
  id: integerSchema,
  key: requiredText,
  name: optionalText,
  status: z.enum([ArticleStatus.DRAFT, ""]).nullable().default(null),
});

/** The created note; note.com returns the status "" for a new draft. */
export type CreateNote = z.output<typeof createNoteSchema>;

/** POST /v1/text_notes. The response has no tags, even when tags were sent (Issue #321). */
export const createNoteResponse = z.object({ data: createNoteSchema });

/** Returns the new draft, which has no body yet. */
export function articleFromCreated(created: CreateNote): Article {
  return createArticle({
    id: String(created.id),
    key: created.key,
    title: created.name || "",
    body: "",
    status: ArticleStatus.DRAFT,
  });
}

/** POST /v1/text_notes/draft_save and DELETE /v1/notes/n/{key}. */
export const actionResultResponse = z.object({ data: z.object({ result: z.boolean() }) });

/**
 * Throws unless note.com answered `{"data": {"result": true}}` (Issue #470).
 *
 * @param operation What was being done, shown in the error
 * @throws RefusedError API_ERROR if the body is a note.com error or its result is false
 * @throws NoteAPIError API_ERROR if it has another shape
 */
export function requireResultTrue(body: unknown, operation: string): void {
  if (!parseResponse(actionResultResponse, body, operation).data.result) {
    throw new RefusedError({
      code: ErrorCode.API_ERROR,
      message: `${operation}に失敗しました。note.com の応答の result が false です。`,
      details: { operation, response: body },
    });
  }
}

/** PUT /v1/text_notes/{id}. The response is the article, with no `result` field (Issue #322). */
export const publishUpdateResponse = z.object({ data: z.object({ key: requiredText, status: articleStatus }) });

const noteListItemSchema = z.object({
  id: integerSchema,
  key: requiredText,
  status: articleStatus,
  name: optionalText,
  body: optionalText,
  createdAt: optionalText,
  publishAt: optionalText,
  noteDraft: noteDraftSchema.nullable().default(null),
});

/** One element of GET /v2/note_list/contents, which has no tags (Issue #321). */
export type NoteListItem = z.output<typeof noteListItemSchema>;

/** GET /v2/note_list/contents. */
export const noteListResponse = z.object({
  data: z.object({
    notes: z.array(noteListItemSchema),
    totalCount: integerSchema,
    isLastPage: z.boolean(),
  }),
});

/** Returns the title of the draft edits, or the article's title when they have none (Issue #319). */
export function listItemTitle(item: NoteListItem): string {
  return titleWithDraft(item.noteDraft, item.name);
}

export function articleFromListItem(item: NoteListItem): Article {
  return createArticle({
    id: String(item.id),
    key: item.key,
    title: listItemTitle(item),
    body: item.body || "",
    status: item.status,
    createdAt: item.createdAt,
    publishedAt: item.publishAt,
  });
}

/** POST /v2/notes/{key}/access_tokens. */
export const accessTokenResponse = z.object({ data: z.object({ preview_access_token: requiredText }) });

/** POST /v1/image_upload/note_eyecatch. Only `url` is returned in practice. */
export const eyecatchUploadResponse = z.object({ data: z.object({ url: requiredText, key: optionalText }) });

/**
 * POST /v3/images/upload/presigned_post.
 *
 * `post` keeps every field in the order received: dropping unknown ones such as x-amz-security-token caused the S3
 * 403 in Issue #267.
 */
export const presignedPostResponse = z.object({
  data: z.object({
    action: requiredText,
    url: requiredText,
    post: z.record(z.string(), z.string()).superRefine((post, context) => {
      const missing = REQUIRED_PRESIGNED_FIELDS.filter((name) => !post[name]);
      if (missing.length > 0) {
        context.addIssue({ code: "custom", message: `missing S3 field(s): ${missing.join(", ")}` });
      }
    }),
  }),
});

const attachmentUploadSchema = z.object({
  attachment_key: requiredText,
  size: requiredText,
  filename: requiredText,
  embedded_content_key: requiredText,
  html_for_embed: requiredText,
  type: requiredText,
});

/** An uploaded attachment. `size` is for display, such as "2.14 KB". */
export type AttachmentUpload = z.output<typeof attachmentUploadSchema>;

/** POST /v2/attachments/upload (Issue #462). */
export const attachmentUploadResponse = z.object({ data: attachmentUploadSchema });

const embedContentSchema = z.object({ key: requiredText, html_for_embed: requiredText });

/** POST /v1/embed (note.com articles). */
export const noteEmbedResponse = z.object({ data: z.object({ embedded_content: embedContentSchema }) });

/** GET /v2/embed_by_external_api (YouTube and other services). */
export const externalEmbedResponse = z.object({ data: embedContentSchema });

const currentUserSchema = z.object({ id: integerSchema, urlname: requiredText });

/** The logged-in user. */
export type CurrentUser = z.output<typeof currentUserSchema>;

/** GET /api/v1/current_user (v2 also returns the e-mail address). */
export const currentUserResponse = z.object({ data: currentUserSchema });
