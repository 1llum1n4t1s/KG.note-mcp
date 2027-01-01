import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { publishArticle, publishNewArticle } from "../../src/api/publishing.ts";
import { ErrorCode, NoteAPIError, TransportError } from "../../src/errors.ts";
import type { Article } from "../../src/models.ts";
import { itemOf, loadNoteResponse, type NoteResponse } from "../helpers/fixtures.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  articleDetail,
  GET_ARTICLE,
  GET_EMBED,
  keepArticle,
  POST_CREATE,
  POST_SAVE,
  PUT_PUBLISH,
  YOUTUBE_URL,
} from "../helpers/note_article.ts";
import { type FetchFailure, fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const session = createSession();

const NOTE_URL = "https://note.com/drillan/n/n7379c02632c9";
const UNREGISTERED_URL = "https://www.python.org/?x=1&y=2";
const UNREGISTERED_FIGURE =
  '<figure name="u" id="u" data-src="https://www.python.org/?x=1&amp;y=2" ' +
  'embedded-service="external-article" embedded-content-key="embunregistered" contenteditable="false"></figure>';

const PUBLISH_CALLS = [GET_ARTICLE, GET_ARTICLE, PUT_PUBLISH, GET_ARTICLE];

/** Makes a fake note.com with an existing article, which answers every read with the same body. */
function existing(detail: NoteResponse): NoteCom {
  return fakeNoteCom()
    .answer(GET_ARTICLE, detail)
    .answer(`PUT /api/v1/text_notes/${detail.data.id}`, loadNoteResponse("publish_text_note.json"));
}

function publishedPayload(noteCom: NoteCom): unknown {
  const [request, ...others] = noteCom.requests.filter(({ method }) => method === "PUT");
  expect(others).toEqual([]);
  return request?.json();
}

function methods(noteCom: NoteCom): readonly string[] {
  return noteCom.requests.map(({ method }) => method);
}

const publish = (tags?: readonly string[]): Promise<Article> => publishArticle(session, ARTICLE_KEY, tags);

describe("publishArticle", () => {
  test("reads the article and its draft edits, publishes them, and reads the article back", async () => {
    const noteCom = existing(articleDetail({ title: "Published Article", body: "" }, { body: "" }));

    const article = await publish();

    expect(noteCom.calls).toEqual(PUBLISH_CALLS);
    expect(noteCom.requests.map(({ url }) => url.search)).toEqual(["", "?draft=true", "", ""]);
    expect(publishedPayload(noteCom)).toEqual({
      name: "Published Article",
      free_body: "",
      body_length: 0,
      status: "published",
      index: false,
    });
    expect(article).toMatchObject({ id: ARTICLE_ID, key: ARTICLE_KEY });
  });

  test("publishes a body that the draft edits emptied", async () => {
    const noteCom = existing(articleDetail({ title: "Emptied", body: "" }, { body: "<p>Published</p>" }));

    await publish();

    expect(publishedPayload(noteCom)).toMatchObject({ free_body: "", body_length: 0 });
  });

  test("sends the tags with the draft edits (Issue #252)", async () => {
    const noteCom = existing(articleDetail({ title: "With Tags", body: "<p>Content</p>" }, { body: "" }));

    await publish(["Python", "test"]);

    expect(publishedPayload(noteCom)).toEqual({
      name: "With Tags",
      free_body: "<p>Content</p>",
      body_length: 14,
      status: "published",
      index: false,
      hashtags: ["#Python", "#test"],
    });
  });

  test("returns the article as it is after publishing", async () => {
    const noteCom = existing(loadNoteResponse("note_detail.json"));
    const published = loadNoteResponse("note_detail_published.json");
    noteCom.answerWith(PUT_PUBLISH, () => {
      noteCom.answer(GET_ARTICLE, published);
      return Response.json(loadNoteResponse("publish_text_note.json"));
    });

    const article = await publish();

    expect(article).toMatchObject({ status: "published", id: String(published.data.id) });
    expect(article.url).toStartWith("https://note.com/");
  });

  test("a numeric ID is refused before any request (Issue #250)", async () => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => publishArticle(session, "123456"));

    expect(error.message).toContain("Numeric article ID");
    expect(error.message).toContain("article key format");
    expect(noteCom.calls).toEqual([]);
  });

  test("a response whose status is not published is an error (Issue #322)", async () => {
    const response = loadNoteResponse("publish_text_note.json");
    response.data.status = "draft";
    existing(loadNoteResponse("note_detail.json")).answer(PUT_PUBLISH, response);

    const error = await noteApiError(publish);

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(`記事（${ARTICLE_KEY}）を公開できませんでした。公開の応答の status が draft です。`);
    expect(error.details).toEqual({ article_id: ARTICLE_KEY, status: "draft", response });
  });

  test("an HTTP error of the publish request is an error", async () => {
    existing(loadNoteResponse("note_detail.json")).answer(PUT_PUBLISH, {}, 500);

    expect((await noteApiError(publish)).message).toContain("Server error");
  });
});

describe("the title", () => {
  test("is the one of the draft edits of a published article (Issue #261)", async () => {
    const published = { status: "published", name: "Old Published Title", body: "<p>old body</p>" };
    const noteCom = existing(articleDetail({ title: "New Draft Title", body: "<p>new body</p>" }, published));

    await publish();

    expect(publishedPayload(noteCom)).toMatchObject({ name: "New Draft Title", free_body: "<p>new body</p>" });
  });

  test.each(["", " \u3000"])("an article with the title %j is not published", async (name) => {
    const detail = loadNoteResponse("note_detail.json");
    Object.assign(detail.data, { name, note_draft: { name: null, body: "<p>Content</p>" } });
    const noteCom = existing(detail);

    const error = await noteApiError(publish);

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.details).toEqual({ article_id: ARTICLE_KEY });
    expect(noteCom.calls).toEqual([GET_ARTICLE, GET_ARTICLE]);
  });
});

describe("unregistered embeds (Issue #457)", () => {
  function recordedWith(extraBody: string, changes: Readonly<Record<string, unknown>> = {}): NoteResponse {
    const { data } = loadNoteResponse("note_detail.json");
    return articleDetail({ title: "T", body: `${itemOf(data.note_draft, "body")}${extraBody}` }, changes);
  }

  async function refusal(detail: NoteResponse): Promise<NoteAPIError> {
    const noteCom = existing(detail);
    const error = await noteApiError(publish);
    expect(new Set(methods(noteCom))).toEqual(new Set(["GET"]));
    return error;
  }

  test("registered embeds are published", async () => {
    const noteCom = existing(recordedWith(""));

    await publish();

    expect(publishedPayload(noteCom)).toMatchObject({ free_body: expect.stringContaining("embba330427bca0") });
  });

  test("an embed that is not registered is reported", async () => {
    const error = await refusal(recordedWith(UNREGISTERED_FIGURE));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details).toEqual({ article_key: ARTICLE_KEY, failed_embed_urls: [UNREGISTERED_URL] });
    for (const part of [UNREGISTERED_URL, ARTICLE_KEY, "もう一度実行", "URL を直", "<URL>"]) {
      expect(error.message).toContain(part);
    }
    expect(error.message).not.toContain("NMHcEDcympM");
    expect(error.message).toMatch(/note_update_article.*note_publish_article/s);
  });

  test("every one is listed", async () => {
    const error = await refusal(recordedWith("", { embedded_contents: [] }));

    expect(error.details.failed_embed_urls).toEqual([YOUTUBE_URL, NOTE_URL]);
  });

  test("the edits of a published article are checked", async () => {
    const error = await refusal(loadNoteResponse("note_detail_draft_true_published_edits.json"));

    expect(error.details.failed_embed_urls).toEqual([YOUTUBE_URL]);
  });

  test("the edits are published once their embeds are registered", async () => {
    const detail = loadNoteResponse("note_detail_draft_true_published_edits.json");
    const registered = detail.data.embedded_contents;
    if (!Array.isArray(registered)) throw new Error("no embedded_contents");
    registered.push({ key: "emb0123456789abc" });
    const noteCom = existing(detail);

    await publish();

    expect(publishedPayload(noteCom)).toMatchObject({
      name: "[CHECK-457] 編集後のタイトル",
      free_body: itemOf(detail.data.note_draft, "body"),
    });
  });

  test.each(["note_detail_draft_true_draft.json", "note_detail_draft_true_published.json"])(
    "without draft edits the article's own title and body are sent: %s",
    async (fixture) => {
      const detail = loadNoteResponse(fixture);
      const noteCom = existing(detail);

      await publish();

      expect(publishedPayload(noteCom)).toMatchObject({ name: "[CHECK-457] 動作確認", free_body: detail.data.body });
    },
  );

  test.each([
    ["image", '<figure name="a" id="a"><img src="https://assets.st-note.com/x.png"><figcaption></figcaption></figure>'],
    ["quote", '<figure name="a" id="a"><blockquote><p>q</p></blockquote><figcaption>c</figcaption></figure>'],
    ["toc", '<table-of-contents name="a" id="a"></table-of-contents>'],
    ["attachment", '<figure name="a" id="a" embedded-service="attachment" embedded-content-key="embfile"></figure>'],
    ["note-slide", '<figure name="a" id="a" embedded-service="note-slide" embedded-content-key="embslide"></figure>'],
  ])("%s is not an embed", async (_name, block) => {
    const noteCom = existing(recordedWith(block));

    await publish();

    expect(noteCom.requestsOf(PUT_PUBLISH)).toHaveLength(1);
  });

  test("a response without the list of embeds is an error", async () => {
    const error = await refusal(recordedWith("", { embedded_contents: undefined }));

    expect(error.message).toContain("data.embedded_contents");
  });

  test("a deleted article is not found", async () => {
    const error = await refusal(loadNoteResponse("note_detail_draft_true_deleted.json"));

    expect(error.code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
  });
});

describe("a paid article", () => {
  const BORDER = { separator: "4f5576fd-8fee-4d06-8160-97d5fc80baf2" };

  type Fields = Readonly<Record<string, unknown>>;

  /** Answers the reads without and with draft=true, of which only the first has a price and a border when recorded. */
  function answering(plain: Fields, withDraft: Fields, noteDraft: Fields): NoteCom {
    const first = loadNoteResponse("note_detail.json");
    Object.assign(first.data, plain);
    const second = loadNoteResponse("note_detail.json");
    for (const name of ["price", "separator"]) delete second.data[name];
    Object.assign(second.data, withDraft);
    Object.assign(Object(second.data.note_draft), noteDraft);
    return existing(first).answerWith(GET_ARTICLE, ({ url }) =>
      Response.json(url.searchParams.get("draft") === "true" ? second : first),
    );
  }

  test.each<[string, Fields, Fields, Fields]>([
    ["price", { price: 1 }, {}, {}],
    ["border", BORDER, {}, {}],
    ["price with draft=true", {}, { price: 500 }, {}],
    ["border with draft=true", {}, BORDER, {}],
    ["border of the draft edits", {}, {}, BORDER],
    ["border of another type", {}, {}, { separator: 3 }],
  ])("is not published: %s", async (_name, plain, withDraft, noteDraft) => {
    const noteCom = answering(plain, withDraft, noteDraft);

    const error = await noteApiError(publish);

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.details).toEqual({ article_key: ARTICLE_KEY });
    expect(error.message).toContain("有料");
    expect(error.message).toContain("note.com のエディタ");
    expect(new Set(methods(noteCom))).toEqual(new Set(["GET"]));
  });

  test.each([[{ price: 0 }], [{ price: null }], [{ price: undefined }]])("%p is free", async (price) => {
    const noteCom = answering(price, price, {});

    await publish();

    expect(noteCom.requestsOf(PUT_PUBLISH)).toHaveLength(1);
  });
});

/** Makes a fake note.com that keeps a new article. Without `listed` its embeds are never in the article. */
function creating({ listed = true }: { listed?: boolean } = {}): NoteCom {
  const noteCom = fakeNoteCom();
  const draft = keepArticle(noteCom);
  if (!listed) {
    noteCom.answerWith(GET_ARTICLE, () => Response.json(articleDetail(draft, { embedded_contents: [] })));
  }
  return noteCom;
}

const publishNew = (body = "Content.", tags?: readonly string[]): Promise<Article> =>
  publishNewArticle(session, { title: "New", body, ...(tags === undefined ? {} : { tags }) });

const EMBED_BODY = `Intro\n\n${YOUTUBE_URL}\n`;

describe("publishNewArticle (Issue #322)", () => {
  test("creates a draft and publishes it", async () => {
    const noteCom = creating();

    const article = await publishNew("# Hello\n\nContent.");

    expect(noteCom.requests.map(({ call, url }) => call + url.search)).toEqual([
      POST_CREATE,
      `${POST_SAVE}?id=${ARTICLE_ID}&is_temp_saved=true`,
      `${GET_ARTICLE}?draft=true`,
      PUT_PUBLISH,
      GET_ARTICLE,
    ]);
    expect(article.key).toBe(ARTICLE_KEY);
  });

  test("sends the tags with the publish request", async () => {
    const noteCom = creating();

    await publishNew("Content.", ["python", "#mcp"]);

    expect(publishedPayload(noteCom)).toMatchObject({ hashtags: ["#python", "#mcp"] });
  });

  test("publishes the saved body with the keys of its embeds", async () => {
    const noteCom = creating();

    await publishNew(EMBED_BODY);

    const saved = itemOf(noteCom.requestOf(POST_SAVE).json(), "body");
    expect(saved).toContain("emb4a53571a820a");
    expect(publishedPayload(noteCom)).toMatchObject({ name: "New", free_body: saved });
  });

  test("an embed that note.com refuses is not published", async () => {
    const noteCom = creating().answer(GET_EMBED, {}, 400);

    const error = await noteApiError(() => publishNew(EMBED_BODY));

    expect(methods(noteCom)).not.toContain("PUT");
    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details).toEqual({ article_key: ARTICLE_KEY, failed_embed_urls: [YOUTUBE_URL] });
    for (const part of [ARTICLE_KEY, YOUTUBE_URL, "<URL>", "もう一度実行"]) expect(error.message).toContain(part);
    expect(error.message).not.toContain("公開し直す");
    expect(error.message).toMatch(/note_update_article.*note_publish_article/s);
  });

  test("an embed that is not in the draft is reported once (Issue #457)", async () => {
    const noteCom = creating({ listed: false });

    const error = await noteApiError(() => publishNew(EMBED_BODY));

    expect(methods(noteCom)).not.toContain("PUT");
    expect(error.details).toEqual({ article_key: ARTICLE_KEY, failed_embed_urls: [YOUTUBE_URL] });
    for (const part of ["作成済み", "note_update_article", "note_publish_article"]) {
      expect(error.message.split(part)).toHaveLength(2);
    }
    expect(error.message).not.toContain("公開し直す");
  });

  test("a failure of createDraft is reported once (Issue #338)", async () => {
    const noteCom = creating().fail(GET_EMBED, "ENOTFOUND");

    const error = await noteApiError(() => publishNew(EMBED_BODY));

    expect(methods(noteCom)).not.toContain("PUT");
    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.message.split("作成済み")).toHaveLength(2);
    expect(error.message).toContain("埋め込みのキーの取得に失敗しました");
    expect(error.message).not.toContain("note_publish_article");
    expect(error.cause).toBeInstanceOf(TransportError);
  });

  test("a refused publish request tells that the draft is left", async () => {
    creating().answer(PUT_PUBLISH, {}, 429);

    const error = await noteApiError(publishNew);

    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    for (const part of [ARTICLE_KEY, "未公開", "note_publish_article"]) expect(error.message).toContain(part);
    expect(error.message).not.toContain("公開は済んでいます");
    expect(error.cause).toBeInstanceOf(NoteAPIError);
  });

  test("a publish request that was not sent tells that the draft is left", async () => {
    creating().fail(PUT_PUBLISH, "ENOTFOUND");

    const error = await noteApiError(publishNew);

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details).toMatchObject({ article_key: ARTICLE_KEY, cause_type: "ConnectError" });
    expect(error.message).toContain(ARTICLE_KEY);
    expect(error.message).toContain("未公開");
    expect(error.message).not.toContain("公開は済んでいます");
    expect(error.cause).toBeInstanceOf(TransportError);
  });

  test.each<[string, (noteCom: NoteCom) => unknown, ErrorCode, string | undefined]>([
    ["HTTP 429", (noteCom) => noteCom.answer(GET_ARTICLE, {}, 429), ErrorCode.RATE_LIMITED, undefined],
    ["no connection", (noteCom) => noteCom.fail(GET_ARTICLE, "ENOTFOUND"), ErrorCode.API_ERROR, "ConnectError"],
  ])("a failure to read it back tells that it is published: %s", async (_name, failReading, code, causeType) => {
    const noteCom = creating();
    noteCom.answerWith(PUT_PUBLISH, () => {
      failReading(noteCom);
      return Response.json(loadNoteResponse("publish_text_note.json"));
    });

    const error = await noteApiError(publishNew);

    expect(error.code).toBe(code);
    expect(error.details).toMatchObject({ article_key: ARTICLE_KEY });
    expect(error.details.cause_type).toBe(causeType);
    expect(error.message).toContain(`記事（${ARTICLE_KEY}）の公開は済んでいます`);
    expect(error.message).toContain(`note_get_article('${ARTICLE_KEY}')`);
    expect(error.message).not.toContain("未公開");
    expect(error.cause).toBeInstanceOf(Error);
  });

  test.each(["", " ", "\u3000\n\t"])("the title %j sends nothing", async (title) => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => publishNewArticle(session, { title, body: "Content." }));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain("タイトル");
    expect(error.message).toContain("何も送信していません");
    expect(noteCom.calls).toEqual([]);
  });
});

describe("tags", () => {
  test("are sent with one ASCII hash", async () => {
    const noteCom = creating();

    await publishNew("Content.", [" python ", "＃日本語", "＃#\u3000旅 行\u3000", "a#b"]);

    expect(publishedPayload(noteCom)).toMatchObject({ hashtags: ["#python", "#日本語", "#旅 行", "#a#b"] });
  });

  const NAMELESS = ["", "#", "##", " ", "# ", "\u3000", "＃", "\u3000＃# "];

  test.each(
    NAMELESS.flatMap((tag) => [
      { tag, name: "new article", operation: (tags: readonly string[]) => publishNew("Content.", tags) },
      { tag, name: "existing draft", operation: publish },
    ]),
  )("the tag $tag without a name sends nothing: $name (Issue #474)", async ({ tag, operation }) => {
    const noteCom = fakeNoteCom();
    const tags = ["python", tag];

    const error = await noteApiError(() => operation(tags));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain(`'${tag.replaceAll("\u3000", "\\u3000")}'`);
    expect(error.details.tags).toEqual(tags);
    expect(noteCom.calls).toEqual([]);
  });
});

/** Without tags the advised call has none. */
const TAGS_IN_ADVICE = [
  { tags: ["python", "#入門"], shown: ", tags=['python', '#入門'])" },
  { tags: [], shown: ")" },
];

describe.each(TAGS_IN_ADVICE)("the advised call keeps the tags $tags (Issue #470)", ({ tags, shown }) => {
  const advised = `note_publish_article(article_id='${ARTICLE_KEY}'${shown}`;

  test.each<FetchFailure>(["ENOTFOUND", "TimeoutError"])("new article: %s", async (failure) => {
    creating().fail(PUT_PUBLISH, failure);

    const error = await noteApiError(() => publishNew("Content.", tags));

    expect(error.message).toContain(`${advised} で公開し直`);
  });

  test.each(["note_detail_draft_true_draft.json", "note_detail_draft_true_published.json"])(
    "existing article whose result is unknown: %s",
    async (fixture) => {
      const detail = loadNoteResponse(fixture);
      existing(detail).fail(`PUT /api/v1/text_notes/${detail.data.id}`, "TimeoutError");

      expect((await noteApiError(() => publish(tags))).message).toContain(`${advised} で公開し直`);
    },
  );

  test("response of another shape", async () => {
    existing(loadNoteResponse("note_detail.json")).answer(PUT_PUBLISH, { data: {} });

    expect((await noteApiError(() => publish(tags))).message).toContain(`${advised} で公開し直`);
  });

  test("unregistered embed of an existing draft", async () => {
    existing(articleDetail({ title: "T", body: UNREGISTERED_FIGURE }));

    expect((await noteApiError(() => publish(tags))).message).toContain(`${advised} で公開して`);
  });

  test.each([
    ["refused", (): NoteCom => creating().answer(GET_EMBED, {}, 400)],
    ["not listed", (): NoteCom => creating({ listed: false })],
  ])("unregistered embed of a new article: %s", async (_name, prepare) => {
    prepare();

    const error = await noteApiError(() => publishNew(`${YOUTUBE_URL}\n`, tags));

    expect(error.message).toContain(`${advised} で公開して`);
  });
});

type Failing = readonly [name: string, fail: (noteCom: NoteCom) => unknown];

const UNKNOWN_FAILURES: Failing[] = [
  ["timeout", (noteCom) => noteCom.fail(PUT_PUBLISH, "TimeoutError")],
  ["connection reset", (noteCom) => noteCom.fail(PUT_PUBLISH, "ECONNRESET")],
  ["broken TLS connection", (noteCom) => noteCom.fail(PUT_PUBLISH, "EPROTO")],
  ["broken response", (noteCom) => noteCom.fail(PUT_PUBLISH, "Malformed_HTTP_Response")],
  ["HTTP 502", (noteCom) => noteCom.answerText(PUT_PUBLISH, "x", 502)],
  ["HTTP 200 that is not JSON", (noteCom) => noteCom.answerText(PUT_PUBLISH, "x", 200)],
  [
    "HTTP 200 that is not UTF-8",
    (noteCom) => noteCom.answerWith(PUT_PUBLISH, () => new Response(new Uint8Array([0x22, 0xff, 0x22]))),
  ],
  ["HTTP 302", (noteCom) => noteCom.answerText(PUT_PUBLISH, "x", 302)],
];

const NOT_PUBLISHED_FAILURES: Failing[] = [
  ["not sent", (noteCom) => noteCom.fail(PUT_PUBLISH, "ENOTFOUND")],
  ["refused by the proxy", (noteCom) => noteCom.fail(PUT_PUBLISH, "ERR_PROXY_TUNNEL")],
  ["HTTP 403", (noteCom) => noteCom.answerText(PUT_PUBLISH, "x", 403)],
];

describe("after the publish request was sent (Issue #470)", () => {
  const recordedDraft = (): NoteResponse => {
    const detail = loadNoteResponse("note_detail_draft_true_draft.json");
    detail.data.id = Number(ARTICLE_ID);
    return detail;
  };

  const TARGETS = [
    { target: "new article", prepare: creating, operation: () => publishNew() },
    { target: "existing draft", prepare: () => existing(recordedDraft()), operation: () => publish() },
  ];

  describe.each(TARGETS)("$target", ({ prepare, operation }) => {
    test.each(UNKNOWN_FAILURES)("%s: the result is unknown", async (_name, fail) => {
      const noteCom = prepare();
      fail(noteCom);

      const error = await noteApiError(operation);

      expect(error.message).toContain(`記事（${ARTICLE_KEY}）が公開されたか分かりません`);
      expect(error.message).toContain(`note_get_article('${ARTICLE_KEY}')`);
      expect(error.message).not.toContain("未公開");
      expect(error.message).not.toContain("公開は済んでいます");
      expect(error.details).toMatchObject({ article_key: ARTICLE_KEY, may_be_published: true });
      expect(error.cause).toBeInstanceOf(Error);
      expect(noteCom.requestsOf(PUT_PUBLISH)).toHaveLength(1);
    });
  });

  test("a published article is checked on its page", async () => {
    const detail = loadNoteResponse("note_detail_draft_true_published.json");
    existing(detail).fail(`PUT /api/v1/text_notes/${detail.data.id}`, "TimeoutError");

    const { message } = await noteApiError(publish);

    expect(message).toContain("公開されたか分かりません");
    expect(message).toContain("公開中の記事のページ");
    expect(message).not.toContain("ステータスが published なら");
  });

  test("the result of a response without a status is unknown", async () => {
    const response = loadNoteResponse("publish_text_note.json");
    delete response.data.status;
    existing(recordedDraft()).answer(PUT_PUBLISH, response);

    const error = await noteApiError(publish);

    expect(error.message).toContain("data.status");
    expect(error.message).toContain("公開されたか分かりません");
    expect(error.details.may_be_published).toBe(true);
  });

  test.each([
    [{ message: "公開できません" }, "公開できません"],
    [{ code: "invalid_param" }, "invalid_param"],
  ])("note.com's own error %j means that it is not published", async (noteError, shown) => {
    existing(recordedDraft()).answer(PUT_PUBLISH, { error: noteError });

    const { message } = await noteApiError(publish);

    expect(message).toContain(shown);
    expect(message).not.toContain("分かりません");
  });

  test.each(NOT_PUBLISHED_FAILURES)("%s: a new article is left unpublished", async (_name, fail) => {
    fail(creating());

    const error = await noteApiError(publishNew);

    expect(error.message).toContain("未公開のまま残っています");
    expect(error.details).not.toHaveProperty("may_be_published");
  });

  test.each([
    ["ENOTFOUND", "ConnectError"],
    ["ERR_PROXY_TUNNEL", "ProxyError"],
  ] as const)("a request that was not sent is passed on for an existing draft: %s", async (failure, name) => {
    existing(recordedDraft()).fail(PUT_PUBLISH, failure);

    expect((await errorOf(TransportError, publish)).name).toBe(name);
  });

  test("a refusal is passed on for an existing draft", async () => {
    existing(recordedDraft()).answerText(PUT_PUBLISH, "x", 403);

    const error = await noteApiError(publish);

    expect(error.message).toBe("Access denied.");
    expect(error.details).toEqual({ status_code: 403, response: "x" });
  });

  test.each<[string, (noteCom: NoteCom) => unknown]>([
    ["timeout", (noteCom) => noteCom.fail(GET_ARTICLE, "TimeoutError")],
    ["HTTP 502", (noteCom) => noteCom.answerText(GET_ARTICLE, "x", 502)],
  ])("a failure to read an existing draft back tells that it is published: %s", async (_name, failReading) => {
    const noteCom = existing(recordedDraft());
    noteCom.answerWith(PUT_PUBLISH, () => {
      failReading(noteCom);
      return Response.json(loadNoteResponse("publish_text_note.json"));
    });

    const error = await noteApiError(publish);

    expect(error.message).toContain(`記事（${ARTICLE_KEY}）の公開は済んでいます`);
    expect(error.message).toContain(`note_get_article('${ARTICLE_KEY}')`);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.cause).toBeInstanceOf(Error);
  });
});
