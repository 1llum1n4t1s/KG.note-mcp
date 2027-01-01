import "../isolation.ts";
import { describe, test } from "bun:test";
import { getPreviewHtml } from "../../src/api/preview.ts";
import { createUpdatedDraft } from "./helpers/drafts.ts";
import { HtmlValidator } from "./helpers/html_validator.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { PreviewValidator } from "./helpers/preview_validator.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { expectValid, type ValidationResult } from "./helpers/validation.ts";

setUpE2e();

const CODE = "print('Hello, World!')";

type Case = readonly [id: string, body: string, validate: (page: HtmlValidator) => ValidationResult];

function listCase(id: string, tag: "ul" | "ol", items: readonly string[], after: string): Case {
  const lines = items.map((item, index) => (tag === "ul" ? `- ${item}` : `${index + 1}. ${item}`));
  return [id, `${lines.join("\n")}\n\n${after}`, (page) => page.validateList(tag, items)];
}

const CASES: readonly Case[] = [
  ["a h2", "## テスト見出しH2\n\n本文です。", (page) => page.validateHeading(2, "テスト見出しH2")],
  ["a h3", "### テスト見出しH3\n\n本文です。", (page) => page.validateHeading(3, "テスト見出しH3")],
  [
    "strikethrough",
    "通常のテキスト ~~削除されたテキスト~~ さらにテキスト",
    (page) => page.validateStrikethrough("削除されたテキスト"),
  ],
  [
    "a fenced code block",
    `コード例:\n\n\`\`\`python\n${CODE}\n\`\`\`\n\n以上です。`,
    (page) => page.validateCodeBlock(CODE),
  ],
  [
    "centered text",
    "->中央揃えテキスト<-\n\n通常のテキスト",
    (page) => page.validateAlignment("中央揃えテキスト", "center"),
  ],
  [
    "text on the right",
    "->右揃えテキスト\n\n通常のテキスト",
    (page) => page.validateAlignment("右揃えテキスト", "right"),
  ],
  ["bold", "通常テキスト **太字テキスト** 後続テキスト", (page) => page.validateBold("太字テキスト")],
  ["a blockquote", "> 引用テキストです\n\n後続テキスト", (page) => page.validateBlockquote("引用テキストです")],
  [
    "a blockquote with a citation",
    "> これは引用テキストです\n> — テストドキュメント\n\n後続テキスト",
    (page) => page.validateBlockquote("これは引用テキストです"),
  ],
  listCase("a bullet list with one item", "ul", ["単一項目"], "後続テキスト"),
  listCase("a bullet list", "ul", ["項目1", "項目2", "項目3"], "後続テキスト"),
  listCase("a numbered list with one item", "ol", ["番号付き単一項目"], "後続"),
  listCase("a numbered list", "ol", ["最初の項目", "2番目の項目", "3番目の項目"], "後続"),
  ["a horizontal line", "前のテキスト\n\n---\n\n後のテキスト", (page) => page.validateHorizontalLine()],
  [
    "a link",
    "テキスト [リンクテキスト](https://example.com) 後続",
    (page) => page.validateLink("リンクテキスト", "https://example.com"),
  ],
];

describe("markdown_conversion: the HTML of the preview has", () => {
  test.each(CASES)("%s", async (_id, body, validate) => {
    const { key } = await createUpdatedDraft(body);
    expectValid(validate(new HtmlValidator(await getPreviewHtml(await realSession(), key))));
  });
});

describe("markdown_conversion (playwright): the page of the preview has", () => {
  test("a table of contents that lists the headings", async () => {
    const { key } = await createUpdatedDraft("[TOC]\n\n## 見出し1\n\n本文1\n\n## 見出し2\n\n本文2");
    const { page } = await openPreview(await realSession(), key);
    expectValid(await new PreviewValidator(page).validateToc(["見出し1", "見出し2"]));
  });
});
