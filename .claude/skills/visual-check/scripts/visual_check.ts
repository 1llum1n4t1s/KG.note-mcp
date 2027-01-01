import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";
import { z } from "zod";
import { getArticle, updateArticle } from "../../../../src/api/articles.ts";
import { insertAttachment } from "../../../../src/api/attachments.ts";
import { deleteDraft } from "../../../../src/api/deletion.ts";
import { insertImageViaApi } from "../../../../src/api/images.ts";
import { buildPreviewUrl, getPreviewAccessToken } from "../../../../src/api/preview.ts";
import { readUser } from "../../../../src/auth/browser.ts";
import { SessionManager } from "../../../../src/auth/session.ts";
import { launchChromium } from "../../../../src/browser/manager.ts";
import {
  errorMessage,
  errorTypeName,
  NoteAPIError,
  osErrorCode,
  TimeoutError,
  ToolError,
  TransportError,
} from "../../../../src/errors.ts";
import type { Session } from "../../../../src/models.ts";
import { parseMarkdownFile } from "../../../../src/utils/file_parser.ts";
import { replaceWithPrivateFile } from "../../../../src/utils/private_file.ts";
import { withoutUrlQueries } from "../../../../src/utils/urls.ts";
import { extractArticleKey } from "../../../../tests/e2e/helpers/article_helpers.ts";
import {
  DEV_USER_ENV,
  DevAccountError,
  requireDevEnvironment,
  requireDevSession,
} from "../../../../tests/e2e/helpers/dev_account.ts";
import { isPlaywrightError } from "../../../../tests/e2e/helpers/playwright_error.ts";
import { callTool } from "../../../../tests/e2e/helpers/tools.ts";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const IMAGE_FILE = join(REPO_ROOT, "tests/e2e/assets/test_image.png");

/** The articles to check, one Markdown file each. */
export const ARTICLES_DIR: string = join(import.meta.dir, "../articles");

const DATA_DIR_ENV = "NOTE_MCP_DATA_DIR";
const DRAFTS_FILE = "drafts.json";
const LINKS_FILE = "preview-links.html";
const SCREENSHOTS_DIR = "screenshots";
const ATTACHMENT_FILE = "目視確認の添付.txt";

const IMAGES_ARTICLE = "4-images";
const INSERTED_IMAGE_CAPTION = "4-5 のキャプション";

const WARNING_MARK = "⚠️";
/** In the message of a failed creation that left a draft. */
const LEFT_DRAFT_PATTERN = /下書き（(\w+)）/;

const VIEWPORT = { width: 1000, height: 1100 };
/** Less than the height of the viewport, so that neighboring screenshots overlap. */
const SCREENSHOT_STEP = 1000;
const LOAD_STEP = 600;
const NAVIGATION_TIMEOUT_MS = 60_000;
/** The embeds load when they come into view, after "load" and at their own pace. */
const LOAD_WAIT_MS = 3000;
const SCROLL_WAIT_MS = 900;

const draftsSchema = z.record(z.string(), z.string());

/** The keys of the drafts, by the names of their articles. */
type Drafts = z.infer<typeof draftsSchema>;

/** The visual check cannot go on, or it found a problem. */
export class VisualCheckError extends Error {
  override readonly name = "VisualCheckError";
}

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** Resolves the symbolic links of a path whose last parts may not exist yet. */
function resolveLinks(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    const parent = dirname(path);
    if (osErrorCode(error) !== "ENOENT" || parent === path) throw error;
    return join(resolveLinks(parent), basename(path));
  }
}

function withParents(path: string): string[] {
  const parent = dirname(path);
  return parent === path ? [path] : [path, ...withParents(parent)];
}

/**
 * Creates the folder for the working files unless it would be inside a repository.
 *
 * @returns The folder, with symbolic links resolved
 * @throws {VisualCheckError} If it is inside a git repository or worktree; nothing is created then
 */
export function requireWorkDir(path: string): string {
  const resolved = resolveLinks(resolve(path));
  const root = resolveLinks(REPO_ROOT);
  // A worktree has a .git file instead of a folder
  const repository = withParents(resolved).find((folder) => folder === root || existsSync(join(folder, ".git")));
  if (repository !== undefined) {
    throw new VisualCheckError(
      `作業用のディレクトリ（${resolved}）がリポジトリ（${repository}）の中にあります。` +
        "プレビューのリンクをコミットしないよう、リポジトリの外を指定してください",
    );
  }
  mkdirSync(resolved, { mode: 0o700, recursive: true });
  return resolved;
}

/** Returns the saved session after note.com confirmed that it is the one of the development account. */
async function requireDevAccount(): Promise<Session> {
  const devUser = requireDevEnvironment(process.env);
  const dataDir = process.env[DATA_DIR_ENV];
  // Without it the session would come from the folder of the production account
  if (!dataDir) throw new DevAccountError(`開発用のデータディレクトリを ${DATA_DIR_ENV} で指定してください`);
  const session = await new SessionManager().load();
  if (session === null || session.isExpired()) {
    throw new DevAccountError(`有効なセッションが ${dataDir} にありません`);
  }
  requireDevSession(session, devUser);
  // The saved name is not enough: note_set_username changes it and keeps the cookies
  const { urlname } = await readUser(session.cookies);
  if (urlname !== devUser) {
    throw new DevAccountError(
      `note.com が返したユーザー（${urlname}）が ${DEV_USER_ENV}（${devUser}）と違うため、何もしません`,
    );
  }
  return session;
}

function loadDrafts(workDir: string): Drafts {
  return draftsSchema.parse(JSON.parse(readFileSync(join(workDir, DRAFTS_FILE), "utf-8")));
}

async function saveDrafts(workDir: string, drafts: Drafts): Promise<void> {
  const text = JSON.stringify(drafts, null, 2);
  await replaceWithPrivateFile(join(workDir, DRAFTS_FILE), (file) => file.writeFile(text));
}

function appendedBody(imageUrl: string): string {
  return `

## 4-6 幅 200 の画像

期待: 画像の幅は 200 ピクセルで、本文の幅まで拡大されない。下に「幅 200」と出る。

<figure><img src="${imageUrl}" alt="小さい画像" width="200" height="200"><figcaption>幅 200</figcaption></figure>

## 4-7 添付ファイル

期待: 下に「${ATTACHMENT_FILE}」のファイル名とサイズの付いた枠が出る。
`;
}

async function addImageAndAttachment(session: Session, key: string, workDir: string): Promise<void> {
  const { imageUrl } = await insertImageViaApi(session, key, IMAGE_FILE, INSERTED_IMAGE_CAPTION);
  const { title, body } = await getArticle(session, key);
  await updateArticle(session, key, { title, body: body + appendedBody(imageUrl) });
  const attachment = join(workDir, ATTACHMENT_FILE);
  writeFileSync(attachment, "目視の確認用の添付ファイルです。\n");
  await insertAttachment(session, key, attachment);
}

/** Saves the article as it was read, and returns the problem if that changed it. */
async function saveBack(session: Session, name: string, key: string, workDir: string): Promise<string[]> {
  const before = await getArticle(session, key);
  await updateArticle(session, key, { title: before.title, body: before.body });
  const after = await getArticle(session, key);
  if (before.title === after.title && before.body === after.body) return [];
  for (const [label, { title, body }] of Object.entries({ before, after })) {
    writeFileSync(join(workDir, `${name}-${label}.md`), `${title}\n\n${body}`);
  }
  return [`${name}: 取得してそのまま保存すると変わりました（${name}-before.md と ${name}-after.md を比べてください）`];
}

/** Creates a draft from a file, and returns what the tool returned. Its key is recorded, also if the creation fails. */
async function createDraft(name: string, drafts: Drafts, workDir: string): Promise<string> {
  const record = async (key: string): Promise<void> => {
    drafts[name] = key;
    await saveDrafts(workDir, drafts);
  };
  try {
    const result = await callTool("note_create_from_file", { file_path: join(ARTICLES_DIR, `${name}.md`) });
    await record(extractArticleKey(result));
    return result;
  } catch (error) {
    const leftKey = error instanceof ToolError ? LEFT_DRAFT_PATTERN.exec(error.message)?.[1] : undefined;
    if (leftKey !== undefined) await record(leftKey);
    throw error;
  }
}

/** Returns the names of the articles to check, which are those of their files. */
export function articleNames(): string[] {
  const files = readdirSync(ARTICLES_DIR).filter((file) => file.endsWith(".md"));
  return files.map((file) => basename(file, ".md")).sort();
}

/** Creates a draft from every article, and checks that saving each of them back does not change it. */
async function create(session: Session, workDir: string): Promise<void> {
  const draftsFile = join(workDir, DRAFTS_FILE);
  if (existsSync(draftsFile)) {
    throw new VisualCheckError(`前に作った下書きが ${draftsFile} にあります。先に delete で消してください`);
  }
  const problems: string[] = [];
  const drafts: Drafts = {};
  for (const name of articleNames()) {
    const result = await createDraft(name, drafts, workDir);
    print(result);
    if (result.includes(WARNING_MARK)) problems.push(`${name}: ${result}`);
  }

  const imagesKey = drafts[IMAGES_ARTICLE];
  if (imagesKey === undefined) throw new VisualCheckError(`${IMAGES_ARTICLE} の記事がありません`);
  await addImageAndAttachment(session, imagesKey, workDir);

  for (const [name, key] of Object.entries(drafts)) problems.push(...(await saveBack(session, name, key, workDir)));
  if (problems.length > 0) {
    throw new VisualCheckError(`下書きはすべて作りましたが、次の問題があります:\n${problems.join("\n")}`);
  }
  print("取得してそのまま保存しても、どの記事も変わりませんでした");
}

/** Writes the links to the previews. Whoever has one sees the draft, so only the owner may read the file. */
async function writeLinks(workDir: string, urls: ReadonlyMap<string, string>): Promise<void> {
  const items = [...urls].map(([name, url]) => {
    const { title } = parseMarkdownFile(join(ARTICLES_DIR, `${name}.md`));
    const href = Bun.escapeHTML(url);
    return `<li><a target="_blank" rel="noreferrer" href="${href}">${Bun.escapeHTML(title)}</a></li>`;
  });
  const html =
    '<!doctype html>\n<meta charset="utf-8">\n<title>目視の確認用のプレビュー</title>\n' +
    `<h1>目視の確認用のプレビュー</h1>\n<ol>\n${items.join("\n")}\n</ol>\n`;
  await replaceWithPrivateFile(join(workDir, LINKS_FILE), (file) => file.writeFile(html));
}

async function bodyBottom(page: Page, name: string): Promise<number> {
  const bottom = await page.evaluate(() => {
    const body = document.querySelector(".note-common-styles__textnote-body");
    return body === null ? null : Math.ceil(body.getBoundingClientRect().bottom + window.scrollY);
  });
  if (bottom === null) throw new VisualCheckError(`${name}: プレビューのページに記事の本文がありません`);
  return bottom;
}

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await page.waitForTimeout(SCROLL_WAIT_MS);
}

async function takeScreenshots(page: Page, name: string, url: string, folder: string): Promise<number> {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
  if (response === null || !response.ok()) {
    const status = response === null ? "応答なし" : `HTTP ${response.status()}`;
    throw new VisualCheckError(`${name}: プレビューのページを開けませんでした（${status}）`);
  }
  await page.waitForTimeout(LOAD_WAIT_MS);

  // Once to the end first: the embeds load when they come into view, and the page grows
  for (let y = 0; y < (await bodyBottom(page, name)); y += LOAD_STEP) await scrollTo(page, y);
  await page.waitForTimeout(LOAD_WAIT_MS);

  const count = Math.ceil((await bodyBottom(page, name)) / SCREENSHOT_STEP);
  for (let index = 0; index < count; index++) {
    await scrollTo(page, index * SCREENSHOT_STEP);
    await page.screenshot({ path: join(folder, `${name}-${String(index).padStart(2, "0")}.png`) });
  }
  return count;
}

/**
 * Takes the screenshots of one preview in a context of its own, without cookies.
 *
 * @throws {VisualCheckError} Without the error of Playwright as its cause: that one quotes the URL with the token
 */
async function shootArticle(browser: Browser, name: string, url: string, folder: string): Promise<number> {
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    const count = await takeScreenshots(page, name, url, folder);
    await page.close();
    return count;
  } catch (error) {
    if (!isPlaywrightError(error)) throw error;
    throw new VisualCheckError(`${name}: 撮影に失敗しました: ${withoutUrlQueries(error.message)}`);
  }
}

/** Writes the links, and takes the screenshots of the preview of every recorded draft. */
async function shoot(session: Session, workDir: string): Promise<void> {
  const urls = new Map<string, string>();
  for (const [name, key] of Object.entries(loadDrafts(workDir))) {
    urls.set(name, buildPreviewUrl(key, await getPreviewAccessToken(session, key)));
  }
  await writeLinks(workDir, urls);

  const folder = join(workDir, SCREENSHOTS_DIR);
  mkdirSync(folder, { recursive: true });
  // A shorter article would otherwise leave screenshots of the earlier run
  for (const file of readdirSync(folder)) if (file.endsWith(".png")) rmSync(join(folder, file));
  // Not headless: the embed of CodePen can stay empty there
  const browser = await launchChromium({ headless: false });
  try {
    for (const [name, url] of urls) print(`${name}: ${await shootArticle(browser, name, url, folder)} 枚`);
  } finally {
    await browser.close();
  }
  print(`スクリーンショット: ${folder}\nプレビューへのリンク: ${join(workDir, LINKS_FILE)}`);
}

/** Deletes the recorded drafts, and no others. The keys of those that could not be deleted stay recorded. */
async function deleteRecorded(session: Session, workDir: string): Promise<void> {
  const draftsFile = join(workDir, DRAFTS_FILE);
  const remaining = loadDrafts(workDir);
  const failures: string[] = [];
  for (const [name, key] of Object.entries(remaining)) {
    try {
      await deleteDraft(session, key);
    } catch (error) {
      const expected = [NoteAPIError, TransportError, TimeoutError].some((type) => error instanceof type);
      if (!expected) throw error;
      failures.push(`${name}（${key}）: ${errorTypeName(error)}: ${errorMessage(error)}`);
      continue;
    }
    delete remaining[name];
    await saveDrafts(workDir, remaining);
    print(`削除しました: ${name}（${key}）`);
  }
  if (failures.length > 0) {
    throw new VisualCheckError(
      `削除できなかった下書きがあります（キーは ${draftsFile} に残しています）:\n${failures.join("\n")}`,
    );
  }
  rmSync(draftsFile);
  rmSync(join(workDir, LINKS_FILE), { force: true });
}

const COMMANDS: ReadonlyMap<string | undefined, (session: Session, workDir: string) => Promise<void>> = new Map([
  ["create", create],
  ["shoot", shoot],
  ["delete", deleteRecorded],
]);

/**
 * Runs one command of the visual-check skill on the development account. Nothing is made public.
 *
 * The URLs of the previews hold a token that shows the draft to anyone, so they are written only to the file of the
 * links, and never to the output or to an error.
 *
 * @param args The command and the folder for the working files
 */
export async function main(args: readonly string[]): Promise<void> {
  const [name, path, ...rest] = args;
  const command = COMMANDS.get(name);
  if (command === undefined || path === undefined || rest.length > 0) {
    throw new VisualCheckError(
      "使い方: bun --no-env-file .claude/skills/visual-check/scripts/visual_check.ts {create|shoot|delete} " +
        "<リポジトリの外の、作業用のディレクトリ>",
    );
  }
  const workDir = requireWorkDir(path);
  await command(await requireDevAccount(), workDir);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? `${error.name}: ${error.message}` : error}\n`);
    process.exitCode = 1;
  }
}
