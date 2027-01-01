import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as articles from "../../src/api/articles.ts";
import * as attachments from "../../src/api/attachments.ts";
import * as deletion from "../../src/api/deletion.ts";
import * as images from "../../src/api/images.ts";
import * as listing from "../../src/api/listing.ts";
import * as previewApi from "../../src/api/preview.ts";
import * as publishing from "../../src/api/publishing.ts";
import * as auth from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import * as preview from "../../src/browser/preview.ts";
import { ErrorCode, NoteAPIError, TransportError } from "../../src/errors.ts";
import { ArticleStatus } from "../../src/models.ts";
import { callTool } from "../e2e/helpers/tools.ts";
import { useFileSession } from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";
import { toolError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { connectClient, returnedDraft, useSavedSession } from "../helpers/tool_client.ts";

// A failed tool is an MCP error, and an answer or a partly failed result is not (Issue #482). `callTool` throws the
// text of a result with `isError` as `ToolError` and returns the text of any other

type Arguments = Readonly<Record<string, unknown>>;

const KEY = "n1234567890ab";
const SESSION_INVALID = "セッションが無効です。note_loginでログインしてください。";

/** The tools that need a session, with the function of `src/api` or `src/browser` that each calls first. */
const SESSION_TOOLS: readonly (readonly [string, Arguments, (error: Error) => void])[] = [
  ["note_create_draft", { title: "t", body: "b" }, (e) => spyOn(articles, "createDraft").mockRejectedValue(e)],
  ["note_get_article", { article_id: KEY }, (e) => spyOn(articles, "getArticle").mockRejectedValue(e)],
  [
    "note_update_article",
    { article_id: KEY, title: "t", body: "b" },
    (e) => spyOn(articles, "updateArticle").mockRejectedValue(e),
  ],
  [
    "note_upload_eyecatch",
    { file_path: "a.png", note_id: "1" },
    (e) => spyOn(images, "uploadEyecatchImage").mockRejectedValue(e),
  ],
  ["note_upload_body_image", { file_path: "a.png" }, (e) => spyOn(images, "uploadBodyImage").mockRejectedValue(e)],
  [
    "note_insert_body_image",
    { file_path: "a.png", article_id: KEY },
    (e) => spyOn(images, "insertImageViaApi").mockRejectedValue(e),
  ],
  [
    "note_insert_attachment",
    { file_path: "a.pdf", article_id: KEY },
    (e) => spyOn(attachments, "insertAttachment").mockRejectedValue(e),
  ],
  ["note_show_preview", { article_key: KEY }, (e) => spyOn(preview, "showPreview").mockRejectedValue(e)],
  ["note_get_preview_html", { article_key: KEY }, (e) => spyOn(previewApi, "getPreviewHtml").mockRejectedValue(e)],
  ["note_publish_article", { article_id: KEY }, (e) => spyOn(publishing, "publishArticle").mockRejectedValue(e)],
  ["note_list_articles", {}, (e) => spyOn(listing, "listArticles").mockRejectedValue(e)],
  ["note_delete_draft", { article_key: KEY }, (e) => spyOn(deletion, "previewDraftDeletion").mockRejectedValue(e)],
  ["note_delete_all_drafts", {}, (e) => spyOn(deletion, "previewAllDraftsDeletion").mockRejectedValue(e)],
  ["note_create_from_file", { file_path: "a.md" }, (e) => spyOn(articles, "createDraft").mockRejectedValue(e)],
  ["note_set_username", { username: "u" }, (e) => spyOn(SessionManager.prototype, "save").mockRejectedValue(e)],
];

/** Writes a Markdown file to a new folder and returns its path. */
function writeMarkdown(text: string): string {
  const path = join(makeTempDir(), "a.md");
  writeFileSync(path, text);
  return path;
}

beforeEach(() => useSavedSession());

describe("a tool that needs a session", () => {
  test("is in the table of this file", async () => {
    const { tools } = await (await connectClient()).listTools();
    const named = SESSION_TOOLS.map(([name]) => name);

    expect(tools.map(({ name }) => name).toSorted()).toEqual(
      [...named, "note_login", "note_check_auth", "note_logout"].toSorted(),
    );
  });

  test.each(SESSION_TOOLS)("fails without one: %s", async (name, args) => {
    useSavedSession(null);

    expect(await toolError(() => callTool(name, args))).toBe(SESSION_INVALID);
  });

  test.each(SESSION_TOOLS)("fails with an expired one: %s", async (name, args) => {
    useSavedSession(createSession({ expiresAt: 1 }));

    expect(await toolError(() => callTool(name, args))).toBe(SESSION_INVALID);
  });

  test.each(SESSION_TOOLS)("reports one that cannot be read: %s", async (name, args) => {
    const error = new NoteAPIError({ code: ErrorCode.SESSION_CORRUPTED, message: "壊れています: /x/session.json" });
    spyOn(SessionManager.prototype, "load").mockRejectedValue(error);
    spyOn(SessionManager.prototype, "update").mockRejectedValue(error);

    expect(await toolError(() => callTool(name, args))).toBe(
      "エラー [session_corrupted]: 壊れています: /x/session.json",
    );
  });

  test.each(SESSION_TOOLS)("reports the error of the API with its code: %s", async (name, args, failWith) => {
    failWith(new NoteAPIError({ code: ErrorCode.ARTICLE_NOT_FOUND, message: "note.com のエラー" }));
    const given = name === "note_create_from_file" ? { file_path: writeMarkdown("# 題\n\n本文\n") } : args;

    expect(await toolError(() => callTool(name, given))).toBe("エラー [article_not_found]: note.com のエラー");
  });
});

/** Issue #476 */
test("the saved cookies are neither shown nor logged", async () => {
  const directory = await useFileSession({ saved: false });
  const stored = { cookies: "_note_session_v5=SECRETCOOKIE", user_id: "1", username: "u", created_at: 1 };
  writeFileSync(join(directory, "session.json"), JSON.stringify(stored));
  spyOn(SessionManager.prototype, "load").mockRestore();
  const logs = captureLogs();

  const message = await toolError(() => callTool("note_get_article", { article_id: KEY }));

  expect(message).toStartWith("エラー [session_corrupted]: ");
  expect(logs.text).toContain("NoteAPIError in note_get_article: code=session_corrupted");
  expect(logs.text).toContain("Error calling tool 'note_get_article'");
  expect(message + logs.text).not.toContain("SECRETCOOKIE");
});

describe("a tool that needs no session", () => {
  const corrupted = new NoteAPIError({ code: ErrorCode.SESSION_CORRUPTED, message: "壊れています" });

  test.each([
    ["note_login", () => spyOn(auth, "loginWithBrowser").mockRejectedValue(corrupted)],
    ["note_check_auth", () => spyOn(SessionManager.prototype, "load").mockRejectedValue(corrupted)],
    ["note_logout", () => spyOn(SessionManager.prototype, "clear").mockRejectedValue(corrupted)],
  ])("reports an error with its code: %s", async (name, fail) => {
    fail();

    expect(await toolError(() => callTool(name))).toBe("エラー [session_corrupted]: 壊れています");
  });
});

describe("an error that is no NoteAPIError", () => {
  test("is reported with the name of the tool, and logged", async () => {
    spyOn(articles, "getArticle").mockRejectedValue(new Error("unexpected"));
    const logs = captureLogs();

    expect(await toolError(() => callTool("note_get_article", { article_id: KEY }))).toBe(
      "Error calling tool 'note_get_article': unexpected",
    );
    expect(logs.text).toContain("Error: unexpected");
  });

  test("is reported as a timeout if the answer of note.com did not come", async () => {
    spyOn(articles, "getArticle").mockRejectedValue(new TransportError("ReadTimeout", "The request timed out"));

    expect(await toolError(() => callTool("note_get_article", { article_id: KEY }))).toBe(
      "Upstream request timed out, please retry",
    );
  });
});

describe("wrong arguments", () => {
  test("of an unknown tool", async () => {
    expect(await toolError(() => callTool("note_unknown"))).toBe("Unknown tool: 'note_unknown'");
  });

  test.each<[string, Arguments, readonly string[]]>([
    [
      "missing",
      { title: "t" },
      ["1 validation error for call[note_create_draft]", "body", "  Missing required argument"],
    ],
    [
      "unknown",
      { title: "t", body: "b", draft: true },
      ["1 validation error for call[note_create_draft]", "draft", "  Unexpected keyword argument"],
    ],
    [
      "of another type",
      { title: 1, body: null, tags: ["a", 2] },
      [
        "3 validation errors for call[note_create_draft]",
        "title",
        "  Input should be a valid string",
        "body",
        "  Input should be a valid string",
        "tags.1",
        "  Input should be a valid string",
      ],
    ],
    [
      "no list",
      { title: "t", body: "b", tags: "a" },
      ["1 validation error for call[note_create_draft]", "tags", "  Input should be a valid list"],
    ],
  ])("are all named: %s", async (_id, args, lines) => {
    const create = spyOn(articles, "createDraft");

    expect(await toolError(() => callTool("note_create_draft", args))).toBe(lines.join("\n"));
    expect(create).not.toHaveBeenCalled();
  });

  test("the status of note_list_articles", async () => {
    const list = spyOn(listing, "listArticles");

    expect(await toolError(() => callTool("note_list_articles", { status: "x" }))).toBe(
      "無効なステータスです: x。draft/published/allのいずれかを指定してください。",
    );
    expect(list).not.toHaveBeenCalled();
  });

  test.each([{}, { title: "t" }, { body: "b" }])("publishing no article: %j", async (args) => {
    const publish = spyOn(publishing, "publishNewArticle");

    expect(await toolError(() => callTool("note_publish_article", args))).toBe(
      "article_idまたは（titleとbody）のいずれかを指定してください。",
    );
    expect(publish).not.toHaveBeenCalled();
  });

  test.each([
    ["note_publish_article", { article_id: KEY }],
    ["note_create_from_file", {}],
  ])("a file that cannot be read: %s", async (name, args) => {
    const publish = spyOn(publishing, "publishArticle");
    const create = spyOn(articles, "createDraft");
    const missing = join(makeTempDir(), "missing.md");
    const untitled = writeMarkdown("本文だけ");

    expect(await toolError(() => callTool(name, { ...args, file_path: missing }))).toBe(
      `ファイルが見つかりません: ${missing}`,
    );
    expect(await toolError(() => callTool(name, { ...args, file_path: untitled }))).toBe(
      `ファイル解析エラー: タイトルが見つかりません: ${untitled}`,
    );
    expect(publish).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe("a partly failed result", () => {
  /** Makes the deletion end with this many drafts deleted, refused, and left because they were published. */
  function answerBulk(deleted: number, failed: number, kept = 0): void {
    const gone = { articleId: "1", articleKey: "n1", title: "消えた" };
    const left = { articleId: "2", articleKey: "n2", title: "残った", error: "拒否" };
    const published = { articleId: "3", articleKey: "n3", title: "公開された", status: ArticleStatus.PUBLISHED };
    spyOn(deletion, "deleteAllDrafts").mockResolvedValue({
      success: failed === 0,
      totalCount: deleted + failed + kept,
      deletedCount: deleted,
      failedCount: failed,
      deletedArticles: Array(deleted).fill(gone),
      failedArticles: Array(failed).fill(left),
      keptArticles: Array(kept).fill(published),
      message: "まとめ",
    });
  }

  const deleteAll = (): Promise<string> => callTool("note_delete_all_drafts", { confirm: true });

  test.each([
    [1, 1, 0, "まとめ\n\n削除成功:\n  - 消えた\n\n削除失敗:\n  - 残った: 拒否"],
    [1, 0, 0, "まとめ\n\n削除成功:\n  - 消えた"],
    [0, 0, 0, "まとめ"],
    [0, 0, 1, "まとめ\n\n下書きではなくなっていたため残した記事:\n  - 公開された"],
    [
      1,
      1,
      1,
      "まとめ\n\n削除成功:\n  - 消えた\n\n下書きではなくなっていたため残した記事:\n  - 公開された\n\n削除失敗:\n  - 残った: 拒否",
    ],
  ])("of the bulk deletion is no error: %d deleted, %d failed, %d kept", async (deleted, failed, kept, expected) => {
    answerBulk(deleted, failed, kept);

    expect(await deleteAll()).toBe(expected);
  });

  test("of the bulk deletion is an error if nothing was deleted", async () => {
    answerBulk(0, 1);

    expect(await toolError(deleteAll)).toBe("まとめ\n\n削除失敗:\n  - 残った: 拒否");
  });

  test("of a created draft is no error", async () => {
    const draft = returnedDraft({ failedEmbedUrls: ["https://www.python.org/"] });
    spyOn(articles, "createDraft").mockResolvedValue(draft);
    const source = writeMarkdown("# 題\n\n![x](./missing.png)\n");

    const fromFile = await callTool("note_create_from_file", { file_path: source });
    const created = await callTool("note_create_draft", { title: "題", body: "b" });

    expect(fromFile.split("\n")).toContain("      - ./missing.png: ファイルが見つかりません");
    expect(created.split("\n")).toContain("  - https://www.python.org/");
  });
});
