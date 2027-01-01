import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as articles from "../../src/api/articles.ts";
import * as deletion from "../../src/api/deletion.ts";
import * as listing from "../../src/api/listing.ts";
import * as previewApi from "../../src/api/preview.ts";
import * as publishing from "../../src/api/publishing.ts";
import * as auth from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import * as preview from "../../src/browser/preview.ts";
import { ErrorCode, NoteAPIError } from "../../src/errors.ts";
import { type Article, ArticleStatus } from "../../src/models.ts";
import { createServer } from "../../src/server.ts";
import * as fileParser from "../../src/utils/file_parser.ts";
import { callTool } from "../e2e/helpers/tools.ts";
import { setEnv } from "../helpers/after_test.ts";
import { useFileSession } from "../helpers/capture.ts";
import { FakeChromium } from "../helpers/fake_chromium.ts";
import { changed, loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  keepArticle,
  POST_ATTACHMENT,
  POST_CREATE,
  POST_SAVE,
} from "../helpers/note_article.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { answerPages, listedNote, noteKey } from "../helpers/note_list.ts";
import { toolError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { connectClient, returnedDraft, useSavedSession } from "../helpers/tool_client.ts";

const KEY = "n1234567890ab";
const SESSION = createSession();

beforeEach(() => useSavedSession(SESSION));

/** Writes a file to a new folder and returns its path. */
function writeFile(name: string, content: string): string {
  const path = join(makeTempDir(), name);
  writeFileSync(path, content);
  return path;
}

describe("the investigator mode", () => {
  const toolNames = async (): Promise<readonly string[]> =>
    (await (await connectClient()).listTools()).tools.map(({ name }) => name);

  test.each([undefined, "0", "true"])("is off with INVESTIGATOR_MODE=%s", async (value) => {
    setEnv("INVESTIGATOR_MODE", value);

    const names = await toolNames();

    expect(names).toContain("note_login");
    expect(names).not.toContain("investigator_start_capture");
  });

  /** Issue #405 */
  test("needs the place of the file session", () => {
    setEnv("INVESTIGATOR_MODE", "1");
    setEnv("USE_FILE_SESSION", undefined);

    expect(createServer).toThrow("USE_FILE_SESSION=1 NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>");
  });

  test("adds its tools with one", async () => {
    setEnv("INVESTIGATOR_MODE", "1");
    await useFileSession({ saved: false });

    expect(await toolNames()).toContain("investigator_start_capture");
  });
});

/** Issue #311 */
describe("note_login", () => {
  test("saves the session", async () => {
    const session = createSession({ username: "logged_in_user" });
    const login = spyOn(auth, "loginWithBrowser").mockResolvedValue(session);
    const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();

    expect(await callTool("note_login")).toBe("ログインに成功しました。ユーザー名: logged_in_user");
    expect(login).toHaveBeenCalledWith({ timeout: 300, signal: expect.any(AbortSignal) });
    expect(save.mock.calls).toEqual([[session]]);
  });

  test("saves nothing when it fails", async () => {
    const error = new NoteAPIError({ code: ErrorCode.API_ERROR, message: "ログインに失敗しました" });
    spyOn(auth, "loginWithBrowser").mockRejectedValue(error);
    const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();

    expect(await toolError(() => callTool("note_login"))).toBe("エラー [api_error]: ログインに失敗しました");
    expect(save).not.toHaveBeenCalled();
  });

  test("ends its wait when the client cancels the call", async () => {
    const waiting = Promise.withResolvers<AbortSignal>();
    spyOn(auth, "loginWithBrowser").mockImplementation(async ({ signal } = {}) => {
      if (signal === undefined) throw new Error("No signal was passed");
      waiting.resolve(signal);
      return await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    const client = await connectClient();
    const cancel = new AbortController();
    const logs = captureLogs();

    const call = client.callTool({ name: "note_login" }, undefined, { signal: cancel.signal });
    const signal = await waiting.promise;
    cancel.abort(new Error("no longer needed"));

    await expect(call).rejects.toThrow("no longer needed");
    while (!signal.aborted) await Bun.sleep(1);
    expect(logs.records).toEqual([]);
  });
});

describe("note_logout", () => {
  let fake: FakeChromium;

  beforeEach(() => {
    fake = new FakeChromium();
  });

  test("closes the open browser after the session is deleted", async () => {
    await fake.manager.getPage();
    const clear = spyOn(SessionManager.prototype, "clear").mockImplementation(async () => {
      expect(fake.browser(0).closed).toBe(0);
    });

    expect(await callTool("note_logout")).toBe("ログアウトしました。");
    expect(clear).toHaveBeenCalledTimes(1);
    expect(fake.browser(0).closed).toBe(1);
  });

  test("starts no browser", async () => {
    spyOn(SessionManager.prototype, "clear").mockResolvedValue();

    expect(await callTool("note_logout")).toBe("ログアウトしました。");
    expect(fake.browsers).toEqual([]);
  });

  test("keeps the browser when the session cannot be deleted", async () => {
    await fake.manager.getPage();
    const error = new NoteAPIError({ code: ErrorCode.SESSION_CORRUPTED, message: "消せません" });
    spyOn(SessionManager.prototype, "clear").mockRejectedValue(error);

    expect(await toolError(() => callTool("note_logout"))).toBe("エラー [session_corrupted]: 消せません");
    expect(fake.browser(0).closed).toBe(0);
  });

  test("tells that the session is deleted when the browser cannot be closed", async () => {
    await fake.manager.getPage();
    fake.browser(0).onClose = () => {
      throw new Error("driver gone");
    };
    const clear = spyOn(SessionManager.prototype, "clear").mockResolvedValue();

    expect(await toolError(() => callTool("note_logout"))).toBe(
      "ログアウトしました（保存したセッションは削除済みです）。" +
        "ただし、プレビュー用のブラウザを閉じられませんでした: Error: driver gone",
    );
    expect(clear).toHaveBeenCalledTimes(1);
  });

  test("is refused during a login, which would save a session right after", async () => {
    const clear = spyOn(SessionManager.prototype, "clear").mockResolvedValue();
    const done = Promise.withResolvers<void>();
    const login = fake.manager.runLogin(() => done.promise);

    expect(await toolError(() => callTool("note_logout"))).toBe(
      "エラー [login_in_progress]: " +
        "ログイン中のため、実行できません。ログインが終わってから、もう一度実行してください。",
    );
    expect(clear).not.toHaveBeenCalled();

    done.resolve();
    await login;
    expect(await callTool("note_logout")).toBe("ログアウトしました。");
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

test("note_set_username keeps the rest of the session", async () => {
  const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();

  expect(await callTool("note_set_username", { username: "new-name_1" })).toBe(
    "ユーザー名を 'new-name_1' に設定しました。",
  );
  const { cookies, expiresAt, createdAt } = SESSION;
  expect(save.mock.calls).toEqual([
    [createSession({ cookies, expiresAt, createdAt, userId: "new-name_1", username: "new-name_1" })],
  ]);
});

describe("note_set_username at the same time as", () => {
  const setUsername = (): Promise<string> => callTool("note_set_username", { username: "renamed" });

  beforeEach(async () => {
    spyOn(SessionManager.prototype, "load").mockRestore();
    spyOn(SessionManager.prototype, "update").mockRestore();
    await useFileSession();
  });

  test("note_logout leaves no session", async () => {
    new FakeChromium();

    const [, loggedOut] = await Promise.allSettled([setUsername(), callTool("note_logout")]);

    expect(loggedOut).toMatchObject({ status: "fulfilled" });
    expect(await new SessionManager().load()).toBeNull();
  });

  test("the end of note_login leaves the cookies of the login", async () => {
    const cookies = { _note_session_v5: "of the login" };
    spyOn(auth, "loginWithBrowser").mockResolvedValue(createSession({ cookies }));

    await Promise.all([setUsername(), callTool("note_login")]);

    expect((await new SessionManager().load())?.cookies).toEqual(cookies);
  });
});

/** Issue #137 */
test("note_list_articles shows the keys, which the preview needs, and the IDs", async () => {
  const listed = [
    returnedDraft({ id: "123456789", key: "n1234567890ab", title: "一つ目" }),
    returnedDraft({ id: "987654321", key: "nfedcba098765", title: "二つ目", status: ArticleStatus.PUBLISHED }),
  ];
  const list = spyOn(listing, "listArticles").mockResolvedValue({ articles: listed, total: 5, page: 2, hasMore: true });

  expect(await callTool("note_list_articles", { status: "draft", page: "2", limit: 2 })).toBe(
    [
      "記事一覧（5件中2件、ページ2）:",
      "  - [下書き] 一つ目 (ID: 123456789、キー: n1234567890ab)",
      "  - [公開済み] 二つ目 (ID: 987654321、キー: nfedcba098765)",
      "  （続きはpage=3で取得できます）",
    ].join("\n"),
  );
  expect(list.mock.calls).toEqual([[SESSION, { status: ArticleStatus.DRAFT, page: 2, limit: 2 }]]);
});

test("note_get_article shows the article", async () => {
  const article = returnedDraft({ title: "題", body: "本文", status: ArticleStatus.PUBLISHED, tags: ["a", "b"] });
  spyOn(articles, "getArticle").mockResolvedValue(article);

  expect(await callTool("note_get_article", { article_id: KEY })).toBe(
    "記事を取得しました。\n\nタイトル: 題\nステータス: published\nタグ: a, b\n\n本文:\n本文",
  );
});

describe("note_publish_article", () => {
  const published = returnedDraft({ status: ArticleStatus.PUBLISHED, url: `https://note.com/user/n/${KEY}` });
  const PUBLISHED_TEXT = `記事を公開しました。ID: 123、URL: https://note.com/user/n/${KEY}`;

  test.each([
    ["the tags of the file", "tags:\n  - Python\n  - MCP\n", {}, ["Python", "MCP"]],
    ["no tags if the file has none", "", {}, []],
    ["the given tags rather than those of the file", "tags:\n  - Python\n", { tags: ["a", "b"] }, ["a", "b"]],
    ["no tags if an empty list is given", "tags:\n  - Python\n", { tags: [] }, []],
  ])("publishes a draft with %s", async (_id, frontMatter, args, expected) => {
    const publish = spyOn(publishing, "publishArticle").mockResolvedValue(published);
    const parse = spyOn(fileParser, "parseMarkdownFile");
    const file = writeFile("a.md", `---\ntitle: T\n${frontMatter}---\n\n本文`);

    expect(await callTool("note_publish_article", { article_id: KEY, file_path: file, ...args })).toBe(PUBLISHED_TEXT);
    expect(publish.mock.calls).toEqual([[SESSION, KEY, expected]]);
    expect(parse).toHaveBeenCalledTimes("tags" in args ? 0 : 1);
  });

  test("keeps the tags of the draft if neither tags nor a file is given", async () => {
    const publish = spyOn(publishing, "publishArticle").mockResolvedValue({ ...published, url: null });

    expect(await callTool("note_publish_article", { article_id: KEY })).toBe("記事を公開しました。ID: 123");
    expect(publish.mock.calls).toEqual([[SESSION, KEY, undefined]]);
  });

  test("does not read the file for a new article", async () => {
    const publish = spyOn(publishing, "publishNewArticle").mockResolvedValue(published);
    const parse = spyOn(fileParser, "parseMarkdownFile");
    const file = writeFile("a.md", "---\ntitle: File\ntags:\n  - FileTag\n---\n\nFile");

    expect(await callTool("note_publish_article", { title: "T", body: "B", file_path: file })).toBe(PUBLISHED_TEXT);
    expect(publish.mock.calls).toEqual([[SESSION, { title: "T", body: "B", tags: [] }]]);
    expect(parse).not.toHaveBeenCalled();
  });

  /** Issue #470 */
  test.each([{ title: "New" }, { body: "New" }, { title: "New", body: "New" }, { title: "" }])(
    "publishes nothing if a draft and %j are given, which would be ignored",
    async (args) => {
      const publish = spyOn(publishing, "publishArticle").mockResolvedValue(published);

      const message = await toolError(() => callTool("note_publish_article", { article_id: KEY, ...args }));

      expect(message).toStartWith("エラー [invalid_input]: ");
      expect(message).toContain("note_update_article");
      expect(publish).not.toHaveBeenCalled();
    },
  );
});

const DRAFT_TOOLS: readonly (readonly [
  string,
  "createDraft" | "updateArticle",
  Readonly<Record<string, string>>,
  string,
])[] = [
  ["note_create_draft", "createDraft", { title: "t", body: "b" }, `下書きを作成しました。ID: 123、キー: ${KEY}`],
  ["note_update_article", "updateArticle", { article_id: KEY, title: "t", body: "b" }, "記事を更新しました。ID: 123"],
];

describe("the tools that save a draft", () => {
  /** Issue #282 */
  test.each(DRAFT_TOOLS)("list the embeds that got no key: %s", async (name, api, args, saved) => {
    const failedEmbedUrls = ["https://www.youtube.com/watch?v=a", "https://x.com/u/status/1"];
    spyOn(articles, api).mockResolvedValue(returnedDraft({ failedEmbedUrls }));

    const [first, header, ...lines] = (await callTool(name, args)).split("\n");
    const advice = lines.pop();

    expect(first).toBe(saved);
    expect(header).toBe("⚠️ 埋め込みのキー取得に失敗しました（埋め込みが表示されない可能性があります）:");
    expect(lines).toEqual(failedEmbedUrls.map((url) => `  - ${url}`));
    // Issue #262: how to make it a link; Issue #457: registering can succeed the next time
    for (const part of ["<URL>", "リンク", "note_update_article", "もう一度実行"]) expect(advice).toContain(part);
  });

  /** Issue #324 */
  test.each(DRAFT_TOOLS)("refuse tags, which note.com does not save: %s", async (name, api, args) => {
    const save = spyOn(articles, api).mockResolvedValue(returnedDraft());

    const message = await toolError(() => callTool(name, { ...args, tags: ["a"] }));

    expect(message).toStartWith("エラー [invalid_input]: ");
    expect(message).toContain("note_publish_article");
    expect(save).not.toHaveBeenCalled();
  });

  describe.each([[null], [[]]])("with the tags %j", (tags) => {
    test.each(DRAFT_TOOLS)("save: %s", async (name, api, args, saved) => {
      const save = spyOn(articles, api).mockResolvedValue(returnedDraft({ tags: ["a"] }));

      // Not even the tags the article has are shown, as they were not saved
      expect(await callTool(name, { ...args, tags })).toBe(saved);
      expect(save).toHaveBeenCalledTimes(1);
    });
  });

  /** Issue #340 */
  test("tell that the draft may exist when the answer to the creation does not come", async () => {
    fakeNoteCom().fail(POST_CREATE, "TimeoutError");

    expect(await toolError(() => callTool("note_create_draft", { title: "題", body: "本文" }))).toBe(
      "エラー [api_error]: ReadTimeout: The request timed out。" +
        "下書きが作成されたか分かりません。" +
        "note_list_articles(status='draft') で「題」の下書きを確かめ、" +
        "あれば note_update_article で本文を保存するか、note_delete_draft で削除してください。",
    );
  });

  test("name the draft that is left when its body cannot be saved", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.answer(POST_SAVE, {}, 422);

    // The visual-check skill finds the draft to delete by these words
    expect(await toolError(() => callTool("note_create_draft", { title: "題", body: "本文" }))).toContain(
      `下書き（${ARTICLE_KEY}）`,
    );
  });
});

describe("the deletion", () => {
  const draft = { articleId: "1", articleKey: KEY, title: "題" };

  test.each([{}, { confirm: false }, { confirm: "false" }])("of a draft only shows it with %j", async (args) => {
    const remove = spyOn(deletion, "deleteDraft");
    spyOn(deletion, "previewDraftDeletion").mockResolvedValue({
      articleId: "1",
      articleKey: KEY,
      articleTitle: "題",
      status: ArticleStatus.DRAFT,
      message: "削除しますか？",
    });

    expect(await callTool("note_delete_draft", { article_key: KEY, ...args })).toBe(
      `削除対象の記事:\n  タイトル: 題\n  キー: ${KEY}\n  ステータス: draft\n\n削除しますか？`,
    );
    expect(remove).not.toHaveBeenCalled();
  });

  test("of a draft is done when it is confirmed", async () => {
    const remove = spyOn(deletion, "deleteDraft").mockResolvedValue({
      success: true,
      articleId: "1",
      articleKey: KEY,
      articleTitle: "題",
      message: "削除しました",
    });

    expect(await callTool("note_delete_draft", { article_key: KEY, confirm: true })).toBe("削除しました");
    expect(remove.mock.calls).toEqual([[SESSION, KEY]]);
  });

  test.each([
    [0, [], "ありません", "ありません"],
    [1, [draft], "削除しますか？", `削除対象の下書き記事（1件）:\n  - 題 (キー: ${KEY})\n\n削除しますか？`],
    [
      3,
      [draft],
      "削除しますか？",
      `削除対象の下書き記事（3件）:\n  - 題 (キー: ${KEY})\n  ... 他 2件\n\n削除しますか？`,
    ],
  ])("of all drafts only shows them by default: %d", async (totalCount, shown, message, expected) => {
    const remove = spyOn(deletion, "deleteAllDrafts");
    spyOn(deletion, "previewAllDraftsDeletion").mockResolvedValue({ totalCount, articles: shown, message });

    expect(await callTool("note_delete_all_drafts")).toBe(expected);
    expect(remove).not.toHaveBeenCalled();
  });

  /** Issue #374 */
  test("of all drafts tells what was deleted before a failure stopped it", async () => {
    answerPages(fakeNoteCom(), [[listedNote(1, { name: "一つ目" }), listedNote(2, { name: "二つ目" })]])
      .answer(`DELETE /api/v1/notes/n/${noteKey(1)}`, { data: { result: true } })
      .fail(`DELETE /api/v1/notes/n/${noteKey(2)}`, "TimeoutError");

    expect(await toolError(() => callTool("note_delete_all_drafts", { confirm: true }))).toBe(
      "エラー [api_error]: ReadTimeout: The request timed out。" +
        `下書き2件のうち「二つ目」(${noteKey(2)})の削除中に失敗したため中断しました。` +
        "この下書きは削除されたか分かりません。\n\n" +
        `削除成功:\n  - 一つ目 (キー: ${noteKey(1)})`,
    );
  });
});

describe("the preview", () => {
  test("is shown with the logouts counted before the session is read", async () => {
    const fake = new FakeChromium();
    const show = spyOn(preview, "showPreview").mockResolvedValue();
    const { logoutCount } = fake.manager;
    spyOn(SessionManager.prototype, "load").mockImplementation(async () => {
      await fake.manager.closeForLogout();
      return SESSION;
    });

    expect(await callTool("note_show_preview", { article_key: KEY })).toBe(
      `プレビューを表示しました。記事キー: ${KEY}`,
    );
    expect(show.mock.calls).toEqual([[SESSION, KEY, { logoutCount, signal: expect.any(AbortSignal) }]]);
    expect(fake.manager.logoutCount).toBe(logoutCount + 1);
  });

  test("is returned as HTML", async () => {
    const html = "<html><body>Test</body></html>";
    const get = spyOn(previewApi, "getPreviewHtml").mockResolvedValue(html);

    expect(await callTool("note_get_preview_html", { article_key: KEY })).toBe(html);
    expect(get.mock.calls).toEqual([[SESSION, KEY]]);
  });
});

describe("note_insert_attachment", () => {
  const UPLOAD = loadNoteResponse("attachment_upload.json");

  test.each([
    ["check.pdf", "check.pdf"],
    // What note.com returned for this name (dev account, 2026-12-02)
    ['a&amp;b &lt;x&gt; "q" *z*_資料.txt', 'a&b <x> "q" *z*_資料.txt'],
  ])("shows the article and the file: %s", async (filename, shown) => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    noteCom.answer(POST_ATTACHMENT, changed(UPLOAD, ["data", "filename"], filename));

    expect(
      await callTool("note_insert_attachment", { file_path: writeFile("a.pdf", "%PDF"), article_id: ARTICLE_KEY }),
    ).toBe(`ファイルを添付しました。\n記事ID: ${ARTICLE_ID}、キー: ${ARTICLE_KEY}\nファイル: ${shown}（2.14 KB）`);
  });

  /** The status and the body are those note.com returned at the limit (dev account, 2026-12-03, Issue #500) */
  test("shows the daily limit in the words of note.com, and neither tries again nor saves", async () => {
    const noteCom = fakeNoteCom();
    keepArticle(noteCom);
    const limit = "1日にアップロードできるのは10回までです";
    noteCom.answer(POST_ATTACHMENT, { data: { error: limit } }, 500);

    const args = { file_path: writeFile("a.pdf", "%PDF"), article_id: ARTICLE_KEY };
    expect(await toolError(() => callTool("note_insert_attachment", args))).toBe(
      `エラー [api_error]: Server error. Please try again later. (note.com: ${limit})`,
    );
    expect(noteCom.requestsOf(POST_ATTACHMENT)).toHaveLength(1);
    expect(noteCom.requestsOf(POST_SAVE)).toEqual([]);
  });
});

test("calls of one client run at the same time", async () => {
  const both = Promise.withResolvers<void>();
  let running = 0;
  spyOn(articles, "getArticle").mockImplementation(async (_session, key): Promise<Article> => {
    running++;
    if (running === 2) both.resolve();
    await both.promise;
    return returnedDraft({ title: key });
  });
  const client = await connectClient();

  const results = await Promise.all(
    ["n1", "n2"].map((article_id) => client.callTool({ name: "note_get_article", arguments: { article_id } })),
  );

  expect(results.map(({ structuredContent }) => JSON.stringify(structuredContent))).toEqual([
    expect.stringContaining("タイトル: n1"),
    expect.stringContaining("タイトル: n2"),
  ]);
});
