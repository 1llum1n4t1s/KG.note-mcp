import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { createDraft, getArticle, updateArticle } from "../../src/api/articles.ts";
import { ErrorCode } from "../../src/errors.ts";
import { ArticleStatus } from "../../src/models.ts";
import { changed, itemOf, loadNoteResponse } from "../helpers/fixtures.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  GET_ARTICLE,
  GET_EMBED,
  type KeptArticle,
  keepArticle,
  POST_CREATE,
  POST_SAVE,
  YOUTUBE_URL,
} from "../helpers/note_article.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const X_URL = "https://x.com/patraqushe/status/1326880858007990275";
const EMBED_KEY = String(loadNoteResponse("external_embed.json").data.key);

const session = createSession();
let noteCom: NoteCom;
let article: KeptArticle;

beforeEach(() => {
  noteCom = fakeNoteCom();
  article = keepArticle(noteCom);
});

describe("creating a draft", () => {
  test("sends the title and the converted body, and returns the draft without the tags (Issue #321)", async () => {
    const created = await createDraft(session, {
      title: "Test Article",
      body: "## Hello\n\n**Bold** and *italic*",
      tags: ["test", "python"],
    });

    expect(created).toMatchObject({ id: ARTICLE_ID, key: ARTICLE_KEY, status: ArticleStatus.DRAFT, tags: [] });
    expect(noteCom.calls).toEqual([POST_CREATE, POST_SAVE]);
    expect(article.title).toBe("Test Article");
    expect(article.body).toContain("<strong>Bold</strong>");
    expect(article.body).toContain("<em>italic</em>");
  });

  test("registers the embeds for the new article", async () => {
    const created = await createDraft(session, { title: "T", body: `Check out this video:\n\n${YOUTUBE_URL}` });

    expect(created.failedEmbedUrls).toEqual([]);
    expect(noteCom.calls).toEqual([POST_CREATE, GET_EMBED, POST_SAVE]);
    const query = Object.fromEntries(noteCom.requestOf(GET_EMBED).url.searchParams);
    expect(query).toMatchObject({ url: YOUTUBE_URL, embeddable_key: ARTICLE_KEY });
    expect(article.body).toContain(`embedded-content-key="${EMBED_KEY}"`);
  });

  test("returns the embeds that could not be registered (Issue #282)", async () => {
    noteCom.answerText(GET_EMBED, "x", 400);

    const created = await createDraft(session, { title: "T", body: `Check out this video:\n\n${YOUTUBE_URL}` });

    expect(created).toMatchObject({ id: ARTICLE_ID, failedEmbedUrls: [YOUTUBE_URL] });
    expect(noteCom.calls.at(-1)).toBe(POST_SAVE);
    expect(article.body).toContain(`data-src="${YOUTUBE_URL}"`);
  });

  test.each(["key", "id"])("fails if note.com returns no %s", async (field) => {
    noteCom.answer(POST_CREATE, changed(loadNoteResponse("create_note.json"), ["data", field]));

    const error = await noteApiError(() => createDraft(session, { title: "Test Article", body: "Content" }));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(`data.${field}`);
    expect(noteCom.calls).toEqual([POST_CREATE]);
  });
});

describe("updating an article", () => {
  test.each([
    ["the title and the body", { title: "Updated Title", body: "Updated content" }, "Updated content"],
    ["an empty body", { title: "New Title Only", body: "" }, ""],
  ])("saves %s and returns them, as note.com does not (Issue #155)", async (_name, input, text) => {
    const updated = await updateArticle(session, ARTICLE_ID, input);

    expect(updated).toMatchObject({ id: ARTICLE_ID, title: input.title });
    expect(article.title).toBe(input.title);
    expect(article.body.replace(/<[^>]*>/g, "")).toBe(text);
  });

  test("registers the embeds for the article of the key", async () => {
    const updated = await updateArticle(session, ARTICLE_KEY, { title: "T", body: `Check this post:\n\n${X_URL}` });

    expect(updated).toMatchObject({ id: ARTICLE_ID, key: ARTICLE_KEY });
    expect(noteCom.requestOf(GET_EMBED).url.searchParams.get("embeddable_key")).toBe(ARTICLE_KEY);
    expect(itemOf(noteCom.requestOf(POST_SAVE).json(), "body")).toContain(`data-src="${X_URL}"`);
  });
});

describe("reading an article", () => {
  test("returns what was saved as Markdown, with its paragraphs", async () => {
    const body = "Line 1\n\nLine 2\n\nLine 3";
    await updateArticle(session, ARTICLE_KEY, { title: "Existing Article", body });

    const read = await getArticle(session, ARTICLE_KEY);

    expect(read).toMatchObject({
      id: ARTICLE_ID,
      key: ARTICLE_KEY,
      title: "Existing Article",
      body,
      status: ArticleStatus.DRAFT,
    });
    expect(noteCom.calls.at(-1)).toBe(GET_ARTICLE);
  });
});
