import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { insertAttachment, MAX_ATTACHMENT_SIZE, validateAttachmentFile } from "../../src/api/attachments.ts";
import { findEmbedFigures } from "../../src/api/embed_urls.ts";
import { findUnregisteredEmbedUrls, resolveEmbedKeys } from "../../src/api/embeds.ts";
import { ErrorCode, TransportError } from "../../src/errors.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { DENIED_REASON, denyFile } from "../helpers/denied_file.ts";
import { changed, itemOf, loadNoteResponse } from "../helpers/fixtures.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  GET_ARTICLE,
  type KeptArticle,
  keepArticle,
  POST_ATTACHMENT,
  POST_SAVE,
} from "../helpers/note_article.ts";
import { type FetchFailure, fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

// attachment_upload.json was recorded from the dev account on 2026-12-02 (the upload of check.pdf), with attachment_key
// and embedded_content_key replaced by made-up values. The other answers and the file names with symbols are made up,
// except for those whose test says that note.com returned them.
const UPLOAD = loadNoteResponse("attachment_upload.json");
const WIDGET = String(UPLOAD.data.html_for_embed);
const URL = "https://note.com/api/v2/attachments/download/00000000000000000000000000000001";
const ATTRIBUTES = `embedded-service="attachment" embedded-content-key="${UPLOAD.data.embedded_content_key}"`;
const LINE = figure(`<a href="${URL}">check.pdf</a>`);

const session = createSession();

let noteCom: NoteCom;
let article: KeptArticle;
let directory: string;
let pdf: string;

beforeEach(() => {
  noteCom = fakeNoteCom();
  article = keepArticle(noteCom);
  directory = makeTempDir();
  pdf = makeFile("check.pdf", "%PDF-1.4 content");
});

function figure(content: string, attributes = ATTRIBUTES): string {
  return `<figure ${attributes}>${content}</figure>`;
}

function makeFile(name: string, content: string): string {
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

/** Makes a file of the size that takes no disk space. */
function makeSparseFile(size: number): string {
  const path = makeFile("a.zip", "");
  truncateSync(path, size);
  return path;
}

describe("validateAttachmentFile", () => {
  test.each(["memo.txt", "確認 用.zip", "check.pdf", "no_extension", "a.unknown"])("accepts %s", async (name) => {
    await validateAttachmentFile(makeFile(name, "a"));
  });

  test("accepts the largest size", async () => {
    await validateAttachmentFile(makeSparseFile(50 * 1024 * 1024));
  });

  test("refuses a larger file", async () => {
    const path = makeSparseFile(50 * 1024 * 1024 + 1);

    const error = await noteApiError(() => validateAttachmentFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`ファイルが上限（52428800 バイト）を超えています（52428801 バイト）: ${path}`);
    expect(error.details).toEqual({ file_path: path, size: 52_428_801, max_size: MAX_ATTACHMENT_SIZE });
  });

  test("refuses an empty file", async () => {
    const path = makeFile("empty.txt", "");

    const error = await noteApiError(() => validateAttachmentFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`空のファイルは添付できません: ${path}`);
  });

  test.each(["missing.txt", "directory"])("refuses a path without a file: %s", async (name) => {
    mkdirSync(join(directory, "directory"));
    const path = join(directory, name);

    const error = await noteApiError(() => validateAttachmentFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`ファイルが見つかりません: ${path}`);
  });

  test("a denied file is not missing", async () => {
    denyFile(pdf);

    const error = await noteApiError(() => validateAttachmentFile(pdf));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`ファイルを読めません: ${pdf}（${DENIED_REASON}）`);
  });
});

describe("insertAttachment", () => {
  test("uploads the file, then saves the body of the article", async () => {
    const inserted = await insertAttachment(session, ARTICLE_KEY, pdf);

    expect(inserted).toEqual({
      articleId: ARTICLE_ID,
      articleKey: ARTICLE_KEY,
      filename: "check.pdf",
      size: "2.14 KB",
    });
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT, GET_ARTICLE, POST_SAVE]);
    expect(noteCom.requestOf(POST_SAVE).url.searchParams.get("id")).toBe(ARTICLE_ID);
  });

  test("sends the file, its name and the key of the article", async () => {
    await insertAttachment(session, ARTICLE_KEY, makeFile("確認 用.zip", "PK content"));

    const form = await noteCom.requestOf(POST_ATTACHMENT).formData();
    expect([...form.keys()]).toEqual(["file_name", "note_key", "file"]);
    expect([form.get("file_name"), form.get("note_key")]).toEqual(["確認 用.zip", ARTICLE_KEY]);
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("no file was sent");
    expect([file.name, await file.text()]).toEqual(["確認 用.zip", "PK content"]);
  });

  test("appends the figure of the editor to the draft edits (Issue #318)", async () => {
    const recorded = loadNoteResponse("note_detail_published_draft_edits.json");
    const key = String(recorded.data.key);
    noteCom.answer(`GET /api/v3/notes/${key}`, recorded);

    await insertAttachment(session, key, pdf);

    expect(article.title).toBe(String(itemOf(recorded, "data", "note_draft", "name")));
    const draft = String(itemOf(recorded, "data", "note_draft", "body"));
    expect(article.body).toStartWith(draft);
    const added = article.body.slice(draft.length);
    const id = /^<figure name="([0-9a-f-]{36})"/u.exec(added)?.[1];
    expect(id).toBeDefined();
    expect(added).toBe(`<figure name="${id}" id="${id}" ${ATTRIBUTES}>${WIDGET}</figure>`);
  });

  test("returns the file name without references", async () => {
    // What note.com returned for a&b <x> "q" *z*_資料.txt (dev account, 2026-12-02)
    const filename = 'a&amp;b &lt;x&gt; "q" *z*_資料.txt';
    noteCom.answer(POST_ATTACHMENT, changed(UPLOAD, ["data", "filename"], filename));

    const inserted = await insertAttachment(session, ARTICLE_KEY, pdf);

    expect(inserted.filename).toBe('a&b <x> "q" *z*_資料.txt');
  });

  test("returns the file name without references to control characters", async () => {
    noteCom.answer(POST_ATTACHMENT, changed(UPLOAD, ["data", "filename"], "a&#1;b&#xfdd0;c&copy.txt"));

    expect((await insertAttachment(session, ARTICLE_KEY, pdf)).filename).toBe("abc©.txt");
  });

  test.each([ARTICLE_ID, "bad-key"])("a wrong article ID sends nothing: %s", async (articleId) => {
    const error = await noteApiError(() => insertAttachment(session, articleId, pdf));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(noteCom.calls).toEqual([]);
  });

  test("a missing file sends nothing", async () => {
    await noteApiError(() => insertAttachment(session, ARTICLE_KEY, join(directory, "missing.txt")));

    expect(noteCom.calls).toEqual([]);
  });

  test("a deleted article gets no upload", async () => {
    article.status = "deleted";

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
    expect(noteCom.calls).toEqual([GET_ARTICLE]);
  });

  test("another type is an error, and nothing is saved", async () => {
    // The other type named in the editor's JavaScript; its response is not recorded
    noteCom.answer(POST_ATTACHMENT, changed(UPLOAD, ["data", "type"], "note-slide"));

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.message).toBe(
      "アップロードしたファイルの種類が note-slide でした（attachment だけに対応しています）。" +
        `記事（${ARTICLE_KEY}）の本文は変えていません。1 日のアップロードの回数を 1 回使いました。`,
    );
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
  });

  test("the daily limit is raised with the message of note.com (Issue #500)", async () => {
    // The status and the body are those note.com returned at the limit (dev account, 2026-12-03)
    const reason = "1日にアップロードできるのは10回までです";
    noteCom.answer(POST_ATTACHMENT, { data: { error: reason } }, 500);

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(`Server error. Please try again later. (note.com: ${reason})`);
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
  });
});

describe("a failure of the upload", () => {
  test.each<[FetchFailure, string]>([
    ["TimeoutError", "ReadTimeout"],
    ["ECONNRESET", "ReadError"],
    ["EPROTO", "ReadError"],
    ["Malformed_HTTP_Response", "RemoteProtocolError"],
  ])("after sending, it may have used an upload of the day: %s", async (failure, type) => {
    noteCom.fail(POST_ATTACHMENT, failure);

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.cause).toBeInstanceOf(TransportError);
    expect(error.message).toContain(type);
    expect(error.message).toContain("届いた可能性");
    expect(error.message).toContain("1 日のアップロードの回数");
    expect(error.message).toContain("本文は変えていません");
    expect(error.details).toEqual({ article_key: ARTICLE_KEY, cause_type: type });
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
  });

  test.each<[string, number, string, string, number | undefined]>([
    ["bad gateway", 502, "<html>Bad Gateway</html>", "Server error", 502],
    ["no reason", 500, '{"data":{"error":""}}', "Server error", 500],
    ["not JSON", 200, "<html></html>", "JSON ではありません", 200],
    ["another shape", 200, '{"data":{"type":"attachment"}}', "data.embedded_content_key", undefined],
    ["a list", 200, "[]", "アップロードの応答", undefined],
  ])("an answer that does not tell may have used it too: %s", async (_name, status, text, reason, statusCode) => {
    noteCom.answerText(POST_ATTACHMENT, text, status);

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(reason);
    expect(error.message).toContain("届いた可能性");
    expect(error.message).toContain("1 日のアップロードの回数");
    expect(error.message).toContain(`記事（${ARTICLE_KEY}）の本文は変えていません`);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.details.status_code).toBe(statusCode);
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
  });

  test.each([
    ["HTTP 422", 422, "refused"],
    ["HTTP 413", 413, "<html>Too Large</html>"],
    ["HTTP 500 with a reason", 500, '{"error":{"code":"limit","message":"上限です"}}'],
    ["HTTP 200 with a reason", 200, '{"error":{"code":"limit","message":"上限です"}}'],
  ])("a refusal has no note: %s", async (_name, status, text) => {
    noteCom.answerText(POST_ATTACHMENT, text, status);

    const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

    expect(error.message).not.toContain("届いた可能性");
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
  });

  test.each<FetchFailure>(["ECONNREFUSED", "ENOTFOUND"])(
    "before sending, it is raised as it is: %s",
    async (failure) => {
      noteCom.fail(POST_ATTACHMENT, failure);

      const error = await errorOf(TransportError, () => insertAttachment(session, ARTICLE_KEY, pdf));

      expect(error.notSent).toBe(true);
      expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT]);
    },
  );
});

test.each<[string, (noteCom: NoteCom) => NoteCom, string]>([
  ["HTTP 500", (server) => server.answerText(POST_SAVE, "x", 500), "Server error"],
  [
    "the reason of note.com",
    (server) => server.answer(POST_SAVE, { error: { message: "保存できません" } }),
    "保存できません",
  ],
  ["the time limit", (server) => server.fail(POST_SAVE, "TimeoutError"), "ReadTimeout"],
])("a failed save tells how to use the uploaded file: %s", async (_name, failSave, cause) => {
  failSave(noteCom);

  const error = await noteApiError(() => insertAttachment(session, ARTICLE_KEY, pdf));

  expect(error.code).toBe(ErrorCode.API_ERROR);
  expect(error.message).toContain(cause);
  expect(error.message).toContain(ARTICLE_KEY);
  expect(error.message.split("\n")).toContain(LINE);
  expect(error.details.article_key).toBe(ARTICLE_KEY);
  // Neither the upload nor the save is tried again
  expect(noteCom.calls).toEqual([GET_ARTICLE, POST_ATTACHMENT, GET_ARTICLE, POST_SAVE]);
});

test.each([WIDGET, `<a href="${URL}">check.pdf</a>`, ""])("an attachment is not an embed: %#", async (content) => {
  const html = `<p>a</p>${figure(content)}<p>b</p>`;

  expect(await resolveEmbedKeys(session, html, ARTICLE_KEY)).toEqual({ html, failedUrls: [] });
  expect([...findEmbedFigures(html)]).toEqual([]);
  expect(findUnregisteredEmbedUrls(html, new Set())).toEqual([]);
  expect(noteCom.calls).toEqual([]);
});

describe("htmlToMarkdown", () => {
  const key = String(UPLOAD.data.embedded_content_key);

  test.each([
    ["html_for_embed, in note_draft.body", figure(WIDGET, `name="f0" id="f0" ${ATTRIBUTES}`), LINE],
    [
      // As recorded on the dev account (2026-12-02): note.com drops the div tags and the classes
      "data.body",
      figure(
        `   <a href="${URL}" rel="nofollow noopener">    <strong>check.pdf</strong> 2.14 KB  ` +
          "ファイルダウンロードについて      \n\nダウンロード\n   </a>   ",
      ),
      LINE,
    ],
    ["the short form", LINE, LINE],
    ["the short form with rel", figure(`<a href="${URL}" rel="nofollow noopener">check.pdf</a>`), LINE],
    ["the short form with rel first", figure(`<a rel="nofollow" href="${URL}">check.pdf</a>`), LINE],
    ["no link", figure(""), figure("")],
    ["no link and more attributes", figure("", `name="f0" id="f0" ${ATTRIBUTES} contenteditable="false"`), figure("")],
    [
      "another order of the attributes",
      figure(WIDGET, `embedded-content-key="${key}" id="f0" embedded-service="attachment" name="f0"`),
      LINE,
    ],
  ])("writes an attachment in one line: %s", (_name, html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });

  describe.each([
    ["widget", (name: string) => WIDGET.replace("check.pdf", () => name)],
    ["short form", (name: string) => `<a href="${URL}">${name}</a>`],
  ])("%s", (_form, contentOf) => {
    test.each([
      "a&lt;b&gt;.txt",
      "a &amp; b.txt",
      "a&amp;lt;b.txt",
      "a\"b'c.txt",
      "*a* _b_ `c` ~~d~~ [e](f).txt",
      "** [TOC] ^7203.txt",
      "確認 用.zip",
      "a__b__c.txt",
      "\\a.txt",
      "\ufdd0\ufdd00\ufdd0\ufdd0.txt",
    ])("keeps the symbols of the file name %j", (name) => {
      const expected = figure(`<a href="${URL}">${name}</a>`);

      const markdown = htmlToMarkdown(figure(contentOf(name)));

      expect(markdown).toBe(expected);
      expect(markdownToHtml(markdown)).toBe(expected);
    });
  });

  test("keeps quotes written as references", () => {
    const markdown = htmlToMarkdown(figure(`<a href="${URL}">a&quot;b&#39;c.txt</a>`));

    expect(markdown).toBe(figure(`<a href="${URL}">a"b'c.txt</a>`));
  });

  test.each(["note-slide", "youtube"])("keeps %s without a URL as HTML (Issue #475)", (service) => {
    const other = figure("", `embedded-service="${service}" embedded-content-key="${key}"`);

    expect(htmlToMarkdown(`<p>a</p>${other}`)).toBe(`a\n\n${other}`);
  });
});

describe("an attachment read as Markdown and saved again", () => {
  const withoutIds = (html: string): string => html.replace(/\s(?:name|id)="[^"]*"/gu, "");
  const savedAgain = (html: string): string => withoutIds(markdownToHtml(htmlToMarkdown(html)));
  const NEIGHBOURS = [
    "<p>a</p>",
    "<p>a<br>b</p>",
    "<ul><li><p>a</p></li></ul>",
    "<ol><li><p>a</p></li></ol>",
    "<ul><li><p>a</p><ol><li><p>b</p></li></ol></li></ul>",
    "<figure><blockquote><p>a</p></blockquote><figcaption>c</figcaption></figure>",
    "<h2>a</h2>",
    '<p style="text-align: center">a</p>',
    '<pre class="codeBlock"><code>a\n</code></pre>',
    '<figure><img src="https://assets.st-note.com/x.png" alt="" width="620" height="457" ' +
      'contenteditable="false" draggable="false"><figcaption></figcaption></figure>',
    LINE,
  ];

  describe.each(NEIGHBOURS)("stays after %s", (before) => {
    test.each(NEIGHBOURS)("and before %s", (after) => {
      expect(savedAgain(before + figure(WIDGET) + after)).toBe(before + LINE + after);
    });
  });

  test.each([
    `<ul><li><p>a</p>${LINE}</li><li><p>b</p></li></ul>`,
    `<ol><li>${LINE}</li><li><p>b</p></li></ol>`,
    `<figure><blockquote><p>a</p>${LINE}</blockquote><figcaption></figcaption></figure>`,
  ])("stays inside %s", (html) => {
    expect(savedAgain(html)).toBe(html);
  });
});
