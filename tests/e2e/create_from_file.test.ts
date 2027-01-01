import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { toolError } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { type CreatedDraft, createWithTool, getArticleHtml } from "./helpers/drafts.ts";
import { parseHtml } from "./helpers/html_elements.ts";
import { EYECATCH_IMAGE_PATH, ImageValidator, TEST_IMAGE_PATH } from "./helpers/images.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { PreviewValidator } from "./helpers/preview_validator.ts";
import { realSession, removeSessionForTest, setUpE2e } from "./helpers/setup.ts";
import { e2eTitle } from "./helpers/titles.ts";
import { callTool } from "./helpers/tools.ts";
import { expectValid } from "./helpers/validation.ts";

setUpE2e();

const PYTHON_URL = "https://www.python.org/";
const IMAGE_HOST = "assets.st-note.com";
const SECTIONS = ["Section 1", "Section 2", "Section 3"];

interface MarkdownFile {
  readonly text: string;
  /** Images to copy beside the file, by their path from it. */
  readonly images?: Readonly<Record<string, string>>;
}

/** Writes a Markdown file, and returns its path. */
function writeMarkdown({ text, images = {} }: MarkdownFile): string {
  const folder = makeTempDir();
  for (const [path, source] of Object.entries(images)) {
    mkdirSync(join(folder, dirname(path)), { recursive: true });
    copyFileSync(source, join(folder, path));
  }
  const file = join(folder, "article.md");
  writeFileSync(file, text);
  return file;
}

function frontmatter(title: string, ...lines: string[]): string {
  return ["---", `title: "${title}"`, ...lines, "---", "", ""].join("\n");
}

function tags(...names: string[]): string {
  return ["tags:", ...names.map((name) => `  - ${name}`)].join("\n");
}

/** Creates a draft from a file, and checks the texts that the tool returns for each. */
async function createFromFile(file: MarkdownFile, uploadImages?: boolean): Promise<CreatedDraft> {
  const draft = await createWithTool("note_create_from_file", {
    file_path: writeMarkdown(file),
    ...(uploadImages !== undefined && { upload_images: uploadImages }),
  });
  expect(draft.text).toContain("下書きを作成しました");
  expect(draft.text).toContain("記事ID:");
  return draft;
}

async function expectImageOfNote(validator: ImageValidator): Promise<void> {
  expectValid(await validator.validateImageExists());
  expectValid(await validator.validateImageSrcContains(IMAGE_HOST));
}

describe("create_from_file", () => {
  test("takes the title from the frontmatter", async () => {
    const title = e2eTitle("Frontmatter Title");
    const { text } = await createFromFile({
      text:
        frontmatter(title, tags("e2e-test", "frontmatter")) +
        "This is the body content from frontmatter test.\n\n## Section 1\n\nSome section content.\n",
    });
    expect(text).toContain(title);
    expect(text).toContain("記事キー:");
  });

  test("takes the title from the h1, which is not in the saved body (Issue #396)", async () => {
    const title = e2eTitle("H1 Title Only");
    const { text, key } = await createFromFile({
      text:
        `# ${title}\n\nThis is the body content from H1 test.\n\n` +
        "The H1 heading should be removed from the body.\n\n## Section 1\n\nSome section content.\n",
    });
    expect(text).toContain(title);

    const html = await getArticleHtml(key);
    expect(html).not.toContain(title);
    expect(html).toContain("This is the body content from H1 test.");
    expect(html).toContain("Section 1");
    expect(html).toContain("Some section content.");
  });

  test("shows the table of contents of [TOC]", async () => {
    const title = e2eTitle("TOC Article");
    const { text, key } = await createFromFile({
      text:
        frontmatter(title, tags("e2e-test", "toc")) +
        "[TOC]\n\n## Section 1\n\nFirst section content.\n\n" +
        "## Section 2\n\nSecond section content.\n\n## Section 3\n\nThird section content.\n",
    });
    expect(text).toContain(title);

    const { page } = await openPreview(await realSession(), key);
    expectValid(await new PreviewValidator(page).validateToc(SECTIONS));
  });

  test("shows formulas in a sentence and in a paragraph of their own", async () => {
    const title = e2eTitle("Article with Math");
    const { text, key } = await createFromFile({
      text: `${frontmatter(title, tags("e2e-test", "math"))}This article demonstrates math formulas.

## Inline Math

The famous equation $\${E = mc^2}$$ shows mass-energy equivalence.

## Standalone Math

The quadratic formula:

$\${x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}}$$

More content after math.
`,
    });
    expect(text).toContain(title);

    const { page } = await openPreview(await realSession(), key);
    const validator = new PreviewValidator(page);
    expectValid(await validator.validateMath());
    expectValid(await validator.validateMath("E = mc"));
  });

  describe("of a file with a local image", () => {
    const title = e2eTitle("Article with Image");
    const file: MarkdownFile = {
      text:
        frontmatter(title, tags("e2e-test", "image")) +
        "This article has a local image.\n\n![Test image](./images/test.png)\n\nMore content after the image.\n",
      images: { "images/test.png": TEST_IMAGE_PATH },
    };

    test("uploads the image", async () => {
      const { text, key } = await createFromFile(file, true);
      expect(text).toContain(title);
      expect(text).toContain("アップロードした画像: 1件");

      const { page } = await openPreview(await realSession(), key);
      await expectImageOfNote(new ImageValidator(page));
    });

    test("does not upload the image if it is told so", async () => {
      const { text } = await createFromFile(file, false);
      expect(text).toContain(title);
      expect(text).not.toContain("アップロードした画像");
    });
  });

  test("keeps the link and the caption of an image, also in the Markdown that is read back", async () => {
    const { text, key } = await createFromFile(
      {
        text:
          `# ${e2eTitle("Article with Linked Image")}\n\nBefore the image.\n\n` +
          `[![Test image](./test.png "Test caption")](${PYTHON_URL})\n\nAfter the image.\n`,
        images: { "test.png": TEST_IMAGE_PATH },
      },
      true,
    );
    expect(text).toContain("アップロードした画像: 1件");

    const html = await getArticleHtml(key);
    const figures = parseHtml(html)
      .all("figure")
      .flatMap(({ childElements }) => childElements);
    const images = figures
      .filter(({ tag, attributes }) => tag === "a" && attributes.get("href") === PYTHON_URL)
      .flatMap(({ childElements }) => childElements)
      .filter(({ tag, attributes }) => tag === "img" && attributes.get("alt") === "Test image");
    const urls = images.map(({ attributes }) => attributes.get("src"));
    expect(urls, html).toEqual([expect.stringMatching(/^https:\/\/assets\.st-note\.com\//)]);
    expect(figures.filter(({ tag }) => tag === "figcaption").map((caption) => caption.text)).toEqual(["Test caption"]);

    const article = await callTool("note_get_article", { article_id: key });
    expect(article).toContain(`[![Test image](${urls[0]} "Test caption")](${PYTHON_URL})`);
  });

  test("shows a table of contents and an image", async () => {
    const title = e2eTitle("TOC with Image");
    const { text, key } = await createFromFile(
      {
        text:
          frontmatter(title, tags("e2e-test", "toc", "image")) +
          "[TOC]\n\n## Section 1\n\nFirst section content.\n\n![Test image](./images/test.png)\n\n" +
          "## Section 2\n\nSecond section content.\n\n## Section 3\n\nThird section content.\n",
        images: { "images/test.png": TEST_IMAGE_PATH },
      },
      true,
    );
    expect(text).toContain(title);
    expect(text).toContain("アップロードした画像: 1件");

    const { page } = await openPreview(await realSession(), key);
    expectValid(await new PreviewValidator(page).validateToc(SECTIONS));
    await expectImageOfNote(new ImageValidator(page));
  });

  test("uploads the eyecatch image of the frontmatter", async () => {
    const title = e2eTitle("Article with Eyecatch");
    const { text } = await createFromFile(
      {
        text:
          frontmatter(title, tags("e2e-test", "eyecatch"), "eyecatch: ./images/eyecatch.png") +
          "This article has an eyecatch image set via frontmatter.\n\n## Section 1\n\nSome content here.\n",
        images: { "images/eyecatch.png": EYECATCH_IMAGE_PATH },
      },
      true,
    );
    expect(text).toContain(title);
    expect(text).toContain("アイキャッチ画像: アップロード完了");
  });

  test("warns about a local image that does not exist", async () => {
    const title = e2eTitle("Missing Image");
    const { text } = await createFromFile(
      { text: `${frontmatter(title)}![Missing](./images/nonexistent.png)\n\nBody content.\n` },
      true,
    );
    expect(text).toContain(
      "   ⚠️ 画像アップロード失敗: 1件\n      - ./images/nonexistent.png: ファイルが見つかりません",
    );
  });

  test("refuses a file that does not exist", async () => {
    await realSession();
    const path = "/nonexistent/path/article.md";
    expect(await toolError(() => callTool("note_create_from_file", { file_path: path }))).toBe(
      `ファイルが見つかりません: ${path}`,
    );
  });

  test("refuses a file without a title", async () => {
    const path = writeMarkdown({ text: "Just some body content without any title.\n\nNo headings here at all.\n" });
    // Not callTool: the draft of a file that is wrongly accepted is deleted
    expect(await toolError(() => createWithTool("note_create_from_file", { file_path: path }))).toBe(
      `ファイル解析エラー: タイトルが見つかりません: ${path}`,
    );
  });

  test("asks for a login without a session", async () => {
    await removeSessionForTest();
    const path = writeMarkdown({ text: "# Test Title\n\nBody content.\n" });
    expect(await toolError(() => callTool("note_create_from_file", { file_path: path }))).toBe(
      "セッションが無効です。note_loginでログインしてください。",
    );
  });
});
