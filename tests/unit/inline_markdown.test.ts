import "../isolation.ts";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import MarkdownIt from "markdown-it";
import { escapeText } from "../../src/utils/character_references.ts";
import { CENTERED, HEADING, inlineToMarkdown, LIST_ITEM, PARAGRAPH, QUOTE } from "../../src/utils/inline_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds } from "../helpers/html.ts";

function readParagraph(markdown: string): string {
  return withoutIds(markdownToHtml(markdown)).replace(/^<p>|<\/p>$/g, "");
}

describe("Escaping Is Minimal", () => {
  test.each(["a*b*c", "**x** y", "あ**「掴んだ」**い", "*a* **b** `c` [d](e) <f> &copy;", "*x* **x**", "x**x**!**x**"])(
    "every backslash is needed (%#)",
    (text) => {
      const content = escapeText(text);
      const markdown = inlineToMarkdown(content, PARAGRAPH);
      expect(readParagraph(markdown)).toBe(content);
      for (const { index } of markdown.matchAll(/\\/g)) {
        const without = markdown.slice(0, index) + markdown.slice(index + 1);
        expect(readParagraph(without)).not.toBe(content);
      }
    },
  );
});

describe("Context", () => {
  test.each([
    ["paragraph", PARAGRAPH, "\\^7203\n— #"],
    ["list-item", LIST_ITEM, "^7203\n— #"],
    ["quote", QUOTE, "^7203<br />— #"],
    ["heading", HEADING, "^7203<br>— \\#"],
    ["aligned", CENTERED, "^7203<br>— #"],
  ])("line start and end: %s", (_id, context, markdown) => {
    expect(inlineToMarkdown("^7203<br>— #", context)).toBe(markdown);
  });

  test("empty content", () => {
    expect(inlineToMarkdown("", PARAGRAPH)).toBe("");
    expect(inlineToMarkdown(" <br> ", PARAGRAPH)).toBe("");
  });
});

describe("Long Block", () => {
  afterEach(() => {
    mock.restore();
  });

  const UNIT = "a*b*c snake_case_name 2 * 3 [x](y) 日本語の文です。";
  test("round trip", () => {
    const content = UNIT.repeat(100);
    expect(readParagraph(inlineToMarkdown(content, PARAGRAPH))).toBe(content);
  });

  test("text read as text is not escaped", () => {
    const markdown = inlineToMarkdown(UNIT.repeat(20), PARAGRAPH);
    expect(markdown.split("snake_case_name 2 * 3").length - 1).toBe(20);
  });

  test("amount read is near linear", () => {
    const parse = spyOn(MarkdownIt.prototype, "parse");
    const parseInline = spyOn(MarkdownIt.prototype, "parseInline");
    function charactersRead(repeat: number): number {
      parse.mockClear();
      parseInline.mockClear();
      inlineToMarkdown(UNIT.repeat(repeat), PARAGRAPH);
      return [...parse.mock.calls, ...parseInline.mock.calls].reduce((total, [source]) => total + source.length, 0);
    }

    const short = charactersRead(20);
    expect(short).toBeGreaterThan(0);
    expect(charactersRead(200)).toBeLessThan(30 * short);
  });
});
