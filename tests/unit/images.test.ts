import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, type Stats, truncateSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import {
  imageFigure,
  insertImageViaApi,
  MAX_IMAGE_SIZE,
  uploadBodyImage,
  uploadEyecatchImage,
  validateImageFile,
} from "../../src/api/images.ts";
import { ErrorCode } from "../../src/errors.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { denyFile } from "../helpers/denied_file.ts";
import { itemOf, loadNoteResponse } from "../helpers/fixtures.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  articleDetail,
  GET_ARTICLE,
  IMAGE_URL,
  keepArticle,
  POST_PRESIGNED,
  POST_S3,
  POST_SAVE,
  PRESIGNED_POST,
  presignedResponse,
} from "../helpers/note_article.ts";
import { type FetchFailure, fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const session = createSession();
const POST_EYECATCH = "POST /api/v1/image_upload/note_eyecatch";
const EYECATCH_URL = "https://assets.note.com/images/img_123456.jpg";
const CONTENT = "image-bytes";

/** Every function that sends an image. */
const UPLOADS = [
  ["eyecatch", (path: string) => uploadEyecatchImage(session, path, ARTICLE_KEY)],
  ["body", (path: string) => uploadBodyImage(session, path)],
  ["insert", (path: string) => insertImageViaApi(session, ARTICLE_KEY, path)],
] as const;

let noteCom: NoteCom;
let directory: string;

beforeEach(() => {
  noteCom = fakeNoteCom();
  directory = makeTempDir();
});

function makeFile(name: string, content = CONTENT): string {
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

describe("validateImageFile", () => {
  test.each([
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.png", "image/png"],
    ["a.gif", "image/gif"],
    ["a.PNG", "image/png"],
  ])("accepts %s as %s", async (name, contentType) => {
    expect(await validateImageFile(makeFile(name))).toBe(contentType);
  });

  test.each([".webp", ".WEBP"])("refuses %s with the advice to convert it (Issue #264)", async (extension) => {
    const path = makeFile(`test${extension}`);

    const error = await noteApiError(() => validateImageFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(
      `Invalid file format: ${extension}. note.com does not accept WebP images. ` +
        "Convert the file to JPEG or PNG. Allowed formats: .gif, .jpeg, .jpg, .png",
    );
    expect(error.details).toEqual({ file_path: path, extension });
  });

  test.each([
    ["test.bmp", ".bmp"],
    ["test.txt", ".txt"],
    ["test", ""],
  ])("refuses %s with the allowed formats", async (name, extension) => {
    const error = await noteApiError(() => validateImageFile(makeFile(name)));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`Invalid file format: ${extension}. Allowed formats: .gif, .jpeg, .jpg, .png`);
  });

  test.each(["/nonexistent/file.jpg", "a\0.jpg"])("does not find %p", async (path) => {
    const error = await noteApiError(() => validateImageFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`File not found: ${path}`);
  });

  test("accepts the largest size and refuses a larger file", async () => {
    const path = makeFile("test.jpg");
    truncateSync(path, 10 * 1024 * 1024);
    await validateImageFile(path);
    truncateSync(path, 10 * 1024 * 1024 + 1);

    const error = await noteApiError(() => validateImageFile(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe("File size (10485761 bytes) exceeds maximum allowed size (10485760 bytes)");
    expect(error.details).toEqual({ file_path: path, size: 10_485_761, max_size: MAX_IMAGE_SIZE });
  });
});

describe.each(UPLOADS)("before any request: %s", (_name, upload) => {
  test("a directory fails", async () => {
    const path = join(directory, "a.png");
    mkdirSync(path);

    const error = await noteApiError(() => upload(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`Path is a directory, not a file: ${path}`);
    expect(noteCom.calls).toEqual([]);
  });

  test("a special file fails without being read", async () => {
    const path = makeFile("a.png");
    const special = { size: 0, isFile: () => false, isDirectory: () => false } as unknown as Stats;
    spyOn(fsPromises, "stat").mockResolvedValue(special);
    const read = spyOn(fsPromises, "readFile");

    const error = await noteApiError(() => upload(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`Not a regular file: ${path}`);
    expect(read).not.toHaveBeenCalled();
    expect(noteCom.calls).toEqual([]);
  });

  test.each(["denied", "denied content"])("an unreadable file fails: %s (Issue #308)", async (kind) => {
    const path = join(directory, "a.png");
    denyFile(makeFile("a.png"), { onlyReading: kind === "denied content" });
    keepArticle(noteCom);

    const error = await noteApiError(() => upload(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toMatch(/^ファイルを読めません: .*a\.png（PermissionError: .+）$/u);
    expect(noteCom.calls.filter((call) => call !== GET_ARTICLE)).toEqual([]);
  });

  test("WebP fails (Issue #264)", async () => {
    const path = makeFile("a.webp");

    expect((await noteApiError(() => upload(path))).message).toContain("does not accept WebP");
    expect(noteCom.calls).toEqual([]);
  });

  test("an empty file fails", async () => {
    const path = makeFile("empty.png", "");

    const error = await noteApiError(() => upload(path));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(`File is empty: ${path}`);
    expect(noteCom.calls).toEqual([]);
  });
});

describe("the eyecatch", () => {
  test.each([
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.png", "image/png"],
    ["a.gif", "image/gif"],
    ["a.PNG", "image/png"],
  ])("sends %s as %s", async (name, contentType) => {
    noteCom.answer(POST_EYECATCH, { data: { key: "img_123456", url: EYECATCH_URL } });
    const path = makeFile(name);

    expect(await uploadEyecatchImage(session, path, "12345")).toBe(EYECATCH_URL);

    expect(noteCom.calls).toEqual([POST_EYECATCH]);
    const form = await noteCom.requestOf(POST_EYECATCH).formData();
    expect([...form.keys()]).toEqual(["note_id", "file"]);
    expect(form.get("note_id")).toBe("12345");
    await expectFile(form, name, contentType);
  });

  test("resolves a key to the numeric ID", async () => {
    keepArticle(noteCom);
    noteCom.answer(POST_EYECATCH, { data: { url: EYECATCH_URL } });

    await uploadEyecatchImage(session, makeFile("a.png"), ARTICLE_KEY);

    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_EYECATCH]);
    expect((await noteCom.requestOf(POST_EYECATCH).formData()).get("note_id")).toBe(ARTICLE_ID);
  });

  test("needs no key in the answer, and note.com returns none", async () => {
    noteCom.answer(POST_EYECATCH, { data: { url: EYECATCH_URL } });

    expect(await uploadEyecatchImage(session, makeFile("a.png"), "12345")).toBe(EYECATCH_URL);
  });

  test.each([
    ["no URL", { data: { key: "img_123456" } }, "data.url"],
    ["no data", { data: {} }, "data.url"],
    [
      "the reason of note.com",
      { error: { code: "invalid", message: "見出し画像は1280:670の縦横比の画像を設定してください" } },
      "見出し画像は1280:670の縦横比の画像を設定してください",
    ],
  ])("fails with %s", async (_name, response, expected) => {
    noteCom.answer(POST_EYECATCH, response);

    const error = await noteApiError(() => uploadEyecatchImage(session, makeFile("a.png"), "12345"));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(expected);
  });
});

async function expectFile(form: FormData, name: string, contentType: string): Promise<void> {
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("no file was sent");
  expect([file.name, file.type, await file.text()]).toEqual([name, contentType, CONTENT]);
}

describe("a body image", () => {
  test.each([
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.png", "image/png"],
    ["a.gif", "image/gif"],
    ["a.PNG", "image/png"],
  ])("sends %s to S3 as %s", async (name, contentType) => {
    keepArticle(noteCom);
    const path = makeFile(name);

    expect(await uploadBodyImage(session, path)).toBe(IMAGE_URL);

    expect(noteCom.calls).toEqual([POST_PRESIGNED, POST_S3]);
    expect([...(await noteCom.requestOf(POST_PRESIGNED).formData())]).toEqual([["filename", name]]);
    await expectFile(await noteCom.requestOf(POST_S3).formData(), name, contentType);
  });

  test("S3 gets every field in the received order, then the file (Issue #267)", async () => {
    const post = { ...PRESIGNED_POST, "x-amz-security-token": "session-token-123", "x-other": "" };
    noteCom.answer(POST_PRESIGNED, presignedResponse(post)).answerText(POST_S3, "", 204);

    await uploadBodyImage(session, makeFile("test.png"));

    const entries = [...(await noteCom.requestOf(POST_S3).formData())];
    expect(entries.slice(0, -1)).toEqual(Object.entries(post));
    expect(entries.at(-1)?.[0]).toBe("file");
  });

  test("S3 gets nothing of the session", async () => {
    keepArticle(noteCom);

    await uploadBodyImage(session, makeFile("test.png"));

    const { headers } = noteCom.requestOf(POST_S3);
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("x-xsrf-token")).toBeNull();
  });

  test("S3 is waited for as long as note.com (Issue #474)", async () => {
    keepArticle(noteCom);
    const send = spyOn(globalThis, "fetch");

    await uploadBodyImage(session, makeFile("a.png"));

    expect(send.mock.calls.map(([, options]) => options)).toMatchObject([{ timeout: 30_000 }, { timeout: 30_000 }]);
  });

  test("a failure of note.com is raised, and S3 gets nothing", async () => {
    noteCom.answerText(POST_PRESIGNED, "x", 500);

    const error = await noteApiError(() => uploadBodyImage(session, makeFile("a.png")));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(noteCom.calls).toEqual([POST_PRESIGNED]);
  });

  test("a failure of S3 is raised with its answer", async () => {
    noteCom.answer(POST_PRESIGNED, presignedResponse()).answerText(POST_S3, "<Error>AccessDenied</Error>", 403);

    const error = await noteApiError(() => uploadBodyImage(session, makeFile("a.png")));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe("Failed to upload image to S3: 403");
    expect(error.details).toEqual({ status: 403, response: "<Error>AccessDenied</Error>" });
  });

  test.each(["key", "policy", "x-amz-credential", "x-amz-algorithm", "x-amz-date", "x-amz-signature"])(
    "a missing S3 field is named: %s",
    async (field) => {
      const { [field]: _, ...post } = PRESIGNED_POST as Record<string, string>;
      noteCom.answer(POST_PRESIGNED, presignedResponse(post));

      const error = await noteApiError(() => uploadBodyImage(session, makeFile("a.png")));

      expect(error.code).toBe(ErrorCode.API_ERROR);
      expect(error.message).toContain("S3 field");
      expect(error.message).toContain(field);
      expect(noteCom.calls).toEqual([POST_PRESIGNED]);
    },
  );

  test("every missing S3 field is named if there are none", async () => {
    noteCom.answer(POST_PRESIGNED, presignedResponse({}));

    const error = await noteApiError(() => uploadBodyImage(session, makeFile("a.png")));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("data.post");
    expect(error.message).toContain("policy");
  });
});

describe("insertImageViaApi", () => {
  test("adds the image to what was saved during the upload", async () => {
    const article = keepArticle(noteCom, { title: "Test Article", body: "<p>Test body</p>" });
    const uploading = noteCom.hold(POST_S3);
    const insertion = insertImageViaApi(session, ARTICLE_KEY, makeFile("a.png"), "Test caption");
    await uploading.arrived;
    Object.assign(article, { title: "New title", body: "<p>New body</p>" });
    uploading.release();

    expect(await insertion).toEqual({
      articleId: ARTICLE_ID,
      articleKey: ARTICLE_KEY,
      imageUrl: IMAGE_URL,
      caption: "Test caption",
    });
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_PRESIGNED, POST_S3, GET_ARTICLE, POST_SAVE]);
    expect(noteCom.requestOf(POST_SAVE).url.searchParams.get("id")).toBe(ARTICLE_ID);
    expect(article.title).toBe("New title");
    expect(article.body).toStartWith("<p>New body</p><figure ");
    expect(article.body).toContain(`src="${IMAGE_URL}"`);
    expect(article.body).toContain("<figcaption>Test caption</figcaption>");
  });

  test("adds only the image to an emptied draft, not the published body", async () => {
    keepArticle(noteCom);
    noteCom.answer(GET_ARTICLE, articleDetail({ title: "T", body: "" }, { body: "<p>published</p>" }));

    await insertImageViaApi(session, ARTICLE_KEY, makeFile("a.png"));

    expect(String(itemOf(noteCom.requestOf(POST_SAVE).json(), "body"))).toMatch(/^<figure .*<\/figure>$/su);
  });

  test("keeps the draft edits of a published article (Issue #318)", async () => {
    const recorded = loadNoteResponse("note_detail_published_draft_edits.json");
    const key = String(recorded.data.key);
    keepArticle(noteCom);
    noteCom.answer(`GET /api/v3/notes/${key}`, recorded);

    await insertImageViaApi(session, key, makeFile("a.png"));

    const payload = noteCom.requestOf(POST_SAVE).json();
    expect(itemOf(payload, "name")).toBe(itemOf(recorded, "data", "note_draft", "name"));
    const draft = String(itemOf(recorded, "data", "note_draft", "body"));
    expect(itemOf(payload, "body")).toStartWith(`${draft}<figure name="`);
  });

  test("a failed upload is raised as it is, and nothing is saved", async () => {
    keepArticle(noteCom);
    noteCom.answerText(POST_PRESIGNED, "x", 500);

    const error = await noteApiError(() => insertImageViaApi(session, ARTICLE_KEY, makeFile("a.png")));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe("Server error. Please try again later.");
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_PRESIGNED]);
  });

  test("a missing file sends nothing", async () => {
    const error = await noteApiError(() => insertImageViaApi(session, "12345", "/nonexistent/file.jpg"));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain("File not found");
    expect(noteCom.calls).toEqual([]);
  });

  test("a numeric ID is refused before any request (Issue #147)", async () => {
    const error = await noteApiError(() => insertImageViaApi(session, "12345", makeFile("a.png")));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toContain("Numeric article ID");
    expect(error.message).toContain("n1234567890ab");
    expect(noteCom.calls).toEqual([]);
  });

  test.each([
    [400, ErrorCode.API_ERROR],
    [401, ErrorCode.NOT_AUTHENTICATED],
    [404, ErrorCode.ARTICLE_NOT_FOUND],
    [429, ErrorCode.RATE_LIMITED],
    [502, ErrorCode.API_ERROR],
  ])("HTTP %d for the article is raised as it is (Issue #474)", async (status, code) => {
    noteCom.answerText(GET_ARTICLE, "x", status);

    const error = await noteApiError(() => insertImageViaApi(session, ARTICLE_KEY, makeFile("a.png")));

    expect(error.code).toBe(code);
    expect(error.details.status_code).toBe(status);
    expect(noteCom.calls).toEqual([GET_ARTICLE]);
  });

  test.each<[string, FetchFailure | number, ErrorCode, string]>([
    ["the time limit", "TimeoutError", ErrorCode.API_ERROR, "ReadTimeout"],
    ["HTTP 429", 429, ErrorCode.RATE_LIMITED, "Rate limit"],
    ["HTTP 500", 500, ErrorCode.API_ERROR, "Server error"],
  ])("a failed save tells how to use the image: %s (Issue #474)", async (_name, failure, code, expected) => {
    keepArticle(noteCom);
    if (typeof failure === "number") noteCom.answerText(POST_SAVE, "x", failure);
    else noteCom.fail(POST_SAVE, failure);

    const error = await noteApiError(() => insertImageViaApi(session, ARTICLE_KEY, makeFile("a.png"), "図 <1>"));

    expect(error.code).toBe(code);
    expect(error.message).toContain(expected);
    expect(error.cause).toBeInstanceOf(Error);
    expect(error.details.article_key).toBe(ARTICLE_KEY);
    expect(error.message).toContain("画像はアップロード済みです");
    expect(error.message).toContain("保存できていない可能性");
    expect(error.message).toContain(`note_get_article(article_id='${ARTICLE_KEY}')`);
    expect(noteCom.calls).toEqual([GET_ARTICLE, POST_PRESIGNED, POST_S3, GET_ARTICLE, POST_SAVE]);
    const saved = markdownToHtml(error.message.split("\n").at(-1) ?? "");
    expect(saved).toContain(`src="${IMAGE_URL}"`);
    expect(saved).toContain("<figcaption>図 &lt;1&gt;</figcaption>");
  });
});

describe("imageFigure", () => {
  const ID = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";

  test.each([undefined, "キャプション"])("is the figure of note.com's editor with the caption %p", (caption) => {
    const figure = imageFigure("https://assets.note.com/images/img_789012.png", caption);

    const id = new RegExp(`^<figure name="(${ID})"`, "u").exec(figure)?.[1];
    expect(id).toBeDefined();
    expect(figure).toBe(
      `<figure name="${id}" id="${id}"><img src="https://assets.note.com/images/img_789012.png" alt="" ` +
        'width="620" height="457" contenteditable="false" draggable="false">' +
        `<figcaption>${caption ?? ""}</figcaption></figure>`,
    );
  });

  test.each([
    ["<script>alert('XSS')</script>", "&lt;script&gt;alert(&#x27;XSS&#x27;)&lt;/script&gt;"],
    ['Caption with "quotes" & <brackets>', "Caption with &quot;quotes&quot; &amp; &lt;brackets&gt;"],
  ])("escapes the caption %p", (caption, expected) => {
    expect(imageFigure(IMAGE_URL, caption)).toContain(`<figcaption>${expected}</figcaption>`);
  });

  test("escapes the URL", () => {
    expect(imageFigure('javascript:alert("XSS")')).toContain('src="javascript:alert(&quot;XSS&quot;)"');
  });
});
