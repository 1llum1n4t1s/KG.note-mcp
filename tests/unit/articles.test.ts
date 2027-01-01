import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import {
  createDraft,
  getArticle,
  getArticleRawHtml,
  updateArticle,
  updateArticleRawHtml,
} from "../../src/api/articles.ts";
import { NoteAPIClient } from "../../src/api/client.ts";
import { ErrorCode, NoteAPIError, TransportError, type TransportFailure } from "../../src/errors.ts";
import type { Article } from "../../src/models.ts";
import { changed, itemOf, loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  articleDetail,
  GET_ARTICLE,
  GET_EMBED,
  keepArticle,
  POST_CREATE,
  POST_SAVE,
  YOUTUBE_URL,
} from "../helpers/note_article.ts";
import { type FetchFailure, fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const session = createSession();
const INPUT = { title: "タイトル", body: "本文" };

function savedPayload(noteCom: NoteCom): unknown {
  return noteCom.requestOf(POST_SAVE).json();
}

describe("the saved draft", () => {
  test("has the title, the HTML and its length, not the length of the Markdown", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    await createDraft(session, { title: "My Test Title", body: "![image](https://assets.st-note.com/img/a.png)" });

    const payload = savedPayload(noteCom);
    const body = String(itemOf(payload, "body"));
    expect(body).toStartWith("<figure ");
    expect(payload).toEqual({
      name: "My Test Title",
      index: false,
      is_lead_form: false,
      body,
      body_length: body.length,
    });
    expect(noteCom.requestOf(POST_SAVE).url.search).toBe(`?id=${ARTICLE_ID}&is_temp_saved=true`);
  });

  test("counts a character outside the BMP as one", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    await updateArticleRawHtml(session, ARTICLE_ID, "T", "<p>𠮷野家😀</p>");

    expect(savedPayload(noteCom)).toMatchObject({ body_length: 11 });
  });

  test("the creation has the title and no body", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    await createDraft(session, { title: "Test Article", body: "Markdown content" });

    const payload = noteCom.requestOf(POST_CREATE).json();
    expect(payload).toEqual({ name: "Test Article", index: false, is_lead_form: false });
  });

  test("tags are in neither request of a new draft (Issue #324)", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    await createDraft(session, { ...INPUT, tags: ["python", "#testing"] });

    expect(noteCom.calls).toEqual([POST_CREATE, POST_SAVE]);
    for (const request of noteCom.requests) expect(request.json()).not.toHaveProperty("hashtags");
  });

  test("tags are not in an update (Issue #324)", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    await updateArticle(session, "12345", { ...INPUT, tags: ["a", "#b"] });

    expect(savedPayload(noteCom)).not.toHaveProperty("hashtags");
  });
});

describe.each([
  ["getArticle", getArticle],
  ["getArticleRawHtml", getArticleRawHtml],
])("%s", (_name, read) => {
  test("refuses a numeric ID (Issue #154)", async () => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => read(session, "123456789"));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain("Numeric article ID");
    expect(error.message).toContain("123456789");
    expect(error.message).toContain("n1234567890ab");
    expect(noteCom.calls).toEqual([]);
  });

  test("a deleted article is not found (Issue #209)", async () => {
    fakeNoteCom().answer("GET /api/v3/notes/n123abc", loadNoteResponse("note_detail_deleted.json"));

    const error = await noteApiError(() => read(session, "n123abc"));

    expect(error.code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
    expect(error.message).toContain("deleted");
    expect(error.details).toEqual({ article_key: "n123abc" });
  });
});

describe("reading an article", () => {
  test("returns the draft edits of a published article (Issue #318)", async () => {
    fakeNoteCom().answer(GET_ARTICLE, loadNoteResponse("note_detail_published_draft_edits.json"));

    const article = await getArticle(session, ARTICLE_KEY);

    expect(article).toMatchObject({ title: "[E2E-TEST-318] 下書きのタイトル", body: "下書きの本文。" });
  });

  test("an empty body stays empty", async () => {
    fakeNoteCom().answer(GET_ARTICLE, articleDetail({ title: "T", body: "" }, { body: "" }));

    expect((await getArticle(session, ARTICLE_KEY)).body).toBe("");
  });

  test("getArticleRawHtml returns the HTML as it is", async () => {
    const noteCom = fakeNoteCom();
    const body = "<p>HTML content</p><figure><img src='test.jpg'></figure>";
    keepArticle(noteCom, { title: "Test Article", body });

    const article = await getArticleRawHtml(session, ARTICLE_KEY);

    expect(article).toMatchObject({ id: ARTICLE_ID, key: ARTICLE_KEY, title: "Test Article", body });
    expect(noteCom.requests.map(({ url }) => url.pathname + url.search)).toEqual([`/api/v3/notes/${ARTICLE_KEY}`]);
  });
});

describe("updateArticleRawHtml", () => {
  test("saves the HTML without conversion and returns what it saved (Issue #155)", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    const html = "<p>Updated content</p><figure><img src='new.jpg'></figure>";

    const article = await updateArticleRawHtml(session, "12345", "Updated Title", html);

    expect(savedPayload(noteCom)).toMatchObject({ name: "Updated Title", body: html });
    expect(article).toMatchObject({ id: "12345", key: "", title: "Updated Title", body: html });
  });

  test.each([
    ["no data", { data: {} }],
    ["no result", { data: { note_days_count: 1, updated_at: "2026-01-13T00:00:00Z" } }],
  ])("a response with %s is an error", async (_name, response) => {
    fakeNoteCom().answer(POST_SAVE, response);

    const error = await noteApiError(() => updateArticleRawHtml(session, "12345", "Title", "<p>Content</p>"));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("data.result");
  });
});

describe("createDraft", () => {
  function creating(body: unknown, save: unknown = loadNoteResponse("draft_save.json")): NoteCom {
    return fakeNoteCom().answer(POST_CREATE, body).answer(POST_SAVE, save);
  }

  const CREATED = { data: { id: 1, key: "n1234567890ab", name: "タイトル", status: "" } };

  test("the empty status of a new draft is a draft, without a warning", async () => {
    creating(CREATED);
    const logs = captureLogs();

    const article = await createDraft(session, INPUT);

    expect(article).toMatchObject({ id: "1", key: "n1234567890ab", title: "タイトル", status: "draft" });
    expect(logs.records.filter(({ level }) => level === "warning" || level === "error")).toEqual([]);
  });

  test("a status is not needed", async () => {
    creating({ data: { id: 123456789, key: "n1234567890ab", name: "Test Article" } });

    expect(await createDraft(session, INPUT)).toMatchObject({ id: "123456789", title: "Test Article" });
  });

  test.each([
    ["data.result", { data: {} }],
    ["result が false", { data: { result: false } }],
  ])("a save that note.com does not confirm is an error: %s (Issue #470)", async (expected, save) => {
    creating(loadNoteResponse("create_note.json"), save);

    const error = await noteApiError(() => createDraft(session, INPUT));

    expect(error.message).toContain(expected);
    expect(error.message).toContain("作成済み");
    expect(error.details.article_key).toBe(ARTICLE_KEY);
  });

  test.each([
    ["data.id", { data: { key: "n1234567890ab", name: "Test Article" } }],
    ["data.key", { data: { id: 123456789, name: "Test Article" } }],
    ["data.id", { data: {} }],
  ])("a creation without %s is an error", async (expected, body) => {
    creating(body);

    const error = await noteApiError(() => createDraft(session, INPUT));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(expected);
  });
});

describe("a failure after the draft was created (Issue #338)", () => {
  function expectLeftDraft(error: NoteAPIError, step: string): void {
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.message).toContain(`${step}に失敗しました。下書き（${ARTICLE_KEY}）は作成済みで`);
    expect(error.message).toContain("本文は保存されていない可能性があります");
    expect(error.message).toContain(`note_update_article(article_id='${ARTICLE_KEY}'`);
    expect(error.message).toContain(`note_delete_draft(article_key='${ARTICLE_KEY}')`);
  }

  test("registering an embed fails: the body is not sent", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.fail(GET_EMBED, "ENOTFOUND");

    const error = await noteApiError(() => createDraft(session, { title: "T", body: YOUTUBE_URL }));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details.cause_type).toBe("ConnectError");
    expect(error.cause).toBeInstanceOf(TransportError);
    expectLeftDraft(error, "埋め込みのキーの取得");
    expect(noteCom.calls).toEqual([POST_CREATE, GET_EMBED]);
  });

  test("an error of note.com keeps its code", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.answer(POST_SAVE, {}, 429);

    const error = await noteApiError(() => createDraft(session, INPUT));

    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.cause).toBeInstanceOf(NoteAPIError);
    expectLeftDraft(error, "本文の保存");
  });

  test("a save that gets no answer", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.fail(POST_SAVE, "TimeoutError");

    const error = await noteApiError(() => createDraft(session, INPUT));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details.cause_type).toBe("ReadTimeout");
    expect(error.cause).toBeInstanceOf(TransportError);
    expectLeftDraft(error, "本文の保存");
  });
});

describe("a failure of the creation (Issue #340)", () => {
  const TITLE = "作成の失敗";

  function create(): Promise<Article> {
    return createDraft(session, { title: TITLE, body: "本文" });
  }

  function expectMayExist(error: NoteAPIError): void {
    expect(error.details.draft_may_exist).toBe(true);
    expect(error.details).not.toHaveProperty("article_key");
    expect(error.message).toContain("下書きが作成されたか分かりません");
    expect(error.message).toContain(`note_list_articles(status='draft') で「${TITLE}」の下書きを確かめ`);
    expect(error.message).toContain("note_delete_draft");
  }

  test("a response of another shape reports the key it has", async () => {
    const body = changed(loadNoteResponse("create_note.json"), ["data", "status"], "published");
    const noteCom = fakeNoteCom().answer(POST_CREATE, body);

    const error = await noteApiError(create);

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("data.status");
    expect(error.cause).toBeInstanceOf(NoteAPIError);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.message).toContain(`下書き（${ARTICLE_KEY}）は作成済みの可能性があり、本文は保存していません。`);
    expect(error.message).toContain(`note_update_article(article_id='${ARTICLE_KEY}'`);
    expect(error.message).toContain(`note_delete_draft(article_key='${ARTICLE_KEY}')`);
    expect(noteCom.calls).toEqual([POST_CREATE]);
  });

  test.each([
    [{ data: { id: 1 } }],
    [{ data: { id: 1, key: "" } }],
    [{ data: { id: 1, key: 123 } }],
    [{ data: "x" }],
    [{ other: 1 }],
    [null],
    [[]],
    ["data"],
    [1],
  ])("the response %j tells that the draft may exist", async (body) => {
    fakeNoteCom().answer(POST_CREATE, body);

    const error = await noteApiError(create);

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("記事の作成の応答が想定と違います");
    expect(error.cause).toBeInstanceOf(NoteAPIError);
    expectMayExist(error);
  });

  test.each<[FetchFailure, TransportFailure]>([
    ["TimeoutError", "ReadTimeout"],
    ["ECONNRESET", "ReadError"],
    ["EPROTO", "ReadError"],
    ["Malformed_HTTP_Response", "RemoteProtocolError"],
  ])("a request that gets no answer tells that the draft may exist: %s", async (failure, name) => {
    fakeNoteCom().fail(POST_CREATE, failure);

    const error = await noteApiError(create);

    const cause = await errorOf(TransportError, () => {
      throw error.cause;
    });
    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details.cause_type).toBe(name);
    expect(error.message).toStartWith(`${name}: ${cause.message}。`);
    expectMayExist(error);
  });

  test.each<TransportFailure>(["ConnectError", "ProxyError", "UnsupportedProtocol", "LocalProtocolError"])(
    "%s is passed on: nothing was sent",
    async (name) => {
      const cause = new TransportError(name, "refused");
      spyOn(NoteAPIClient.prototype, "post").mockRejectedValue(cause);

      expect(await errorOf(TransportError, create)).toBe(cause);
    },
  );

  test.each([500, 502, 503, 504, 599])("HTTP %d tells that the draft may exist (Issue #410)", async (status) => {
    fakeNoteCom().answerText(POST_CREATE, "<html>error</html>", status);

    const error = await noteApiError(create);

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toStartWith("Server error. Please try again later. ");
    expect(error.details).toMatchObject({ status_code: status, response: "<html>error</html>" });
    expect(error.details).not.toHaveProperty("cause_type");
    expect(error.cause).toBeInstanceOf(NoteAPIError);
    expectMayExist(error);
  });

  test.each([
    [400, ErrorCode.API_ERROR],
    [401, ErrorCode.NOT_AUTHENTICATED],
    [403, ErrorCode.API_ERROR],
    [404, ErrorCode.ARTICLE_NOT_FOUND],
    [429, ErrorCode.RATE_LIMITED],
  ])("HTTP %d is passed on: there is no draft", async (status, code) => {
    fakeNoteCom().answerText(POST_CREATE, "x", status);

    const error = await noteApiError(create);

    expect(error.code).toBe(code);
    expect(error.details).not.toHaveProperty("draft_may_exist");
    expect(error.message).not.toContain("分かりません");
  });

  test("HTTP 200 that is not JSON tells that the draft may exist", async () => {
    fakeNoteCom().answerText(POST_CREATE, "<html></html>");

    const error = await noteApiError(create);

    expect(error.message).toStartWith(
      "note.com の応答が JSON ではありません（POST /v1/text_notes、HTTP 200） 下書きが作成されたか分かりません。",
    );
    expect(error.details.status_code).toBe(200);
    expectMayExist(error);
  });

  test.each([
    [{ message: "作れません" }, "作れません"],
    [{ code: "invalid_param" }, "invalid_param"],
  ])("note.com's own error %j has no note", async (noteError, shown) => {
    fakeNoteCom().answer(POST_CREATE, { error: noteError });

    const error = await noteApiError(create);

    expect(error.message).toBe(`記事の作成に失敗しました: ${shown}`);
    expect(error.details).not.toHaveProperty("draft_may_exist");
    expect(error.details).not.toHaveProperty("article_key");
  });
});

describe("updateArticle", () => {
  test("a numeric ID without embeds needs no read of the article (Issue #146)", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    const article = await updateArticle(session, "12345", { title: "Test Article", body: "## Heading\n\nText." });

    expect(noteCom.calls).toEqual([POST_SAVE]);
    expect(noteCom.requestOf(POST_SAVE).url.searchParams.get("id")).toBe("12345");
    expect(article).toMatchObject({ id: "12345", key: "", title: "Test Article", failedEmbedUrls: [] });
  });

  test("a key without embeds is read once, for its numeric ID", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    const article = await updateArticle(session, ARTICLE_KEY, { title: "Test Article", body: "Simple text." });

    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_SAVE]);
    expect(noteCom.requestOf(POST_SAVE).url.searchParams.get("id")).toBe(ARTICLE_ID);
    expect(article).toMatchObject({ id: ARTICLE_ID, key: ARTICLE_KEY, title: "Test Article" });
  });

  test("a numeric ID with embeds is refused before any request", async () => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => updateArticle(session, "12345", { title: "T", body: YOUTUBE_URL }));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain("記事キー");
    expect(error.message).toContain("埋め込み");
    expect(error.details.article_id).toBe("12345");
    expect(noteCom.calls).toEqual([]);
  });

  test("embeds are registered for the key before the only save", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);

    const article = await updateArticle(session, ARTICLE_KEY, { title: "T", body: `Check:\n\n${YOUTUBE_URL}` });

    expect(noteCom.calls).toEqual([GET_ARTICLE, GET_EMBED, POST_SAVE]);
    expect(noteCom.requestOf(GET_EMBED).url.searchParams.get("embeddable_key")).toBe(ARTICLE_KEY);
    expect(savedPayload(noteCom)).toMatchObject({ body: expect.stringContaining('"emb4a53571a820a"') });
    expect(article).toMatchObject({ key: ARTICLE_KEY, failedEmbedUrls: [] });
  });

  test("returns the embeds that were not registered (Issue #282)", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.answer(GET_EMBED, {}, 400);

    const article = await updateArticle(session, ARTICLE_KEY, { title: "T", body: YOUTUBE_URL });

    expect(article.failedEmbedUrls).toEqual([YOUTUBE_URL]);
    expect(noteCom.calls).toEqual([GET_ARTICLE, GET_EMBED, POST_SAVE]);
  });

  test.each([
    [false, "result が false"],
    ["true", "data.result"],
  ])("a save with result %j is an error (Issue #470)", async (result, expected) => {
    fakeNoteCom().answer(POST_SAVE, { data: { result } });

    const error = await noteApiError(() => updateArticle(session, "123456", INPUT));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("下書きの保存");
    expect(error.message).toContain(expected);
  });
});
