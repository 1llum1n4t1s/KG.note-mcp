import { z } from "zod";
import { stripSpaceEnd, UNICODE_SPACE_CLASS } from "./utils/whitespace.ts";

/** Name of the optional XSRF token cookie in `Session.cookies`. */
export const XSRF_COOKIE = "XSRF-TOKEN";

const INTEGER_TEXT_PATTERN = /^\s*[+-]?\d+\s*$/;

/** An integer, also when it is sent as text such as `"123"`. */
export const integerSchema = z.preprocess(
  (value) => (typeof value === "string" && INTEGER_TEXT_PATTERN.test(value) ? Number(value) : value),
  z.int(),
);

const NOT_IN_HEADER_PATTERN = /[^\P{Cc}\t\u0080-\u009f]|^[ \t]|[ \t]$/u;

const storedSessionSchema = z.object({
  cookies: z.record(z.string(), z.string()).refine(
    (cookies) =>
      !Object.entries(cookies)
        .flat()
        .some((text) => NOT_IN_HEADER_PATTERN.test(text)),
    "a cookie has a control character, or a space at its start or end",
  ),
  user_id: z.string(),
  username: z.string(),
  expires_at: integerSchema.nullable().default(null),
  created_at: integerSchema,
});

/** The JSON form in which a session is stored. */
export type StoredSession = z.infer<typeof storedSessionSchema>;

export interface SessionFields {
  readonly cookies: Readonly<Record<string, string>>;
  readonly userId: string;
  readonly username: string;
  /** Unix timestamp in seconds, or null if the session has no expiry. */
  readonly expiresAt?: number | null;
  /** Unix timestamp in seconds. */
  readonly createdAt: number;
}

/**
 * The authentication of a note.com user.
 *
 * Creating one throws a `ZodError`, which quotes no value, for a cookie that no HTTP header can carry.
 */
export class Session {
  readonly cookies: Record<string, string>;
  readonly userId: string;
  readonly username: string;
  readonly expiresAt: number | null;
  readonly createdAt: number;

  constructor(fields: SessionFields) {
    const stored = storedSessionSchema.parse({
      cookies: fields.cookies,
      user_id: fields.userId,
      username: fields.username,
      expires_at: fields.expiresAt,
      created_at: fields.createdAt,
    });
    this.cookies = stored.cookies;
    this.userId = stored.user_id;
    this.username = stored.username;
    this.expiresAt = stored.expires_at;
    this.createdAt = stored.created_at;
  }

  /**
   * Reads a session from its stored form.
   *
   * @throws ZodError if the value is not one; the error quotes no value
   */
  static fromStored(value: unknown): Session {
    const stored = storedSessionSchema.parse(value);
    return new Session({
      cookies: stored.cookies,
      userId: stored.user_id,
      username: stored.username,
      expiresAt: stored.expires_at,
      createdAt: stored.created_at,
    });
  }

  /** Returns the form to store, whose names are the ones of the Python version. */
  toStored(): StoredSession {
    return {
      cookies: this.cookies,
      user_id: this.userId,
      username: this.username,
      expires_at: this.expiresAt,
      created_at: this.createdAt,
    };
  }

  isExpired(): boolean {
    return this.expiresAt !== null && Date.now() / 1000 > this.expiresAt;
  }
}

/** Publication status of an article. */
export const ArticleStatus = {
  DRAFT: "draft",
  PUBLISHED: "published",
  PRIVATE: "private",
  DELETED: "deleted",
} as const;

export type ArticleStatus = (typeof ArticleStatus)[keyof typeof ArticleStatus];

/** Which endpoint of note.com an image is uploaded to. */
export const ImageType = {
  EYECATCH: "eyecatch",
  BODY: "body",
} as const;

export type ImageType = (typeof ImageType)[keyof typeof ImageType];

/** An article of note.com. The timestamps are ISO 8601. */
export interface Article {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly status: ArticleStatus;
  /** Names without the `#` prefix. */
  readonly tags: readonly string[];
  readonly eyecatchImageKey: string | null;
  readonly prevAccessKey: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly publishedAt: string | null;
  readonly url: string | null;
  /** Embed URLs whose server key could not be fetched while saving the article. */
  readonly failedEmbedUrls: readonly string[];
}

/** Builds an article whose fields that are not given are empty. */
export function createArticle(
  fields: Pick<Article, "id" | "key" | "title" | "body" | "status"> & Partial<Article>,
): Article {
  return {
    tags: [],
    eyecatchImageKey: null,
    prevAccessKey: null,
    createdAt: null,
    updatedAt: null,
    publishedAt: null,
    url: null,
    failedEmbedUrls: [],
    ...fields,
  };
}

/** What an article is created or updated from. */
export interface ArticleInput {
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  /** Sent only when creating and publishing at once: note.com saves no tags on a draft (Issue #324). */
  readonly tags?: readonly string[];
  readonly eyecatchImagePath?: string | null;
}

/** An uploaded image. */
export interface Image {
  /** Null if the endpoint returned none, as the one for eyecatch images does. */
  readonly key: string | null;
  readonly url: string;
  readonly originalPath: string;
  readonly sizeBytes: number | null;
  /** Unix timestamp in seconds. */
  readonly uploadedAt: number;
  readonly imageType: ImageType;
}

const TAG_MARKS_PATTERN = new RegExp(`^(?:[#＃]|${UNICODE_SPACE_CLASS})+`);

/** Returns the name of a tag without the `#` or `＃` marks and the spaces around it, or an empty string. */
export function normalizeTag(tag: string): string {
  return stripSpaceEnd(tag.replace(TAG_MARKS_PATTERN, ""));
}

export interface ArticleListResult {
  readonly articles: readonly Article[];
  readonly total: number;
  /** Starts at 1. */
  readonly page: number;
  readonly hasMore: boolean;
}

export const DELETE_ERROR_PUBLISHED_ARTICLE = "公開済み記事は削除できません。下書きのみ削除可能です。";

/** Returns the message for an article that is neither a draft nor published. */
export function deleteErrorNotDraft(status: ArticleStatus): string {
  return `下書き以外の記事は削除できません（ステータス: ${status}）。`;
}

/** An article as shown in the preview and the result of a bulk deletion. */
export interface ArticleSummary {
  readonly articleId: string;
  readonly articleKey: string;
  readonly title: string;
}

/** An article that could not be deleted, and why. */
export interface FailedArticle extends ArticleSummary {
  readonly error: string;
}

/** An article that a bulk deletion left alone, because it was no draft any more when its turn came. */
export interface KeptArticle extends ArticleSummary {
  readonly status: ArticleStatus;
}

export interface DeleteResult {
  readonly success: boolean;
  readonly articleId: string;
  readonly articleKey: string;
  readonly articleTitle: string;
  readonly message: string;
}

/** What is shown before an article is deleted. */
export interface DeletePreview {
  readonly articleId: string;
  readonly articleKey: string;
  readonly articleTitle: string;
  readonly status: ArticleStatus;
  readonly message: string;
}

/** What is shown before all drafts are deleted. */
export interface BulkDeletePreview {
  readonly totalCount: number;
  readonly articles: readonly ArticleSummary[];
  readonly message: string;
}

export interface BulkDeleteResult {
  /** Whether every deletion succeeded; an article that was kept is no failure. */
  readonly success: boolean;
  readonly totalCount: number;
  readonly deletedCount: number;
  readonly failedCount: number;
  readonly deletedArticles: readonly ArticleSummary[];
  readonly failedArticles: readonly FailedArticle[];
  readonly keptArticles: readonly KeptArticle[];
  readonly message: string;
}
