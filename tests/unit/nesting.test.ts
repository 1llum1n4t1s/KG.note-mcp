import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { ErrorCode } from "../../src/errors.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { noteApiError } from "../helpers/rejection.ts";

function nestedList(depth: number): string {
  return Array.from({ length: depth }, (_, level) => `${"  ".repeat(level)}- L${level}E`).join("\n");
}

function nestedQuote(depth: number): string {
  return `${"> ".repeat(depth)}text`;
}

describe("Markdown To Html", () => {
  test.each([9, 10, 20, 49])("every item of nested lists is kept (%#)", (depth) => {
    const html = markdownToHtml(nestedList(depth));
    const missing = Array.from({ length: depth }, (_, level) => `L${level}E`).filter((item) => !html.includes(item));
    expect(missing).toEqual([]);
  });

  test.each([19, 20, 99])("text of nested quotes is kept (%#)", (depth) => {
    expect(markdownToHtml(nestedQuote(depth))).toContain("text");
  });

  test.each([nestedList(50), nestedList(120), nestedQuote(100), nestedQuote(300)])(
    "deeper content is an error (%#)",
    async (markdown) => {
      const error = await noteApiError(() => markdownToHtml(markdown));
      expect(error.message).toContain("入れ子が深すぎる");
      expect(error.code).toBe(ErrorCode.CONVERSION_FAILED);
    },
  );

  test.each([`${"[".repeat(4000)}text`, `${"![".repeat(1000)}text${"](x)".repeat(1000)}`])(
    "nested brackets keep their text (%#)",
    (text) => {
      expect(markdownToHtml(text)).toContain("text");
    },
  );

  test("deepest lists come back", () => {
    const markdown = nestedList(49);
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
  });

  test("deepest quotes come back", () => {
    const markdown = nestedQuote(99);
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
  });
});

function formatting(depth: number): string {
  const pairs = Math.floor(depth / 2);
  return `${"<strong><em>".repeat(pairs)}a${"</em></strong>".repeat(pairs)}`;
}

describe("Html To Markdown", () => {
  test.each(["<p>{}</p>", "<h2>{}</h2>", "<ul><li><p>{}</p></li></ul>"])(
    "deep formatting is an error (%#)",
    async (block) => {
      const error = await noteApiError(() => htmlToMarkdown(block.replaceAll("{}", () => formatting(1200))));
      expect(error.message).toContain("入れ子が深すぎる");
      expect(error.code).toBe(ErrorCode.CONVERSION_FAILED);
    },
  );

  test("formatting up to the limit is converted", () => {
    expect(htmlToMarkdown(`<p>${formatting(100)}</p>`)).toContain("a");
  });

  test("unclosed tags count", () => {
    expect(() => {
      htmlToMarkdown(`<p>${"<strong>".repeat(1200)}a</p>`);
    }).toThrow("入れ子が深すぎる");
  });
});
