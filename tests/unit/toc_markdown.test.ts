import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

const TOC_ELEMENT = "<table-of-contents";

describe("Toc Line Detection", () => {
  test("toc at start", () => {
    expect(markdownToHtml("[TOC]\n## Heading")).toContain(TOC_ELEMENT);
  });

  test("toc in middle", () => {
    expect(markdownToHtml("# Title\n\n[TOC]\n\n## Section")).toContain(TOC_ELEMENT);
  });

  test("no toc", () => {
    expect(markdownToHtml("# Title\n## Section")).not.toContain(TOC_ELEMENT);
  });

  test("partial toc is text", () => {
    const result = markdownToHtml("[TOC and more text");
    expect(result).not.toContain(TOC_ELEMENT);
    expect(result).toContain("[TOC and more text");
  });

  test("toc with text after on same line is text", () => {
    const result = markdownToHtml("[TOC] some text after");
    expect(result).not.toContain(TOC_ELEMENT);
    expect(result).toContain("[TOC] some text after");
  });

  test("toc with text before on same line is text", () => {
    const result = markdownToHtml("Some text [TOC]");
    expect(result).not.toContain(TOC_ELEMENT);
    expect(result).toContain("Some text [TOC]");
  });
});

describe("Toc Conversion", () => {
  test("only first toc is converted and the rest removed", () => {
    const result = markdownToHtml("[TOC]\n## A\n[TOC]\n## B");
    expect(result.split(TOC_ELEMENT).length - 1).toBe(1);
    expect(result).not.toContain("[TOC]");
  });

  test("toc in code block is kept", () => {
    const result = markdownToHtml("```\n[TOC]\n```\n\n[TOC]");
    expect(result).toContain(">[TOC]\n</code></pre>");
    expect(result.split(TOC_ELEMENT).length - 1).toBe(1);
  });

  test("toc in inline code is kept", () => {
    const result = markdownToHtml("Use `[TOC]` marker\n\n[TOC]");
    expect(result).toContain(">Use `[TOC]` marker</p>");
    expect(result.split(TOC_ELEMENT).length - 1).toBe(1);
  });

  test("toc at document start", () => {
    expect(markdownToHtml("[TOC]\n# Title").startsWith(TOC_ELEMENT)).toBe(true);
  });

  test("toc at document end", () => {
    expect(markdownToHtml("# Title\n[TOC]").endsWith("</table-of-contents>")).toBe(true);
  });
});

describe("Markdown To Html With Toc", () => {
  test("empty content with only toc", () => {
    const content = "[TOC]";
    const result = markdownToHtml(content);
    expect(result).toContain("<table-of-contents");
    expect(result).toContain("</table-of-contents>");
    expect(result).not.toContain("§§TOC§§");
  });
});
