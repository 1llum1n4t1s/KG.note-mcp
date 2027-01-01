import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { SessionManager } from "../../src/auth/session.ts";
import type { Session } from "../../src/models.ts";
import { afterTest } from "../helpers/after_test.ts";
import { toolError } from "../helpers/rejection.ts";
import { extractArticleKey } from "./helpers/article_helpers.ts";
import { createTestDraft } from "./helpers/drafts.ts";
import { EYECATCH_IMAGE_PATH, TEST_IMAGE_PATH } from "./helpers/images.ts";
import { realSession, removeSessionForTest, setUpE2e } from "./helpers/setup.ts";
import { E2E_TEST_PREFIX, e2eTitle } from "./helpers/titles.ts";
import { callTool } from "./helpers/tools.ts";

setUpE2e();

let session: Session;

beforeEach(async () => {
  session = await realSession();
});

describe("mcp_tools: the login", () => {
  /** Not note_set_username, which also changes the ID of the user. */
  const restoreAfterTest = (): void => afterTest(() => new SessionManager().save(session));

  test("note_check_auth tells the user name", async () => {
    expect(await callTool("note_check_auth")).toBe(`認証済みです。ユーザー名: ${session.username}`);
  });

  test("note_check_auth asks for a login without a session", async () => {
    await removeSessionForTest();
    expect(await callTool("note_check_auth")).toBe("未認証です。note_loginを使用してログインしてください。");
  });

  test("note_set_username saves the name", async () => {
    restoreAfterTest();
    const result = await callTool("note_set_username", { username: "test_user_e2e" });
    expect(result).toContain("設定");
    expect(result).toContain("test_user_e2e");
  });

  test("note_set_username refuses an invalid name", async () => {
    expect(await toolError(() => callTool("note_set_username", { username: "invalid@user!name" }))).toBe(
      "無効なユーザー名です。英数字、アンダースコア、ハイフンのみ使用できます。",
    );
  });

  test("note_logout deletes the session", async () => {
    const sessions = new SessionManager();
    expect(await sessions.hasSession()).toBe(true);
    restoreAfterTest();
    expect(await callTool("note_logout")).toContain("ログアウト");
    expect(await sessions.hasSession()).toBe(false);
  });
});

describe("mcp_tools: the articles", () => {
  test.each([{}, { status: "draft" }])("note_list_articles shows the articles of %j", async (args) => {
    expect(await callTool("note_list_articles", args)).toMatch(/^(?:記事一覧（|記事が見つかりませんでした。$)/);
  });

  test("a draft is created", async () => {
    const article = await createTestDraft();
    expect(article.id).not.toBe("");
    expect(article.key).not.toBe("");
    expect(article.title).toStartWith(E2E_TEST_PREFIX);
  });

  test("note_get_article shows the article", async () => {
    const { key, title } = await createTestDraft();
    const result = await callTool("note_get_article", { article_id: key });
    expect(result).toStartWith(`記事を取得しました。\n\nタイトル: ${title}\n`);
    expect(result).toContain("This is a test article created by E2E tests.");
  });

  test("note_update_article saves the title and the body", async () => {
    const { id, key, title } = await createTestDraft();
    const newTitle = `${title} - Updated`;
    const body = "# Updated Content\n\nThis article was updated by E2E test.";
    expect(await callTool("note_update_article", { article_id: id, title: newTitle, body })).toBe(
      `記事を更新しました。ID: ${id}`,
    );

    const saved = await callTool("note_get_article", { article_id: key });
    expect(saved).toStartWith(`記事を取得しました。\n\nタイトル: ${newTitle}\n`);
    expect(saved).toContain("This article was updated by E2E test.");
  });

  test("a draft is created, listed and deleted (Issue #383)", async () => {
    const title = e2eTitle("Lifecycle Test");
    const created = await callTool("note_create_draft", { title, body: "# Lifecycle Test\n\nCreated by E2E test." });
    const key = extractArticleKey(created);
    try {
      expect(created).toStartWith("下書きを作成しました。ID: ");
      // The new draft is taken to be on the first page
      expect(await callTool("note_list_articles", { status: "draft" })).toContain(title);
    } finally {
      const deleted = await callTool("note_delete_draft", { article_key: key, confirm: true });
      expect(deleted).toBe(`下書き記事「${title}」(${key})を削除しました。`);
    }
  });
});

describe("mcp_tools: images and the preview", () => {
  test("note_upload_eyecatch uploads an image", async () => {
    const { id } = await createTestDraft();
    const result = await callTool("note_upload_eyecatch", { file_path: EYECATCH_IMAGE_PATH, note_id: id });
    expect(result).toStartWith("アイキャッチ画像をアップロードしました。URL: ");
  });

  test("note_upload_body_image uploads an image", async () => {
    const result = await callTool("note_upload_body_image", { file_path: TEST_IMAGE_PATH });
    expect(result).toStartWith("本文用画像をアップロードしました。URL: ");
  });

  test("note_insert_body_image inserts an image", async () => {
    const { id, key } = await createTestDraft();
    const caption = "E2E Test Image";
    const result = await callTool("note_insert_body_image", { file_path: TEST_IMAGE_PATH, article_id: key, caption });
    expect(result).toStartWith(
      `画像を挿入しました。\n記事ID: ${id}、キー: ${key}、キャプション: ${caption}\n画像URL: `,
    );
  });

  test("note_show_preview opens the preview", async () => {
    const { key } = await createTestDraft();
    expect(await callTool("note_show_preview", { article_key: key })).toBe(
      `プレビューを表示しました。記事キー: ${key}`,
    );
  });

  test("note_upload_eyecatch refuses a file that does not exist", async () => {
    const { id } = await createTestDraft();
    const path = "/nonexistent/path/image.png";
    expect(await toolError(() => callTool("note_upload_eyecatch", { file_path: path, note_id: id }))).toBe(
      `エラー [invalid_input]: File not found: ${path}`,
    );
  });
});
