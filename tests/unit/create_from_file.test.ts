import "../isolation.ts";
import { beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as articles from "../../src/api/articles.ts";
import * as images from "../../src/api/images.ts";
import { ErrorCode, NoteAPIError, RefusedError, TransportError } from "../../src/errors.ts";
import { type Image, ImageType } from "../../src/models.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { callTool } from "../e2e/helpers/tools.ts";
import { DENIED_REASON, denyFile } from "../helpers/denied_file.ts";
import { captureLogs } from "../helpers/logs.ts";
import { keepArticle, POST_CREATE, POST_PRESIGNED, POST_SAVE } from "../helpers/note_article.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { toolError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { returnedDraft, useSavedSession } from "../helpers/tool_client.ts";

const KEY = "n1234567890ab";
const SESSION = createSession();
const UPLOADED_URL = "https://assets.st-note.com/uploaded.png";
const CREATED = ["✅ 下書きを作成しました", "   タイトル: t", "   記事ID: 123", `   記事キー: ${KEY}`];

let directory: string;
let create: Mock<typeof articles.createDraft>;
let update: Mock<typeof articles.updateArticle>;
let uploadBody: Mock<typeof images.uploadBodyImage>;
let uploadEyecatch: Mock<typeof images.uploadEyecatchImage>;

beforeEach(() => {
  directory = makeTempDir();
  useSavedSession(SESSION);
  create = spyOn(articles, "createDraft").mockResolvedValue(returnedDraft());
  update = spyOn(articles, "updateArticle").mockResolvedValue(returnedDraft());
  uploadBody = spyOn(images, "uploadBodyImage").mockResolvedValue(uploadedImage(ImageType.BODY));
  uploadEyecatch = spyOn(images, "uploadEyecatchImage").mockResolvedValue(uploadedImage(ImageType.EYECATCH));
});

function uploadedImage(imageType: ImageType): Image {
  return { key: "k", url: UPLOADED_URL, originalPath: "p", sizeBytes: 1, uploadedAt: 1, imageType };
}

/** Writes a file next to the Markdown file and returns its path. */
function writeFile(name: string, content = "\x89PNG"): string {
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

/** Calls the tool for a file with this text. */
function createFrom(markdown: string, args: Readonly<Record<string, unknown>> = {}): Promise<string> {
  return callTool("note_create_from_file", { file_path: writeFile("a.md", markdown), ...args });
}

const linesFrom = async (markdown: string, args?: Readonly<Record<string, unknown>>): Promise<readonly string[]> =>
  (await createFrom(markdown, args)).split("\n");

describe("the images of the body", () => {
  test("are uploaded, and the body is saved with their URLs under the key of the draft", async () => {
    const image = writeFile("test.png");

    const lines = await linesFrom('# Test\n\n![説明](./test.png "キャプション")\n');

    expect(lines).toEqual([...CREATED, "   アップロードした画像: 1件"]);
    // Only the session and the path: the draft's ID is not passed (Issue #384)
    expect(uploadBody.mock.calls).toEqual([[SESSION, image]]);
    expect(update.mock.calls).toEqual([
      [SESSION, KEY, { title: "Test", body: expect.stringContaining(`![説明](${UPLOADED_URL} "キャプション")`) }],
    ]);
    // Issue #273
    expect(markdownToHtml(update.mock.calls[0]?.[2].body ?? "")).toContain("<figcaption>キャプション</figcaption>");
  });

  test("save nothing more if there is none", async () => {
    expect(await linesFrom("# Test\n\nNo images here.")).toEqual(CREATED);
    expect(update).not.toHaveBeenCalled();
  });

  /** Issue #475 */
  test("in code are neither uploaded nor replaced", async () => {
    const image = writeFile("a(1).png");

    await createFrom("# T\n\n`![](b.png)` `![](a(1).png)`\n\n![](a(1).png)\n");

    expect(uploadBody.mock.calls).toEqual([[SESSION, image]]);
    expect(update.mock.calls[0]?.[2].body.trim()).toBe(`\`![](b.png)\` \`![](a(1).png)\`\n\n![](${UPLOADED_URL})`);
  });

  test("that fail are listed, and the others are kept", async () => {
    writeFile("ok.png");
    writeFile("ng.png");
    uploadBody
      .mockResolvedValueOnce(uploadedImage(ImageType.BODY))
      .mockRejectedValueOnce(new NoteAPIError({ code: ErrorCode.UPLOAD_FAILED, message: "S3 403" }));

    expect(await linesFrom("# T\n\n![](./ok.png)\n\n![](./ng.png)\n\n![](./missing.png)\n")).toEqual([
      ...CREATED,
      "   アップロードした画像: 1件",
      "   ⚠️ 画像アップロード失敗: 2件",
      "      - ./ng.png: S3 403",
      "      - ./missing.png: ファイルが見つかりません",
    ]);
  });

  test("with an encoded null character in the path are listed as missing", async () => {
    expect(await linesFrom("# T\n\n![](a%00.png)\n")).toContain("      - a%00.png: ファイルが見つかりません");
  });

  /** Issue #476 */
  test("refused by note.com are listed with its answer, which is not logged", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.answerText(POST_PRESIGNED, '{"title":"BODYSECRET"}', 422);
    uploadBody.mockRestore();
    writeFile("a.png");
    const logs = captureLogs();

    expect(await createFrom("# T\n\n![](a.png)\n")).toContain(
      'a.png: API request failed with status 422. Response: {"title":"BODYSECRET"}',
    );
    expect(logs.text).not.toContain("BODYSECRET");
  });

  test.each([
    [
      true,
      [
        "   ⚠️ 画像アップロード失敗: 1件",
        "      - file:///C:/a.png: file: の URL と別の PC のパスは開きません。" +
          "ファイルをこの PC にコピーし、そのパスを書いてください",
      ],
    ],
    [false, []],
  ])("that are never opened are listed if images are uploaded: %p", async (upload_images, listed) => {
    expect(await linesFrom("# T\n\n![](file:///C:/a.png)\n", { upload_images })).toEqual([...CREATED, ...listed]);
    expect(uploadBody).not.toHaveBeenCalled();
  });
});

describe("the eyecatch", () => {
  const MARKDOWN = "---\ntitle: Test\neyecatch: ./header.png\n---\n\nBody";

  test("is uploaded for the ID of the draft", async () => {
    const eyecatch = writeFile("header.png");

    expect(await linesFrom(MARKDOWN)).toEqual([...CREATED, "   アイキャッチ画像: アップロード完了"]);
    expect(uploadEyecatch.mock.calls).toEqual([[SESSION, eyecatch, "123"]]);
  });

  test("is not uploaded if images are not", async () => {
    writeFile("header.png");

    expect(await linesFrom(MARKDOWN, { upload_images: false })).toEqual(CREATED);
    expect(uploadEyecatch).not.toHaveBeenCalled();
  });

  test("that is missing is reported", async () => {
    expect(await linesFrom(MARKDOWN)).toEqual([
      ...CREATED,
      `   ⚠️ アイキャッチ画像アップロード失敗: ファイルが見つかりません: ${join(directory, "header.png")}`,
    ]);
    expect(uploadEyecatch).not.toHaveBeenCalled();
  });

  test("that is refused is reported with its name", async () => {
    writeFile("header.png");
    uploadEyecatch.mockRejectedValue(new RefusedError({ code: ErrorCode.API_ERROR, message: "Access denied" }));

    expect(await linesFrom(MARKDOWN)).toEqual([
      ...CREATED,
      "   ⚠️ アイキャッチ画像アップロード失敗: header.png: Access denied",
    ]);
  });

  test("whose answer tells nothing may have been set", async () => {
    writeFile("header.png");
    uploadEyecatch.mockRejectedValue(new NoteAPIError({ code: ErrorCode.API_ERROR, message: "Server error" }));

    expect(await linesFrom(MARKDOWN)).toEqual([
      ...CREATED,
      "   ⚠️ アイキャッチ画像アップロード失敗: header.png: Server error（設定された可能性があります）",
    ]);
  });
});

describe("images that note.com does not get", () => {
  beforeEach(() => {
    uploadBody.mockRestore();
    uploadEyecatch.mockRestore();
  });

  describe.each([true, false])("for lack of the permission, only to read: %p", (onlyReading) => {
    test("are listed with the reason", async () => {
      const noteCom = fakeNoteCom();
      const body = writeFile("body.png");
      denyFile(body, { onlyReading });

      expect(await linesFrom("# T\n\n![](./body.png)\n")).toEqual([
        ...CREATED,
        "   ⚠️ 画像アップロード失敗: 1件",
        `      - ./body.png: ファイルを読めません: ${body}（${DENIED_REASON}）`,
      ]);
      expect(noteCom.calls).toEqual([]);
    });

    test("are reported with the reason as the eyecatch", async () => {
      const noteCom = fakeNoteCom();
      const cover = writeFile("cover.png");
      denyFile(cover, { onlyReading });

      expect(await linesFrom("---\ntitle: T\neyecatch: ./cover.png\n---\n\n本文\n")).toEqual([
        ...CREATED,
        `   ⚠️ アイキャッチ画像アップロード失敗: cover.png: ファイルを読めません: ${cover}（${DENIED_REASON}）`,
      ]);
      expect(noteCom.calls).toEqual([]);
    });
  });

  /** Issue #264 */
  test("for their format are listed with the advice to convert them", async () => {
    const noteCom = fakeNoteCom();
    writeFile("body.webp", "RIFF");
    writeFile("cover.webp", "RIFF");
    const advice =
      "Invalid file format: .webp. note.com does not accept WebP images. " +
      "Convert the file to JPEG or PNG. Allowed formats: .gif, .jpeg, .jpg, .png";

    expect(await linesFrom("---\ntitle: T\neyecatch: ./cover.webp\n---\n\n![](./body.webp)\n")).toEqual([
      ...CREATED,
      "   ⚠️ 画像アップロード失敗: 1件",
      `      - ./body.webp: ${advice}`,
      `   ⚠️ アイキャッチ画像アップロード失敗: cover.webp: ${advice}`,
    ]);
    expect(update).not.toHaveBeenCalled();
    expect(noteCom.calls).toEqual([]);
  });
});

/** Issue #316 */
describe("a failure after the draft was created", () => {
  const BODY = "\n![](./ok.png)\n\n![](./next.png)\n";
  const LEFT = `下書き（${KEY}）は作成済みで、`;
  const PATHS_LEFT =
    `${LEFT}本文の画像はローカルのパスのまま残っています。` +
    `note_delete_draft(article_key='${KEY}') で削除してから作り直してください。`;
  const TIMEOUT = new TransportError("ConnectError", "timed out");

  beforeEach(() => {
    writeFile("ok.png");
    writeFile("next.png");
  });

  test("of an upload names the image and the draft", async () => {
    uploadBody.mockResolvedValueOnce(uploadedImage(ImageType.BODY)).mockRejectedValueOnce(TIMEOUT);

    const message = await toolError(() => createFrom(`# T\n${BODY}`));

    expect(message).toStartWith("エラー [api_error]: ConnectError: timed out");
    expect(message).toContain(`本文の画像（./next.png）のアップロードに失敗しました。${PATHS_LEFT}`);
    expect(update).not.toHaveBeenCalled();
  });

  test.each([
    ["api_error", "ConnectError: timed out", TIMEOUT],
    [
      "rate_limited",
      "Too many requests",
      new RefusedError({ code: ErrorCode.RATE_LIMITED, message: "Too many requests" }),
    ],
  ])("of the save keeps its code and names the draft: %s", async (code, reason, error) => {
    update.mockRejectedValue(error);

    const message = await toolError(() => createFrom(`# T\n${BODY}`));

    expect(message).toStartWith(`エラー [${code}]: ${reason}`);
    expect(message).toContain(`画像の URL を入れた本文の保存に失敗しました。${PATHS_LEFT}`);
  });

  test.each([
    ["the answer is lost", new TransportError("ReadTimeout", "timed out")],
    ["the answer tells nothing", new NoteAPIError({ code: ErrorCode.API_ERROR, message: "Server error" })],
  ])("of the save does not tell that the paths are left if %s", async (_, error) => {
    update.mockRejectedValue(error);

    const message = await toolError(() => createFrom(`# T\n${BODY}`));

    expect(message).toContain(`${LEFT}本文の画像はローカルのパスのまま残っている可能性があります。note_delete_draft(`);
  });

  test("of the eyecatch tells that the body is saved", async () => {
    uploadEyecatch.mockRejectedValue(TIMEOUT);

    const message = await toolError(() => createFrom(`---\ntitle: T\neyecatch: ./ok.png\n---\n${BODY}`));

    expect(message).toStartWith("エラー [api_error]: ConnectError: timed out");
    expect(message).toContain(
      `アイキャッチ画像（ok.png）のアップロードに失敗しました。${LEFT}本文は保存済みです。` +
        "アイキャッチは note_upload_eyecatch(note_id='123') で設定し直すか、" +
        `note_delete_draft(article_key='${KEY}') で削除してください。`,
    );
  });
});

test("an eyecatch whose answer is lost may have been set", async () => {
  writeFile("ok.png");
  uploadEyecatch.mockRejectedValue(new TransportError("ReadTimeout", "timed out"));

  const message = await toolError(() => createFrom("---\ntitle: T\neyecatch: ./ok.png\n---\n\n本文\n"));

  expect(message).toContain("本文は保存済みです。アイキャッチは設定された可能性があります。note_upload_eyecatch(");
});

/** Issue #324 */
describe("the tags of the front matter", () => {
  test("are not sent, and the result tells how to set them", async () => {
    writeFile("img.png");

    const lines = await linesFrom("---\ntitle: T\ntags:\n  - Python\n  - MCP\n---\n\n![](./img.png)\n");

    expect(lines[4]).toBe(
      "   タグ: Python, MCP（下書きには保存されません。" +
        "note_publish_article で article_id と file_path を渡すと、公開するときに付きます）",
    );
    expect(create.mock.calls[0]?.[1]).not.toHaveProperty("tags");
    expect(update.mock.calls[0]?.[2]).not.toHaveProperty("tags");
  });

  test("are not mentioned if there are none", async () => {
    expect(await createFrom("---\ntitle: T\n---\n\n本文\n")).not.toContain("タグ");
  });
});

/** Issue #475 */
test("a front matter that is no YAML creates no draft", async () => {
  const message = await toolError(() => createFrom("---\ntitle: a: b\n---\n\n# T\n\n本文\n"));

  expect(message).toStartWith("ファイル解析エラー: 先頭のフロントマターを YAML として読めません");
  expect(create).not.toHaveBeenCalled();
});

/** Issue #282 */
describe("the embeds that got no key", () => {
  const URLS = ["https://www.youtube.com/watch?v=a", "https://x.com/u/status/1"];
  const HEADER = "   ⚠️ 埋め込みのキー取得に失敗しました（埋め込みが表示されない可能性があります）:";

  test("at the creation are listed", async () => {
    create.mockResolvedValue(returnedDraft({ failedEmbedUrls: URLS }));

    const lines = await linesFrom(`# T\n\n${URLS[0]}\n`);

    expect(lines.slice(4, 7)).toEqual([HEADER, ...URLS.map((url) => `     - ${url}`)]);
    expect(lines[7]).toContain("もう一度実行");
  });

  test("at the save with the URLs of the images are listed instead", async () => {
    writeFile("img.png");
    create.mockResolvedValue(returnedDraft({ failedEmbedUrls: URLS }));
    update.mockResolvedValue(returnedDraft({ failedEmbedUrls: URLS.slice(1) }));

    const lines = await linesFrom("# T\n\n![](./img.png)\n");

    expect(lines.slice(5, 7)).toEqual([HEADER, `     - ${URLS[1]}`]);
    expect(lines.join("\n")).not.toContain(String(URLS[0]));
  });
});

test("the whole article reaches note.com", async () => {
  const noteCom = fakeNoteCom();
  const kept = keepArticle(noteCom);
  for (const mocked of [create, update, uploadBody, uploadEyecatch]) mocked.mockRestore();
  writeFile("img.png");

  const message = await createFrom("# 題\n\n**太字**\n\n![](./img.png)\n");

  expect(message).toContain("   アップロードした画像: 1件");
  expect(kept.title).toBe("題");
  expect(kept.body).toContain("<strong>太字</strong>");
  expect(kept.body).toContain('<img src="https://assets.note.com/images/img_789012.png"');
  expect(noteCom.requestsOf(POST_CREATE)).toHaveLength(1);
  expect(noteCom.requestsOf(POST_SAVE)).toHaveLength(2);
});
