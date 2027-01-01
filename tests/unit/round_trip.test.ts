import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const IMAGE = "https://assets.st-note.com/img/1700000000000-abcdefghij.png";

const LINK = "https://www.python.org/";

const VIDEO = "https://www.youtube.com/watch?v=NMHcEDcympM";

const IMG = `<img src="${IMAGE}" alt="a" />`;

const LINKED_IMG = `<a href="${LINK}">${IMG}</a>`;

const IMG_WITH_SYMBOLS = `<img src="${IMAGE}" alt="*b* ] &lt;p&gt; &quot;" title="c &quot;" />`;

function roundTrip(html: string): string {
  return withoutIdsAndKeys(markdownToHtml(htmlToMarkdown(html)));
}

function codeBlock(text: string): string {
  return `<pre class="codeBlock"><code>${text}</code></pre>`;
}

function quote(content: string, citation = ""): string {
  return `<figure><blockquote>${content}</blockquote><figcaption>${citation}</figcaption></figure>`;
}

function imageFigure(alt = "a"): string {
  return `<figure><img src="${IMAGE}" alt="${alt}" width="620" height="457" contenteditable="false" draggable="false"><figcaption></figcaption></figure>`;
}

describe("Code Block", () => {
  test.each(["```\nx = 1\n```", "    x = 1", "```python\nx = 1\n```"])(
    "code with the attributes markdown to html writes (%#)",
    (markdown) => {
      const html = markdownToHtml(markdown);
      expect(htmlToMarkdown(html)).toBe("```\nx = 1\n```");
    },
  );

  test.each([
    ["<pre><code>    def f():\n        pass\n</code></pre>", "```\n    def f():\n        pass\n```"],
    ["<pre>\tx\n</pre>", "```\n\tx\n```"],
    ["<pre><code>x</code></pre>", "```\nx\n```"],
    ["<pre><code>```python\nx\n```\n</code></pre>", "````\n```python\nx\n```\n````"],
    ["<pre><code>a `````` b\n</code></pre>", "```````\na `````` b\n```````"],
    ["<pre><code>a `b` c\n</code></pre>", "```\na `b` c\n```"],
  ])("markdown (%#)", (html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });

  describe.each([
    "    def f():\n        pass\n",
    "\tx\n",
    "\n\nx\n\n\n",
    "\n",
    "",
    "x  \n   \ny\t\n",
    "```python\nx\n```\n",
    "a\n```\nb\n```\nc\n",
    "````\n```\n",
    "~~~\nx\n~~~\n",
    "\u3000x\u3000\n",
    "&lt;code name=&quot;1&quot;&gt;x&lt;/code&gt;\n&amp;lt;\n",
  ])("case (%#)", (code) => {
    test.each(["{}", "<ul><li>{}</li></ul>", "<ol><li><p>b</p>{}</li></ol>", "quote"])(
      "code comes back (%#)",
      (wrap) => {
        const html = wrap === "quote" ? quote(codeBlock(code)) : wrap.replaceAll("{}", () => codeBlock(code));
        expect(roundTrip(html)).toBe(html);
      },
    );
  });
});

describe("Nested Lists", () => {
  test.each([
    "- a\n  - b\n    1. c\n    2. d\n- e",
    "- a\n  - b\n    1. c\n\n  a paragraph long enough to be cut off\n- e",
    "1. a\n   - b\n     1. c\n        - d\n   - e\n2. f",
    "- a\n  1. b\n     1. c\n     - d\n  - e\n    1. f",
  ])("lists of both types in three levels (%#)", (markdown) => {
    const html = markdownToHtml(markdown);
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(roundTrip(html)).toBe(withoutIdsAndKeys(html));
  });

  test.each([
    "<ul><li><p>a</p><ul><li><p>b</p></li></ul><p>c</p></li></ul>",
    `<ul><li><p>a</p><ol><li><p>b</p></li></ol>${codeBlock("c\n")}<ul><li><p>d</p></li></ul></li></ul>`,
    "<ol><li><p>a</p><ol><li><p>b</p></li></ol><p>c</p><ol><li><p>d</p></li></ol></li></ol>",
    "<ul><li><ul><li><p>a</p></li></ul></li><li><p>b</p></li></ul>",
    `<ol><li><ul><li>${codeBlock("a\nb\n")}</li></ul></li></ol>`,
    "<ul><li><ul><li><p>--</p></li></ul></li></ul>",
  ])("order in an item is kept (%#)", (html) => {
    expect(roundTrip(html)).toBe(html);
  });
});

describe("Image In Text", () => {
  test.each([
    [`<p>${IMG}<br>${IMG}</p>`, `![a](${IMAGE})\n![a](${IMAGE})`],
    [`<p>b${IMG}c</p>`, `b![a](${IMAGE})c`],
    [`<ul><li><p>b ${IMG}</p></li></ul>`, `- b ![a](${IMAGE})`],
    [`<p>b ${LINKED_IMG}</p>`, `b [![a](${IMAGE})](${LINK})`],
    [`<p style="text-align: center">${IMG}</p>`, `->![a](${IMAGE})<-`],
    [
      `<p>b <img title="x > y" alt="<p>a</p>" width="1" src="${IMAGE}?a=1&amp;b=2"></p>`,
      `b ![<p>a</p>](${IMAGE}?a=1&b=2 "x > y")`,
    ],
    [`<p>b <img src="${IMAGE}"></p>`, `b ![](${IMAGE})`],
    [`<p>${IMG}</p>`, `![a](${IMAGE})`],
  ])("markdown (%#)", (html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });

  describe.each([IMG, LINKED_IMG, IMG_WITH_SYMBOLS])("case (%#)", (image) => {
    test.each([
      "<p>{}<br>{}</p>",
      "<p>b*{}*c</p>",
      "<p><strong>b{}</strong></p>",
      "<ul><li><p>{}</p></li><li><p>b {} c</p></li></ul>",
      "<ol><li><p>b<br>{}</p><ul><li><p>{}</p></li></ul></li></ol>",
      '<ul><li><p>{}</p><pre class="codeBlock"><code>b\n</code></pre></li></ul>',
      "<h2>b {}</h2>",
      '<p style="text-align: center">{}</p>',
      '<p style="text-align: right">b<br>{}</p>',
      '<p style="text-align: left">{} b</p>',
      "<figure><blockquote><p>b {}</p><p>{}<br>c</p></blockquote><figcaption></figcaption></figure>",
      "<figure><blockquote><p>{}</p></blockquote><figcaption>b</figcaption></figure>",
    ])("image comes back (%#)", (block) => {
      const html = block.replaceAll("{}", () => image);
      expect(roundTrip(html)).toBe(html);
      expect(roundTrip(html.replaceAll(" />", ">"))).toBe(html);
    });
  });

  test.each([
    `${imageFigure()}<p>b ${IMG}</p>${imageFigure()}`,
    quote(`${imageFigure()}<p>b ${IMG}</p>`),
    `<ul><li><p>b</p></li><li>${imageFigure()}</li><li><p>c</p></li></ul>`,
    `<ul><li>${imageFigure()}<ul><li><p>b</p></li></ul></li></ul><p>c</p>`,
    `<ul><li><p>b</p></li><li><figure data-src="${VIDEO}" embedded-service="youtube" contenteditable="false"></figure></li></ul>`,
  ])("figures stay figures (%#)", (html) => {
    expect(roundTrip(html)).toBe(html);
  });
});
