import "../isolation.ts";
import { beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Page } from "playwright-core";
import {
  ARTICLES_DIR,
  articleNames,
  main,
  requireWorkDir,
  VisualCheckError,
} from "../../.claude/skills/visual-check/scripts/visual_check.ts";
import * as articles from "../../src/api/articles.ts";
import * as attachments from "../../src/api/attachments.ts";
import * as deletion from "../../src/api/deletion.ts";
import * as images from "../../src/api/images.ts";
import * as preview from "../../src/api/preview.ts";
import * as login from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { ErrorCode, NoteAPIError, ToolError, TransportError } from "../../src/errors.ts";
import { type Article, ArticleStatus, createArticle } from "../../src/models.ts";
import { parseMarkdownFile } from "../../src/utils/file_parser.ts";
import { DevAccountError } from "../e2e/helpers/dev_account.ts";
import * as tools from "../e2e/helpers/tools.ts";
import { setEnv } from "../helpers/after_test.ts";
import { errorOf } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const REPO_ROOT = join(import.meta.dir, "../..");
const DEV_USER = "dev_user";
const TOKEN = "a1b2c3d4e5f607081920304050600a0b";
const ARTICLES = articleNames();
const FIRST_ARTICLE = String(ARTICLES[0]);

const keyOf = (number: number): string => `n${number.toString(16).padStart(12, "0")}`;

/** Stands in for note.com: it keeps the drafts, and records what was deleted. */
class FakeNote {
  readonly drafts = new Map<string, Article>();
  readonly deleted: string[] = [];
  readonly deleteFailures = new Map<string, Error>();
  createFailure: { readonly at: number; readonly error: Error } | null = null;
  createNote = "";
  addedOnUpdate = "";

  constructor() {
    spyOn(tools, "callTool").mockImplementation(async (name, args) => this.#callTool(name, args));
    spyOn(articles, "getArticle").mockImplementation(async (_session, key) => this.#draft(key));
    spyOn(articles, "updateArticle").mockImplementation(async (_session, key, { title, body }) => {
      const article = { ...this.#draft(key), title, body: body + this.addedOnUpdate };
      this.drafts.set(key, article);
      return article;
    });
    spyOn(deletion, "deleteDraft").mockImplementation(async (_session, key) => {
      const failure = this.deleteFailures.get(key);
      if (failure !== undefined) throw failure;
      this.deleted.push(key);
      return { success: true, articleId: "1", articleKey: key, articleTitle: "", message: "" };
    });
    spyOn(images, "insertImageViaApi").mockResolvedValue({
      articleId: "1",
      articleKey: keyOf(1),
      imageUrl: "https://assets.st-note.com/img/a.png",
      caption: undefined,
    });
    spyOn(attachments, "insertAttachment").mockResolvedValue({
      articleId: "1",
      articleKey: keyOf(1),
      filename: "",
      size: "",
    });
    spyOn(preview, "getPreviewAccessToken").mockResolvedValue(TOKEN);
  }

  #draft(key: string): Article {
    const draft = this.drafts.get(key);
    if (draft === undefined) throw new Error(`No draft ${key}`);
    return draft;
  }

  #callTool(name: string, args: Readonly<Record<string, unknown>> = {}): string {
    expect(name).toBe("note_create_from_file");
    const number = this.drafts.size + 1;
    if (this.createFailure?.at === number) throw this.createFailure.error;
    const { title, body } = parseMarkdownFile(String(args.file_path));
    const key = keyOf(number);
    this.drafts.set(key, createArticle({ id: String(number), key, title, body, status: ArticleStatus.DRAFT }));
    return `✅ 下書きを作成しました\n   記事ID: ${number}\n   記事キー: ${key}${this.createNote}`;
  }
}

let note: FakeNote;
let workDir: string;
let output: Mock<typeof process.stdout.write>;
let readUser: Mock<typeof login.readUser>;

beforeEach(async () => {
  note = new FakeNote();
  readUser = spyOn(login, "readUser").mockResolvedValue({ id: 1, urlname: DEV_USER });
  output = spyOn(process.stdout, "write").mockReturnValue(true);
  workDir = join(realpathSync.native(makeTempDir()), "work");
  setEnv("USE_FILE_SESSION", "1");
  setEnv("NOTE_MCP_DATA_DIR", makeTempDir());
  setEnv("NOTE_MCP_E2E_DEV_USER", DEV_USER);
  await new SessionManager().save(createSession({ username: DEV_USER }));
});

const draftsFile = (): string => join(workDir, "drafts.json");

function recorded(): Record<string, string> {
  return JSON.parse(readFileSync(draftsFile(), "utf-8"));
}

/** Returns the message of the `VisualCheckError` of a command. */
async function failureOf(command: string): Promise<string> {
  return (await errorOf(VisualCheckError, () => main([command, workDir]))).message;
}

describe("the account", () => {
  const refusalOf = async (command: string): Promise<string> =>
    (await errorOf(DevAccountError, () => main([command, workDir]))).message;

  test.each(["create", "shoot", "delete"])("%s refuses if note.com names another user", async (command) => {
    readUser.mockResolvedValue({ id: 1, urlname: "production_user" });
    expect(await refusalOf(command)).toContain("production_user");
    expect(note.drafts.size).toBe(0);
    expect(note.deleted).toEqual([]);
  });

  test("the saved session of another account is refused", async () => {
    await new SessionManager().save(createSession({ username: "production_user" }));
    expect(await refusalOf("create")).toContain("production_user");
    expect(note.drafts.size).toBe(0);
  });

  test.each(["USE_FILE_SESSION", "NOTE_MCP_DATA_DIR", "NOTE_MCP_E2E_DEV_USER"])("%s is needed", async (variable) => {
    setEnv(variable, undefined);
    expect(await refusalOf("create")).toContain(variable);
    expect(note.drafts.size).toBe(0);
  });

  test("a session is needed", async () => {
    await new SessionManager().clear();
    expect(await refusalOf("create")).toContain("セッション");
    expect(note.drafts.size).toBe(0);
  });
});

test.each([[[]], [["create"]], [["publish", "work"]], [["create", "work", "more"]]])(
  "the arguments %j are refused",
  async (args) => {
    expect((await errorOf(VisualCheckError, () => main(args))).message).toContain("使い方");
  },
);

describe("requireWorkDir", () => {
  const refusalOf = async (path: string): Promise<string> =>
    (await errorOf(VisualCheckError, () => requireWorkDir(path))).message;

  test("creates a folder outside the repository", () => {
    expect(requireWorkDir(workDir)).toBe(workDir);
    expect(statSync(workDir).isDirectory()).toBe(true);
  });

  test("refuses a folder in this repository", async () => {
    const target = join(REPO_ROOT, "visual-check-work");
    expect(await refusalOf(target)).toContain("リポジトリ");
    expect(existsSync(target)).toBe(false);
  });

  test.each(["worktree", "repository"])("refuses a folder in another %s", async (kind) => {
    const repository = makeTempDir();
    if (kind === "worktree") writeFileSync(join(repository, ".git"), "gitdir: elsewhere");
    else mkdirSync(join(repository, ".git"));
    expect(await refusalOf(join(repository, "a", "b"))).toContain("リポジトリ");
  });

  test("refuses a link into the repository", async () => {
    const link = join(makeTempDir(), "link");
    // A junction on Windows, which needs no privilege
    symlinkSync(REPO_ROOT, link, "junction");
    expect(await refusalOf(join(link, "visual-check-work"))).toContain("リポジトリ");
  });
});

describe("create", () => {
  test("records the key of every draft", async () => {
    await main(["create", workDir]);
    expect(Object.entries(recorded())).toEqual(ARTICLES.map((name, index) => [name, keyOf(index + 1)]));
    expect([...note.drafts.keys()]).toEqual(Object.values(recorded()));
  });

  test("keeps the recorded keys if a later creation fails", async () => {
    note.createFailure = { at: 3, error: new ToolError("failed") };
    await errorOf(ToolError, () => main(["create", workDir]));
    expect(Object.values(recorded())).toEqual([keyOf(1), keyOf(2)]);
    expect(note.drafts.size).toBe(2);
  });

  test("records the draft that a failed creation left", async () => {
    const key = keyOf(0xffffffffffff);
    const message = `エラー [api_error]: failed。本文の保存に失敗しました。下書き（${key}）は作成済みです。`;
    note.createFailure = { at: 1, error: new ToolError(message) };
    await errorOf(ToolError, () => main(["create", workDir]));
    expect(recorded()).toEqual({ [FIRST_ARTICLE]: key });
  });

  test("refuses while earlier drafts are recorded", async () => {
    await main(["create", workDir]);
    const before = recorded();
    expect(await failureOf("create")).toContain("delete");
    expect(recorded()).toEqual(before);
    expect(note.drafts.size).toBe(ARTICLES.length);
  });

  test("fails if saving an article back changes it, and keeps both texts", async () => {
    note.addedOnUpdate = "x";
    expect(await failureOf("create")).toContain(FIRST_ARTICLE);
    expect(Object.keys(recorded())).toEqual(ARTICLES);
    const [before, after] = ["before", "after"].map((label) =>
      readFileSync(join(workDir, `${FIRST_ARTICLE}-${label}.md`), "utf-8"),
    );
    expect(after).toBe(`${before}x`);
  });

  test("fails if a tool result has a warning", async () => {
    note.createNote = "\n   ⚠️ 画像アップロード失敗: 1件";
    expect(await failureOf("create")).toContain("画像アップロード失敗");
    expect(Object.keys(recorded())).toEqual(ARTICLES);
  });
});

describe("delete", () => {
  test("deletes only the recorded drafts", async () => {
    await main(["create", workDir]);
    const keys = Object.values(recorded());
    await main(["delete", workDir]);
    expect(note.deleted).toEqual(keys);
    expect(existsSync(draftsFile())).toBe(false);
  });

  test.each([
    new NoteAPIError({ code: ErrorCode.API_ERROR, message: "refused" }),
    new TransportError("ReadTimeout", "slow"),
  ])("deletes the others after %s, and shows the key that is left", async (error) => {
    await main(["create", workDir]);
    const keys = Object.values(recorded());
    const failing = keyOf(2);
    note.deleteFailures.set(failing, error);
    expect(await failureOf("delete")).toContain(failing);
    expect(Object.values(recorded())).toEqual([failing]);
    expect(note.deleted).toEqual(keys.filter((key) => key !== failing));
  });

  test("needs the file of the keys", async () => {
    expect((await errorOf(Error, () => main(["delete", workDir]))).message).toContain("drafts.json");
  });
});

describe("shoot", () => {
  const pageActions = ["goto", "evaluate", "screenshot"] as const;
  let page: Record<(typeof pageActions)[number], Mock<() => Promise<unknown>>>;
  let launch: Mock<typeof chromium.launch>;

  beforeEach(async () => {
    page = {
      goto: spyOn({ goto: async (): Promise<unknown> => null }, "goto").mockResolvedValue({
        ok: () => true,
        status: () => 200,
      }),
      evaluate: spyOn({ evaluate: async (): Promise<unknown> => null }, "evaluate").mockResolvedValue(1500),
      screenshot: spyOn({ screenshot: async (): Promise<unknown> => null }, "screenshot").mockResolvedValue(undefined),
    };
    const newPage = async (): Promise<Page> =>
      ({ ...page, waitForTimeout: async () => {}, close: async () => {} }) as unknown as Page;
    const browser = { newPage, close: async () => {} };
    launch = spyOn(chromium, "launch").mockResolvedValue(
      browser as unknown as Awaited<ReturnType<typeof chromium.launch>>,
    );
    await main(["create", workDir]);
  });

  test("shows the window, and writes the links to a file that only the owner may read", async () => {
    await main(["shoot", workDir]);
    const links = join(workDir, "preview-links.html");
    expect(readFileSync(links, "utf-8").split(TOKEN)).toHaveLength(ARTICLES.length + 1);
    if (process.platform !== "win32") expect(statSync(links).mode & 0o777).toBe(0o600);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0]?.[0]).toMatchObject({ headless: false });
    expect(JSON.stringify(output.mock.calls)).not.toContain(TOKEN);
  });

  test("takes overlapping screenshots down to the end of the body", async () => {
    await main(["shoot", workDir]);
    const shots = page.screenshot.mock.calls.map(([options]: unknown[]) => basename(String(Object(options).path)));
    expect(shots).toEqual(ARTICLES.flatMap((name) => [`${name}-00.png`, `${name}-01.png`]));
  });

  test.each(pageActions)("does not show the token if the browser fails at %s", async (action) => {
    const url = `https://note.com/preview/n1?prev_access_key=${TOKEN}`;
    page[action].mockRejectedValue(new Error(`net::ERR_FAILED at ${url}\n  - navigating to "${url}"`));
    const error = await errorOf(VisualCheckError, () => main(["shoot", workDir]));
    expect(error.message).toContain("ERR_FAILED");
    expect(Bun.inspect(error)).not.toContain(TOKEN);
    expect(error.cause).toBeUndefined();
  });

  test("fails for an error page", async () => {
    page.goto.mockResolvedValue({ ok: () => false, status: () => 404 });
    expect(await failureOf("shoot")).toContain("404");
  });

  test("fails for a page without the body of an article", async () => {
    page.evaluate.mockResolvedValue(null);
    expect(await failureOf("shoot")).toContain("本文");
  });

  test("removes the screenshots of an earlier run", async () => {
    const old = join(workDir, "screenshots", "old-00.png");
    mkdirSync(join(workDir, "screenshots"));
    writeFileSync(old, "");
    await main(["shoot", workDir]);
    expect(existsSync(old)).toBe(false);
  });
});

describe("the articles", () => {
  const URL_PATTERN = /https?:\/\/[^\s)<>"|]+/g;
  const fileOf = (name: string): string => join(ARTICLES_DIR, `${name}.md`);
  const urlsIn = (path: string): string[] => readFileSync(path, "utf-8").match(URL_PATTERN) ?? [];

  test("there are seven", () => {
    expect(ARTICLES.map((name) => name[0])).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  });

  test.each(ARTICLES)("%s has a title, and its images exist", (name) => {
    const { title, localImages, eyecatch } = parseMarkdownFile(fileOf(name));
    expect(title).toStartWith(`【目視確認 ${name[0]}】`);
    const paths = [...localImages.map(({ absolutePath }) => absolutePath), ...(eyecatch === null ? [] : [eyecatch])];
    expect(paths.filter((path) => !existsSync(path))).toEqual([]);
  });

  test.each(ARTICLES)("the URLs in %s are in the table of the URLs for tests", (name) => {
    const table = new Set(urlsIn(join(REPO_ROOT, ".claude/rules/test-urls.md")));
    expect(urlsIn(fileOf(name)).filter((url) => !table.has(url))).toEqual([]);
  });
});
