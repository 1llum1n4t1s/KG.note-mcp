import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { ZodError } from "zod";
import {
  ArticleStatus,
  type ArticleSummary,
  createArticle,
  deleteErrorNotDraft,
  normalizeTag,
  Session,
} from "../../src/models.ts";
import { createSession, nowInSeconds } from "../helpers/session.ts";

describe("Session", () => {
  test("is not expired without an expiry", () => {
    expect(createSession({ expiresAt: null }).isExpired()).toBe(false);
  });

  test("is expired after its expiry", () => {
    expect(createSession({ expiresAt: nowInSeconds() - 3600 }).isExpired()).toBe(true);
  });

  test("is not expired before its expiry", () => {
    expect(createSession({ expiresAt: nowInSeconds() + 3600 }).isExpired()).toBe(false);
  });

  test("keeps the stored form of the Python version", () => {
    const stored = { cookies: { a: "b" }, user_id: "1", username: "u", expires_at: null, created_at: 1 };

    const session = Session.fromStored(stored);

    expect(session.userId).toBe("1");
    expect(session.toStored()).toEqual(stored);
  });

  test("a stored session without expires_at has no expiry", () => {
    expect(Session.fromStored({ cookies: {}, user_id: "1", username: "u", created_at: 1 }).expiresAt).toBeNull();
  });

  test.each([
    ["newline", { _note_session_v5: "COOKIE\nSECRET" }],
    ["delete", { _note_session_v5: "COOKIE\x7fSECRET" }],
    ["space_before", { _note_session_v5: " COOKIESECRET" }],
    ["tab_after", { _note_session_v5: "COOKIESECRET\t" }],
    ["name", { "COOKIE\rSECRET": "v" }],
    ["not_text", { _note_session_v5: ["COOKIESECRET"] }],
  ])("cookies that no header can carry make no session: %s", (_id, cookies) => {
    const create = (): Session => Session.fromStored({ cookies, user_id: "1", username: "u", created_at: 1 });

    expect(create).toThrow(ZodError);
    expect(create).toThrow("cookies");
    expect(create).not.toThrow("SECRET");
  });

  test("a cookie with an inner space makes a session", () => {
    const cookies = { a: 'b c="d"', empty: "" };

    expect(createSession({ cookies }).cookies).toEqual(cookies);
  });
});

test("ArticleStatus has the values of note.com, and deleted for a deleted article (Issue #209)", () => {
  expect(ArticleStatus).toEqual({ DRAFT: "draft", PUBLISHED: "published", PRIVATE: "private", DELETED: "deleted" });
});

test("an article's fields that are not given are empty", () => {
  expect(createArticle({ id: "1", key: "n1", title: "", body: "", status: "draft", url: "u" })).toEqual({
    id: "1",
    key: "n1",
    title: "",
    body: "",
    status: "draft",
    tags: [],
    eyecatchImageKey: null,
    prevAccessKey: null,
    createdAt: null,
    updatedAt: null,
    publishedAt: null,
    url: "u",
    failedEmbedUrls: [],
  });
});

test.each([
  ["python", "python"],
  ["#python", "python"],
  ["##python", "python"],
  ["＃日本語", "日本語"],
  [" #python ", "python"],
  ["# python", "python"],
  ["\u3000＃ #旅 行\u3000", "旅 行"],
  ["C#", "C#"],
  ["＃", ""],
  [" # ", ""],
  ["", ""],
])("normalizeTag keeps only the name of %p", (tag, name) => {
  expect(normalizeTag(tag)).toBe(name);
});

test("an article summary may have an empty title", () => {
  const summary: ArticleSummary = { articleId: "12345678", articleKey: "n1234567890ab", title: "" };

  expect(summary.title).toBe("");
});

test("the message for an article that is no draft names its status", () => {
  expect(deleteErrorNotDraft("private")).toBe("下書き以外の記事は削除できません（ステータス: private）。");
});
