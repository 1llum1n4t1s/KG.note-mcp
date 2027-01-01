import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as listing from "../../src/api/listing.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { ArticleStatus, createArticle } from "../../src/models.ts";
import { callTool } from "../e2e/helpers/tools.ts";
import { toolError } from "../helpers/rejection.ts";
import { connectClient, useSavedSession } from "../helpers/tool_client.ts";

/** Issue #476 */
beforeEach(() => useSavedSession());

describe("note_list_articles", () => {
  test.each([
    [ArticleStatus.DRAFT, "下書き"],
    [ArticleStatus.PUBLISHED, "公開済み"],
    [ArticleStatus.PRIVATE, "private"],
    [ArticleStatus.DELETED, "deleted"],
  ])("names the status %s", async (status, label) => {
    const article = createArticle({ id: "1", key: "n1", title: "題", body: "", status });
    spyOn(listing, "listArticles").mockResolvedValue({ articles: [article], total: 1, page: 1, hasMore: false });

    expect((await callTool("note_list_articles")).split("\n")).toContain(`  - [${label}] 題 (ID: 1、キー: n1)`);
  });

  test.each([
    [0, 1, 10, "記事が見つかりませんでした。"],
    [0, 2, 10, "記事が見つかりませんでした。"],
    [20, 3, 10, "ページ3には記事がありません。条件に合う記事は20件で、最後のページは2です。"],
    [21, 9, 10, "ページ9には記事がありません。条件に合う記事は21件で、最後のページは3です。"],
    [1, 2, 1, "ページ2には記事がありません。条件に合う記事は1件で、最後のページは1です。"],
  ])("tells a page after the last one from no articles: %d articles, page %d of %d", async (...given) => {
    const [total, page, limit, expected] = given;
    spyOn(listing, "listArticles").mockResolvedValue({ articles: [], total, page, hasMore: false });

    expect(await callTool("note_list_articles", { page, limit })).toBe(expected);
  });
});

describe("the status filter of note_list_articles", () => {
  const accepted = [...Object.values(ArticleStatus), "all"];
  const named = accepted.join("/");

  test.each(accepted)("accepts %s", async (status) => {
    spyOn(listing, "listArticles").mockResolvedValue({ articles: [], total: 0, page: 1, hasMore: false });

    expect(await callTool("note_list_articles", { status })).toBe("記事が見つかりませんでした。");
  });

  test("is described with every value it accepts", async () => {
    const { tools } = await (await connectClient()).listTools();
    const tool = tools.find(({ name }) => name === "note_list_articles");

    expect(tool?.inputSchema.properties?.status).toMatchObject({
      description: `フィルタするステータス（${named}）`,
    });
  });

  test("names every value it accepts when it refuses another", async () => {
    expect(await toolError(() => callTool("note_list_articles", { status: "archived" }))).toBe(
      `無効なステータスです: archived。${named}のいずれかを指定してください。`,
    );
  });
});

test.each(["name\n", "na\nme", "", "名前"])("note_set_username does not save a wrong name: %j", async (username) => {
  const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();

  expect(await toolError(() => callTool("note_set_username", { username }))).toBe(
    "無効なユーザー名です。英数字、アンダースコア、ハイフンのみ使用できます。",
  );
  expect(save).not.toHaveBeenCalled();
});

describe("the description of", () => {
  interface Described {
    readonly description: string;
    /** The description of an argument. */
    of(argument: string): string;
  }

  async function described(name: string): Promise<Described> {
    const { tools } = await (await connectClient()).listTools();
    const tool = tools.find((each) => each.name === name);
    const schemas = new Map<string, object>(Object.entries(tool?.inputSchema.properties ?? {}));
    return {
      description: tool?.description ?? "",
      of: (argument) => {
        const schema = schemas.get(argument);
        return schema !== undefined && "description" in schema ? String(schema.description) : "";
      },
    };
  }

  test("note_show_preview says that no window is shown by default", async () => {
    const { description } = await described("note_show_preview");

    expect(description).toContain("NOTE_MCP_TEST_HEADLESS=false");
    expect(description).toContain("画面には何も表示されません");
  });

  test.each(["note_get_article", "note_insert_body_image", "note_publish_article"])(
    "an ID that must be a key says so: %s",
    async (name) => {
      const articleId = (await described(name)).of("article_id");

      expect(articleId).toContain("記事のキー（例: n1234567890ab");
      expect(articleId).not.toContain("数値");
    },
  );

  test.each([
    ["note_update_article", "article_id"],
    ["note_upload_eyecatch", "note_id"],
  ])("an ID that may also be a number says so: %s", async (name, argument) => {
    expect((await described(name)).of(argument)).toContain("記事のキー（例: n1234567890ab）または数字のID");
  });

  test("note_set_username says that it is not normally used", async () => {
    const { description } = await described("note_set_username");

    expect(description).toContain("通常は使いません");
    expect(description).not.toContain("取得に失敗した場合に使用");
  });

  test("note_insert_body_image does not claim to use the editor", async () => {
    expect((await described("note_insert_body_image")).description).not.toContain("ProseMirror");
  });
});
