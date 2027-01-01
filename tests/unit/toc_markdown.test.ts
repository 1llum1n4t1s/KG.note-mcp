import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

const TOC_ELEMENT = "<table-of-contents";

describe("Toc Line Detection", () => {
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
});
