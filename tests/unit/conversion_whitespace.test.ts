import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseMarkdownFile } from "../../src/utils/file_parser.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds } from "../helpers/html.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const FULL_WIDTH_SPACE = "\u3000";

const KEPT = [FULL_WIDTH_SPACE, "\u00a0", "\u2003"];

const YOUTUBE_URL = "https://www.youtube.com/watch?v=NMHcEDcympM";

function toHtml(markdown: string): string {
  return withoutIds(markdownToHtml(markdown));
}

function quote(body: string, caption = ""): string {
  return `<figure><blockquote>${body}</blockquote><figcaption>${caption}</figcaption></figure>`;
}

function image(alt: string, caption: string): string {
  return `<figure><img src="https://example.com/a.png" alt="${alt}" width="620" height="457" contenteditable="false" draggable="false"><figcaption>${caption}</figcaption></figure>`;
}

const PAIRS = [
  ["paragraph-start", "□a", "<p>□a</p>"],
  ["paragraph-end", "a□", "<p>a□</p>"],
  ["line-break", "□a□\n□b□", "<p>□a□<br>□b□</p>"],
  ["alone", "□", "<p>□</p>"],
  ["paragraph-between", "a\n\n□\n\nb", "<p>a</p><p>□</p><p>b</p>"],
  ["lines-alone", "□\n□", "<p>□<br>□</p>"],
  ["heading", "## □a□", "<h2>□a□</h2>"],
  ["heading-alone", "## □", "<h2>□</h2>"],
  ["heading-line-break", "## □a□<br>□b□", "<h2>□a□<br>□b□</h2>"],
  ["item", "- □a□", "<ul><li><p>□a□</p></li></ul>"],
  ["item-alone", "- □", "<ul><li><p>□</p></li></ul>"],
  ["item-line-break", "- □a□\n  □b□", "<ul><li><p>□a□<br>□b□</p></li></ul>"],
  ["item-paragraphs", "1. □a\n\n   □b□", "<ol><li><p>□a</p><p>□b□</p></li></ol>"],
  ["nested-item", "- a\n  - □b□", "<ul><li><p>a</p><ul><li><p>□b□</p></li></ul></li></ul>"],
  ["between-lists", "- a\n\n□\n\n- b", "<ul><li><p>a</p></li></ul><p>□</p><ul><li><p>b</p></li></ul>"],
  ["quote", "> □a□\n> □b□", quote("<p>□a□<br>□b□</p>")],
  ["quote-paragraph", "> a\n>\n> □\n>\n> b", quote("<p>a</p><p>□</p><p>b</p>")],
  ["quote-alone", "> □", quote("<p>□</p>")],
  ["nested-quote", "> a\n>\n> > □b□", quote("<p>a</p><blockquote><p>□b□</p></blockquote>")],
  ["citation", "> a□\n> — □b□", quote("<p>a□</p>", "□b□")],
  ["citation-alone", "> a\n> — □", quote("<p>a</p>", "□")],
  ["citation-link", "> a\n> — □b□ (http://x)", quote("<p>a</p>", '<a href="http://x">□b□</a>')],
  ["after-citation-link", "> a\n> — [b](http://x)□", quote("<p>a</p>", '<a href="http://x">b</a>□')],
  ["center", "->□a□<-", '<p style="text-align: center">□a□</p>'],
  ["right", "->□a□", '<p style="text-align: right">□a□</p>'],
  ["left", "<-□a□", '<p style="text-align: left">□a□</p>'],
  ["center-alone", "->□<-", '<p style="text-align: center">□</p>'],
  ["center-line-break", "->a□<br>□b<-", '<p style="text-align: center">a□<br>□b</p>'],
  ["image", '![□a□](https://example.com/a.png "□b□")', image("□a□", "□b□")],
  ["code-block", "```\n□a□\n```", '<pre class="codeBlock"><code>□a□\n</code></pre>'],
  ["bullet", "□- a", "<p>□- a</p>"],
  ["ordered", "□1. a", "<p>□1. a</p>"],
  ["hash", "□# a", "<p>□# a</p>"],
  ["quote-marker", "□> a", "<p>□&gt; a</p>"],
  ["thematic-break", "□---", "<p>□---</p>"],
  ["toc", "□[TOC]", "<p>□[TOC]</p>"],
  ["stock", "□^7203", "<p>□^7203</p>"],
  ["alignment", "□->a<-", "<p>□-&gt;a&lt;-</p>"],
];

describe("Kept Whitespace", () => {
  describe.each(KEPT)("%p", (space) => {
    test.each(PAIRS)("markdown to html: %s", (_id, markdown, html) => {
      expect(toHtml(markdown.replaceAll("□", space))).toBe(html.replaceAll("□", space));
    });

    test.each(PAIRS)("html to markdown: %s", (_id, markdown, html) => {
      expect(htmlToMarkdown(html.replaceAll("□", space))).toBe(markdown.replaceAll("□", space));
    });
  });

  test("entity", () => {
    expect(htmlToMarkdown("<p>&nbsp;a</p><p>&#12288;b</p>")).toBe("\u00a0a\n\n\u3000b");
  });

  test.each([
    ["<p><br>□</p>", "<br>&#12288;"],
    ["<p><br>□□</p>", "<br>&#12288;□"],
    ["<ol><li><p>a</p><p><br>□</p></li></ol>", "1. a\n\n   <br>&#12288;"],
    [quote("<p><br>□</p>", "b"), "> <br>&#12288;\n> — b"],
    ["<p><br>□a</p>", "<br>□a"],
    ["<p>a<br><br>□</p>", "a<br>\n□"],
    ["<h2><br>□</h2>", "## <br>□"],
  ])("line break before the space alone (%#)", (template, markdown) => {
    const html = template.replaceAll("□", FULL_WIDTH_SPACE);
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown.replaceAll("□", FULL_WIDTH_SPACE));
    expect(toHtml(result)).toBe(html);
  });

  test("setext heading", () => {
    expect(toHtml("\u3000a\u3000\n\u3000b\u3000\n===")).toBe("<h2>\u3000a\u3000<br>\u3000b\u3000</h2>");
  });

  test("heading with closing sequence", () => {
    expect(toHtml("## \u3000a\u3000 ##  ")).toBe("<h2>\u3000a\u3000</h2>");
  });

  test("heading still ends a paragraph", () => {
    expect(toHtml("a\n## b")).toBe("<p>a</p><h2>b</h2>");
    expect(toHtml("> a\n## b")).toBe(`${quote("<p>a</p>")}<h2>b</h2>`);
  });

  test("text before a paragraph in a list item", () => {
    expect(toHtml("- \u3000<p>a</p>")).toBe("<ul><li><p>\u3000</p><p>a</p></li></ul>");
  });

  test("link outside a paragraph", () => {
    expect(htmlToMarkdown('<a href="http://x">\u3000a</a>')).toBe("[\u3000a](http://x)");
  });
});

describe("Reading Is Unchanged", () => {
  test.each([`\u3000${YOUTUBE_URL}`, `${YOUTUBE_URL}\u3000`])("embed url after the space (%#)", (markdown) => {
    const html = toHtml(markdown);
    expect(html).toStartWith(`<figure data-src="${YOUTUBE_URL}"`);
    expect(html).not.toContain(FULL_WIDTH_SPACE);
  });

  test("image after the space", () => {
    expect(toHtml("\u3000![a](https://example.com/a.png)")).toBe(image("a", ""));
  });

  test("space as the citation separator", () => {
    expect(toHtml("> a\n> —\u3000b")).toBe(quote("<p>a</p>", "b"));
    expect(toHtml("> a\n> — b\u3000(http://x)")).toBe(quote("<p>a</p>", '<a href="http://x">b</a>'));
  });

  test("space after a citation link", () => {
    expect(toHtml("> a\n> — b (http://x)\u3000")).toBe(quote("<p>a</p>", '<a href="http://x">b</a>\u3000'));
  });

  test("dash and space only is no citation", () => {
    expect(toHtml("> a\n> —\u3000")).toBe(quote("<p>a<br>—\u3000</p>"));
  });
});

describe("Dropped Whitespace", () => {
  test.each(["<p> \ta\n </p>", "<p>a</p> \n", " <p>a</p>"])("around a paragraph (%#)", (html) => {
    expect(htmlToMarkdown(html)).toBe("a");
  });

  test.each(["<p><br></p>", "<p> </p>", "<p>\t<br>\n</p>"])("empty paragraph (%#)", (html) => {
    expect(htmlToMarkdown(html)).toBe("");
    expect(htmlToMarkdown(`<p>a</p>${html}<p>b</p>`)).toBe("a\n\nb");
  });

  test.each(["<u><br></u>", "<span> <br></span>", "<strong><br></strong><br>"])(
    "paragraph of line breaks in tags (%#)",
    (content) => {
      expect(htmlToMarkdown(`<p>a</p><p>${content}</p><p>b</p>`)).toBe("a\n\nb");
    },
  );

  test.each(["<p><span>    b*c*</span></p>", "<p>&#32;&#32;&#32;&#32;b*c*</p>", "<p><u><b>  </b>  b*c*</u></p>"])(
    "indentation makes no code block (%#)",
    (html) => {
      expect(withoutIds(markdownToHtml(htmlToMarkdown(`<p>a</p>${html}`)))).toBe("<p>a</p><p>b*c*</p>");
      expect(htmlToMarkdown(`<ul><li>${html}</li></ul>`)).toBe("- b\\*c*");
    },
  );

  test("many line breaks are read in a short time", () => {
    const html = `<p>a${"<br>".repeat(3000)}b</p>`;
    expect(withoutIds(markdownToHtml(htmlToMarkdown(html)))).toBe(html);
  });

  test.each(["", " \t\n"])("empty markdown (%#)", (markdown) => {
    expect(markdownToHtml(markdown)).toBe("");
  });
});

describe("File Body", () => {
  test.each([
    ["front-matter", "---\ntitle: T\n---\n\n□a\n\n□b□\n"],
    ["h1", "# T\n\n□a\n\n□b□\n"],
    ["h2", "## T\n□a\n\n□b□\n"],
    ["space-around-title", "# □T□ \n \n□a\n\n□b□\n"],
  ])("indentation is kept: %s", (_id, content) => {
    const path = join(makeTempDir(), "a.md");
    writeFileSync(path, content.replaceAll("□", FULL_WIDTH_SPACE));
    const article = parseMarkdownFile(path);
    expect(article.title).toBe("T");
    expect(article.body).toBe("\u3000a\n\n\u3000b\u3000");
  });
});
