import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { decodeHTML } from "entities";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

describe("Html To Markdown", () => {
  test("code block conversion", () => {
    const html = `<pre name="abc12345" id="abc12345" class="codeBlock"><code>def hello():
    print("Hello")</code></pre>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("```");
    expect(result).toContain("def hello():");
    expect(result).toContain('print("Hello")');
  });

  test("code block preserves newlines", () => {
    const html = `<pre class="codeBlock"><code>line1
line2
line3</code></pre>`;
    expect(htmlToMarkdown(html)).toBe("```\nline1\nline2\nline3\n```");
  });

  test("heading conversion", () => {
    let html = '<h1 name="abc" id="abc">Heading 1</h1>';
    let result = htmlToMarkdown(html);
    expect(result).toBe("# Heading 1");
    html = '<h2 name="abc" id="abc">Heading 2</h2>';
    result = htmlToMarkdown(html);
    expect(result).toBe("## Heading 2");
    html = '<h3 name="abc" id="abc">Heading 3</h3>';
    result = htmlToMarkdown(html);
    expect(result).toBe("### Heading 3");
  });

  test("paragraph conversion", () => {
    const html = '<p name="abc" id="abc">This is a paragraph.</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("This is a paragraph.");
    expect(result).not.toContain("<p");
  });

  test("unordered list conversion", () => {
    const html = `<ul name="abc" id="abc">
            <li><p name="def">Item 1</p></li>
            <li><p name="ghi">Item 2</p></li>
            <li><p name="jkl">Item 3</p></li>
        </ul>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("- Item 1");
    expect(result).toContain("- Item 2");
    expect(result).toContain("- Item 3");
  });

  test("ordered list conversion", () => {
    const html = `<ol name="abc" id="abc">
            <li><p name="def">First</p></li>
            <li><p name="ghi">Second</p></li>
            <li><p name="jkl">Third</p></li>
        </ol>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("1. First");
    expect(result).toContain("2. Second");
    expect(result).toContain("3. Third");
  });

  test("nested list conversion", () => {
    const html = `<ul name="abc" id="abc">
            <li><p name="def">Item A</p>
                <ul name="nested">
                    <li><p name="sub1">Sub-item A1</p></li>
                    <li><p name="sub2">Sub-item A2</p></li>
                </ul>
            </li>
            <li><p name="ghi">Item B</p></li>
        </ul>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("- Item A");
    expect(result).toContain("Sub-item A1");
    expect(result).toContain("Sub-item A2");
    expect(result).toContain("- Item B");
    const lines = result.trim().split("\n");
    const subItems = lines.filter((line) => line.includes("Sub-item"));
    for (const line of subItems) {
      expect(line.startsWith("  ") || line.startsWith("    ")).toBe(true);
    }
  });

  test("blockquote conversion", () => {
    const html = `<figure name="abc" id="abc">
            <blockquote><p name="def">This is a quote</p></blockquote>
            <figcaption></figcaption>
        </figure>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("> This is a quote");
  });

  test("blockquote with citation", () => {
    const html = `<figure name="abc" id="abc">
            <blockquote><p name="def">知識は力なり</p></blockquote>
            <figcaption>フランシス・ベーコン</figcaption>
        </figure>`;
    expect(htmlToMarkdown(html)).toBe("> 知識は力なり\n> — フランシス・ベーコン");
  });

  test("blockquote with citation url", () => {
    const html = `<figure name="abc" id="abc">
            <blockquote><p name="def">引用テキスト</p></blockquote>
            <figcaption><a href="https://example.com">出典名</a></figcaption>
        </figure>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("> 引用テキスト");
    expect(result).toContain("出典名");
    expect(result).toContain("https://example.com");
  });

  test("blockquote multiline", () => {
    const html = `<figure name="abc" id="abc">
            <blockquote><p name="def">Line 1<br>Line 2<br>Line 3</p></blockquote>
            <figcaption></figcaption>
        </figure>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("> Line 1");
    expect(result).toContain("> Line 2");
    expect(result).toContain("> Line 3");
  });

  test("image conversion", () => {
    const html = `<figure name="abc" id="abc">
            <img src="https://example.com/image.png" alt="Alt text" width="620" height="457">
            <figcaption></figcaption>
        </figure>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("![Alt text](https://example.com/image.png)");
  });

  test("image with caption", () => {
    const html = `<figure name="abc" id="abc">
            <img src="https://example.com/image.png" alt="Alt text" width="620" height="457">
            <figcaption>Caption text</figcaption>
        </figure>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain('![Alt text](https://example.com/image.png "Caption text")');
  });

  test("link conversion", () => {
    const html = '<p name="abc"><a href="https://example.com">Example</a></p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[Example](https://example.com)");
  });

  test("bold conversion", () => {
    const html = '<p name="abc">This is <strong>bold</strong> text.</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("**bold**");
  });

  test("italic conversion", () => {
    const html = '<p name="abc">This is <em>italic</em> text.</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("*italic*");
  });

  test("inline code conversion", () => {
    const html = '<p name="abc">Use <code>code</code> here.</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("`code`");
  });

  test("uuid attributes removed", () => {
    const html = '<p name="abc12345-6789-abcd-ef01-234567890abc" id="abc12345-6789-abcd-ef01-234567890abc">Text</p>';
    const result = htmlToMarkdown(html);
    expect(result).not.toContain("abc12345-6789-abcd-ef01-234567890abc");
    expect(result).toContain("Text");
  });

  test("html entities decoded", () => {
    const html = '<p name="abc">&lt;tag&gt; &amp; &quot;quoted&quot;</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("<tag>");
    expect(result).toContain("&");
    expect(result).toContain('"quoted"');
  });

  test("empty input", () => {
    expect(htmlToMarkdown("")).toBe("");
    expect(htmlToMarkdown("   ")).toBe("");
    expect(htmlToMarkdown("\n\n")).toBe("");
  });

  test("horizontal rule conversion", () => {
    const html = '<hr name="abc" id="abc">';
    const result = htmlToMarkdown(html);
    expect(result).toContain("---");
  });

  test("roundtrip simple", () => {
    const original = "# Heading\n\nThis is a paragraph.";
    expect(htmlToMarkdown(markdownToHtml(original))).toBe("## Heading\n\nThis is a paragraph.");
  });

  test("roundtrip complex", () => {
    const original = `# Title

This is a **bold** and *italic* paragraph.

- Item 1
- Item 2

\`\`\`
code block
\`\`\`

> Quote text`;
    const html = markdownToHtml(original);
    const result = htmlToMarkdown(html);
    expect(result).toContain("Title");
    expect(result).toContain("bold");
    expect(result).toContain("italic");
    expect(result).toContain("Item 1");
    expect(result).toContain("code block");
    expect(result).toContain("Quote");
  });

  test("code block without codeblock class", () => {
    const html = `<pre name="abc"><code>
def hello():
    print("Hello")
\`\`\`</code></pre>`;
    expect(htmlToMarkdown(html)).toBe('````\n\ndef hello():\n    print("Hello")\n```\n````');
  });

  test("code block with fence markers in the code", () => {
    const html = `<pre><code>\`\`\`python
x = 1
y = 2
\`\`\`</code></pre>`;
    expect(htmlToMarkdown(html)).toBe("````\n```python\nx = 1\ny = 2\n```\n````");
  });

  test("code block pre without code tag", () => {
    const html = `<pre>def hello():
    print("Hello")
</pre>`;
    const result = htmlToMarkdown(html);
    expect(result).toContain("```");
    expect(result).toContain("def hello():");
    expect(result).toContain('print("Hello")');
    const fenceCount = result.split("```").length - 1;
    expect(fenceCount).toBe(2);
  });

  test("strikethrough conversion", () => {
    const html = '<p name="abc">This is <s>deleted</s> text.</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("~~deleted~~");
  });

  test.each([
    ["<p>a<del>「b」</del>c</p>", "a~~「b」~~c"],
    ["<p><del>x</del></p>", "~~x~~"],
    ["<p>a<DEL>b</DEL>c</p>", "a~~b~~c"],
    ["<p>a<strike>「b」</strike>c</p>", "a~~「b」~~c"],
    ["<p><strike>x</strike></p>", "~~x~~"],
    ["<p>a<s>b</s>c</p>", "a~~b~~c"],
  ])("strikethrough tags (%#)", (html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });

  test("roundtrip strikethrough", () => {
    const original = "This is ~~deleted~~ text.";
    const html = markdownToHtml(original);
    const result = htmlToMarkdown(html);
    expect(result).toContain("~~deleted~~");
  });

  test("toc element to markdown", () => {
    const html = '<div class="p-TableOfContents">...</div>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[TOC]");
  });

  test("toc element with full classname", () => {
    const html = '<div class="p-editorTableOfContents__wrapper TableOfContents">...</div>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[TOC]");
  });

  test("toc element preserves surrounding content", () => {
    const html = '<h1>Title</h1><div class="TableOfContents">...</div><h2>Section</h2>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[TOC]");
    expect(result).toContain("# Title");
    expect(result).toContain("## Section");
  });

  test("toc with section tag", () => {
    const html = '<section class="TableOfContents">...</section>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[TOC]");
  });

  test("toc with nav tag", () => {
    const html = '<nav class="TableOfContents">...</nav>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("[TOC]");
  });

  test("text align center to markdown", () => {
    const html = '<p name="abc" id="abc" style="text-align: center">中央寄せ</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("->中央寄せ<-");
  });

  test("text align right to markdown", () => {
    const html = '<p name="abc" id="abc" style="text-align: right">右寄せ</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("->右寄せ");
    expect(result).not.toContain("右寄せ<-");
  });

  test("text align left to markdown", () => {
    const html = '<p name="abc" id="abc" style="text-align: left">左寄せ</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("<-左寄せ");
  });

  test("text align with bold to markdown", () => {
    const html = '<p name="abc" id="abc" style="text-align: center"><strong>太字</strong>テキスト</p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("->**太字**テキスト<-");
  });

  test("text align with link to markdown", () => {
    const html = '<p name="abc" id="abc" style="text-align: center"><a href="https://example.com">リンク</a></p>';
    const result = htmlToMarkdown(html);
    expect(result).toContain("->[リンク](https://example.com)<-");
  });

  test("roundtrip text align center", () => {
    const original = "->中央寄せテキスト<-";
    const html = markdownToHtml(original);
    const result = htmlToMarkdown(html);
    expect(result).toContain("->中央寄せテキスト<-");
  });

  test("roundtrip text align right", () => {
    const original = "->右寄せテキスト";
    const html = markdownToHtml(original);
    const result = htmlToMarkdown(html);
    expect(result).toContain("->右寄せテキスト");
    expect(result).not.toContain("右寄せテキスト<-");
  });

  test("roundtrip text align left", () => {
    const original = "<-左寄せテキスト";
    const html = markdownToHtml(original);
    const result = htmlToMarkdown(html);
    expect(result).toContain("<-左寄せテキスト");
  });

  test("text align default not converted", () => {
    const html = '<p name="abc" id="abc">通常のテキスト</p>';
    const result = htmlToMarkdown(html);
    expect(result).not.toContain("->");
    expect(result).not.toContain("<-");
    expect(result).toContain("通常のテキスト");
  });
});

const LIST_IMAGE = '<img src="https://example.com/a.png" alt="i">';

describe("List Items Are Kept", () => {
  test.each([
    ["omitted-end-tags", "<ul><li>a<li>b</ul>", "- a\n- b"],
    ["omitted-end-tags-nested", "<ul><li>a<ul><li>b<li>c</ul><li>d</ul>", "- a\n  - b\n  - c\n- d"],
    ["omitted-end-tags-ordered", "<ol><li>a<li>b<li>c</ol>", "1. a\n2. b\n3. c"],
    ["text-outside-items", "<ul>見出し<li>a</li>外<li>b</li>末尾</ul>", "- 見出し\n- a\n\n  外\n- b\n\n  末尾"],
    [
      "image-between-items",
      `<ul><li>a</li>x ${LIST_IMAGE}<li>b</li></ul>`,
      "- a\n\n  x ![i](https://example.com/a.png)\n- b",
    ],
    [
      "figure-between-items",
      `<ul><li>a</li>${imageFigure("i", "c")}<li>b</li></ul>`,
      '- a\n\n  ![i](https://example.com/a.png "c")\n\n- b',
    ],
    ["heading-between-items", "<ul><li>a</li><h2>h</h2><li>b</li></ul>", "- a\n\n  ## h\n- b"],
    ["quote-between-items", `<ul><li>a</li>${quoteFigure("<p>q</p>")}<li>b</li></ul>`, "- a\n\n  > q\n- b"],
    ["code-between-items", "<ul><li>a</li><pre><code>x\n</code></pre><li>b</li></ul>", "- a\n\n  ```\n  x\n  ```\n- b"],
    ["link-element", '<ul><li><link rel="x">a</li><li>b</li></ul>', "- a\n- b"],
    ["no-item", "<ul>only text</ul>", "- only text"],
    ["list-between-items", "<ul><li>a</li><ol><li>n1</li></ol></ul>", "- a\n  1. n1"],
    ["item-without-list", `<li>${LIST_IMAGE}</li>`, "![i](https://example.com/a.png)"],
    ["list-without-end-tag", `<ul><li>${LIST_IMAGE}`, "![i](https://example.com/a.png)"],
    ["longer-name-is-no-list", "<ulx><li>a</li></ulx><ol-x>b</ol-x><ul><li>c</li></ul>", "a\n\nb\n\n- c"],
    [
      "text-after-list-with-omitted-end-tags",
      `<ul><li>a<li>b</ul><div><strong>x</strong><br>y ${LIST_IMAGE}</div>`,
      "- a\n- b\n\n**x**\ny ![i](https://example.com/a.png)",
    ],
  ])("%s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
  });
});

describe("List Conversion Completeness", () => {
  test("more than 100 top level lists are all converted", () => {
    const html = Array.from({ length: 105 }, (_, i) => `<ul><li>item${i}</li></ul>`).join("");
    const result = htmlToMarkdown(html);
    expect(result.split("\n\n")).toEqual(Array.from({ length: 105 }, (_, i) => `${"-*"[i % 2]} item${i}`));
  });

  test.each([
    ["<ul><li>a</li></ul>x<ul><li>b</li></ul><ul><li>c</li></ul>", "- a\n\nx\n\n- b\n\n* c"],
    ["<ul><li>a</li></ul>x<ul></ul><ul><li>b</li></ul>", "- a\n\nx\n\n- b"],
    ["<ul><li>a</li></ul><ul></ul><ul><li>b</li></ul>", "- a\n\n* b"],
  ])("only a list right after another one gets the other marker: %s", (html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["<ul/><li>a</li></ul><ul><li>b</li></ul>", "- a\n\n* b"],
    ["<ol/><li>a</li></ol><p>z</p>", "1. a\n\nz"],
  ])("a list whose opening tag ends with a slash is converted: %s", (html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("HTML without the matching closing tags keeps its images and formats", () => {
  const image = '<img src="https://assets.st-note.com/i.png" alt="i">';
  const quoted = (html: string): string => `<figure><blockquote>${html}</blockquote><figcaption></figcaption></figure>`;
  const imageMarkdown = "![i](https://assets.st-note.com/i.png)";

  test.each([
    ["overlapping lists", `<ul><li>a<ol><li>b</ul>${image} c</ol>`, `- a\n\n  b\n\n${imageMarkdown} c`],
    [
      "overlapping lists before a paragraph",
      `<ul><li>a<ol><li>b</li></ul><p>p</p>${image} <strong>c</strong></ol>`,
      `- a\n\n  b\n\np\n\n${imageMarkdown} **c**`,
    ],
    [
      "a list in a list that does not end",
      `<ol><li>a<ul><li><strong>b</strong><ol><li>c ${image}</li></ul></li><li>d</li></ol>`,
      `a\n\n- **b**\n\n  c ${imageMarkdown}\n\nd`,
    ],
    ["a heading", `<h2>x ${image} <strong>b</strong>`, `x ${imageMarkdown} **b**`],
    ["a heading closed as another one", `<h2>x ${image}</h3><p>z</p>`, `x ${imageMarkdown}\n\nz`],
    ["a heading after a closed one", `<h2>a</h2><h2>x ${image}`, `## a\n\nx ${imageMarkdown}`],
    ["a heading after an open paragraph", "<p>x<h2>a", "x\n\na"],
    ["a heading after a text", "x<h2>a<ul><li>b</li></ul>", "x\n\na\n\n- b"],
    ["two open headings", "<h2>a<h3>b<ul><li>c</li></ul>", "a\n\nb\n\n- c"],
    ["a list in a heading of a quote", quoted("<h2>a<ul><li>b</li></ul>c</h2>d"), "> a\n>\n> b\n>\n> c\n>\n> d"],
    ["a heading in a heading of a quote", quoted("<h2>a<h3>b</h3>c</h2>d"), "> a\n>\n> ### b\n>\n> c\n>\n> d"],
    ["a heading closed in an item of a quote", quoted("<h2>a<ul><li>b</h2>c"), "> a\n>\n> b\n>\n> c"],
    ["a closing tag of no heading in a quote", quoted("x</h2>y"), "> x\n>\n> y"],
    ["a heading in a blockquote without a figure", "<blockquote>x<h2>a<h2>b</h2></blockquote>", "x\n\na\n\n## b"],
    ["a list in a heading", "<h2>a<ul><li><strong>b</strong></li></ul></h2>", "a\n\n- **b**"],
    [
      "a list between an open heading and the next one",
      `<h2>a<p>p <strong>q</strong></p><ul><li>${image}</li></ul><h2>x</h2>`,
      `a\n\np **q**\n\n- ${imageMarkdown}\n\n## x`,
    ],
    ["a space in the closing tag of a heading", `<h2>x ${image}</h2 >`, `## x ${imageMarkdown}`],
    ["a space in the closing tag of a paragraph", `<p>x ${image}</p >`, `x ${imageMarkdown}`],
    ["spaces in the closing tags of code", "<pre><code>a\n  b</code ></pre ><p>z</p>", "```\na\n  b\n```\n\nz"],
  ])("%s", (_name, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

function attrs(n: number): string {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return `name="${id}" id="${id}"`;
}

function embedFigure(n: number, url: string, service: string): string {
  return `<figure ${attrs(n)} data-src="${url}" embedded-service="${service}" embedded-content-key="emb0123456789ab" contenteditable="false"></figure>`;
}

describe("Note Stored Content Is Kept", () => {
  test.each([
    ["https://www.youtube.com/watch?v=NMHcEDcympM", "youtube"],
    ["https://x.com/patraqushe/status/1326880858007990275", "twitter"],
    ["https://note.com/drillan/n/n7379c02632c9", "note"],
    ["https://gist.github.com/drillan/71aab0a37b413be66bedf6c011d7cd37", "gist"],
  ])("embed becomes url line (%#)", (url, service) => {
    const html = `<p ${attrs(1)}>前</p>${embedFigure(2, url, service)}<p ${attrs(3)}>後</p>`;
    expect(htmlToMarkdown(html)).toBe(`前\n\n${url}\n\n後`);
  });

  test("embed url with query is unescaped", () => {
    const html = embedFigure(1, "https://www.youtube.com/watch?v=NMHcEDcympM&amp;t=10", "youtube");
    expect(htmlToMarkdown(html)).toBe("https://www.youtube.com/watch?v=NMHcEDcympM&t=10");
  });

  test("stock embeds become stock notation", () => {
    const html =
      embedFigure(1, "https://money.note.com/companies/7203", "oembed") +
      embedFigure(2, "https://money.note.com/us-companies/AAPL", "oembed");
    expect(htmlToMarkdown(html)).toBe("^7203\n\n$AAPL");
  });

  test("table of contents element becomes toc marker", () => {
    const html = `<table-of-contents ${attrs(1)}></table-of-contents><h2 ${attrs(2)}>はじめに</h2>`;
    expect(htmlToMarkdown(html)).toBe("[TOC]\n\n## はじめに");
  });

  test("angle brackets in code block are kept", () => {
    const html = `<pre ${attrs(1)} class="codeBlock"><code>print("&lt;hello&gt;")\nif a &lt; b &amp;&amp; c &gt; d:\n</code></pre>`;
    expect(htmlToMarkdown(html)).toBe('```\nprint("<hello>")\nif a < b && c > d:\n```');
  });

  test("consecutive aligned paragraphs stay separate", () => {
    const html = `<p style="text-align: center" ${attrs(1)}>中央寄せ</p><p style="text-align: right" ${attrs(2)}>右寄せ</p><p style="text-align: left" ${attrs(3)}>左寄せ</p>`;
    expect(htmlToMarkdown(html)).toBe("->中央寄せ<-\n\n->右寄せ\n\n<-左寄せ");
  });

  test("list item without paragraph is kept", () => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>みかん</p><ul ${attrs(3)}><li>温州みかん<p></p></li><li><p ${attrs(4)}>伊予柑</p></li></ul></li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- みかん\n  - 温州みかん\n  - 伊予柑");
  });

  test.each([
    `<li><p ${attrs(2)}></p><pre ${attrs(3)} class="codeBlock"><code>code first\n</code></pre><p></p></li>`,
    `<li><pre ${attrs(3)} class="codeBlock"><code>code first\n</code></pre></li>`,
  ])("list item starting with code block is kept (%#)", (item) => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(4)}>前</p></li>${item}<li><p ${attrs(5)}>後</p></li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- 前\n- ```\n  code first\n  ```\n- 後");
  });
});

const TAG_WITH_ATTRIBUTES_PATTERN = /<(\/?[a-zA-Z][a-zA-Z0-9-]*)([^>]*?)\s*\/?>/g;
const CONTENT_ATTRIBUTE_PATTERN = /(?<![a-zA-Z-])(?:data-src|src|alt|style)="[^"]*"/g;

/** Returns the HTML with only the attributes that carry content; IDs and sizes differ between note.com and the result. */
function structure(html: string): string {
  return html.replace(TAG_WITH_ATTRIBUTES_PATTERN, (_, name: string, attributes: string) => {
    return `<${[name, ...(attributes.match(CONTENT_ATTRIBUTE_PATTERN) ?? [])].join(" ")}>`;
  });
}

const LIST = `<ul ${attrs(1)}><li><p ${attrs(2)}>項目 1</p></li><li><p ${attrs(3)}>項目 2</p></li></ul>`;

const LIST_MARKDOWN = "- 項目 1\n- 項目 2";

describe("Block After List Is Kept", () => {
  test.each([
    [
      "embed",
      embedFigure(4, "https://www.youtube.com/watch?v=NMHcEDcympM", "youtube"),
      "https://www.youtube.com/watch?v=NMHcEDcympM",
    ],
    ["stock", embedFigure(4, "https://money.note.com/companies/7203", "oembed"), "^7203"],
    ["paragraph", `<p ${attrs(4)}>段落</p>`, "段落"],
    [
      "image",
      `<figure ${attrs(4)}><img src="https://example.com/a.png" alt="画像" width="620" height="457" contenteditable="false" draggable="false"><figcaption></figcaption></figure>`,
      "![画像](https://example.com/a.png)",
    ],
    ["toc", `<table-of-contents ${attrs(4)}></table-of-contents>`, "[TOC]"],
    ["text_align", `<p style="text-align: center" ${attrs(4)}>中央</p>`, "->中央<-"],
    ["heading", `<h2 ${attrs(4)}>見出し</h2>`, "## 見出し"],
    [
      "blockquote",
      `<figure ${attrs(4)}><blockquote><p ${attrs(5)}>引用</p></blockquote><figcaption></figcaption></figure>`,
      "> 引用",
    ],
    ["code_block", `<pre ${attrs(4)} class="codeBlock"><code>x = 1\n</code></pre>`, "```\nx = 1\n```"],
    [
      "ordered_list",
      `<ol ${attrs(4)}><li><p ${attrs(5)}>一</p></li><li><p ${attrs(6)}>二</p></li></ol>`,
      "1. 一\n2. 二",
    ],
  ])("block after list round trips: %s", (_id, block, blockMarkdown) => {
    const html = LIST + block;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`${LIST_MARKDOWN}\n\n${blockMarkdown}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("paragraph after nested list round trips", () => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p><ul ${attrs(3)}><li><p ${attrs(4)}>b</p></li></ul></li></ul><p ${attrs(5)}>段落</p>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("- a\n  - b\n\n段落");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });
});

describe("Line Break Is Kept", () => {
  test("paragraph br becomes line break", () => {
    const html = `<p ${attrs(1)}>1行目<br>2行目</p><p ${attrs(2)}>A行<br>B行</p>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("1行目\n2行目\n\nA行\nB行");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("list item br becomes indented line break", () => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a<br>b</p><ul ${attrs(3)}><li><p ${attrs(4)}>c<br>d</p></li></ul></li></ul>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("- a\n  b\n  - c\n    d");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("ordered list item br round trips", () => {
    const html = `<ol ${attrs(1)}><li><p ${attrs(2)}>a<br>b</p></li></ol>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("1. a\n   b");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });
});

const YOUTUBE_URL = "https://www.youtube.com/watch?v=NMHcEDcympM";

const BLOCK_MARKER_LINES = [
  ["bullet-hyphen", "- b", "\\- b", "\\- b"],
  ["bullet-plus", "+ b", "\\+ b", "\\+ b"],
  ["bullet-asterisk", "* b", "\\* b", "\\* b"],
  ["bullet-empty", "-", "\\-", "\\-"],
  ["ordered-dot", "1. b", "1\\. b", "1\\. b"],
  ["ordered-paren", "1) b", "1\\) b", "1\\) b"],
  ["ordered-not-one", "2026. b", "2026\\. b", "2026\\. b"],
  ["blockquote", "&gt; b", "\\> b", "\\> b"],
  ["atx-heading", "# b", "\\# b", "\\# b"],
  ["atx-heading-3", "### b", "\\### b", "\\### b"],
  ["thematic-break-hyphen", "---", "\\---", "\\---"],
  ["thematic-break-asterisk", "***", "\\***", "\\***"],
  ["thematic-break-underscore", "_ _ _", "\\_ _ _", "\\_ _ _"],
  ["setext-underline", "===", "\\===", "\\==="],
  ["setext-underline-one", "=", "\\=", "\\="],
  ["fence-backtick", "```", "\\```", "\\```"],
  ["fence-tilde", "~~~", "\\~~~", "\\~~~"],
  ["html-block", "&lt;div&gt;", "\\<div>", "\\<div>"],
  ["html-block-closing-tag", "&lt;/div&gt;", "\\</div>", "\\</div>"],
  ["html-block-comment", "&lt;!-- a --&gt;", "\\<!-- a -->", "\\<!-- a -->"],
  ["link-reference-definition", "[a]: http://x", "\\[a]: http://x", "\\[a]: http://x"],
  ["toc", "[TOC]", "\\[TOC]", "[TOC]"],
  ["align-center", "-&gt;b&lt;-", "\\->b<-", "->b<-"],
  ["align-right", "-&gt;b", "\\->b", "->b"],
  ["align-left", "&lt;-b", "\\<-b", "<-b"],
  ["stock-jp", "^7203", "\\^7203", "^7203"],
  ["stock-us", "$AAPL", "\\$AAPL", "$AAPL"],
  ["embed-url", YOUTUBE_URL, YOUTUBE_URL.replaceAll(":", "\\:"), YOUTUBE_URL],
];

describe("Block Marker Is Escaped", () => {
  test.each(BLOCK_MARKER_LINES)("line after br in paragraph: %s", (_id, text, topLevel, _nested) => {
    const html = `<p ${attrs(1)}>a<br>${text}</p>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`a\n${topLevel}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each(BLOCK_MARKER_LINES)("first line of paragraph: %s", (_id, text, topLevel, _nested) => {
    const html = `<p ${attrs(1)}>${text}<br>a</p>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`${topLevel}\na`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each(BLOCK_MARKER_LINES)("line after br in bullet item: %s", (_id, text, _topLevel, nested) => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a<br>${text}</p></li></ul>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`- a\n  ${nested}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each(BLOCK_MARKER_LINES)("first line of ordered item: %s", (_id, text, _topLevel, nested) => {
    const html = `<ol ${attrs(1)}><li><p ${attrs(2)}>${text}</p></li></ol>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`1. ${nested}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each(BLOCK_MARKER_LINES)("line after br in blockquote: %s", (_id, text, _topLevel, nested) => {
    const html = quoteFigure(`<p ${attrs(2)}>a<br>${text}</p>`);
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`> a\n> ${nested}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("editor list item with hyphen line", () => {
    const html = `<ol ${attrs(1)} data-start="1"><li><p ${attrs(2)}>番号1<br>- 続き</p></li><li><p ${attrs(3)}>番号2</p></li></ol>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("1. 番号1\n   \\- 続き\n2. 番号2");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html.replaceAll(' data-start="1"', "")));
  });

  test.each([
    ["bold-paragraph", `<p ${attrs(1)}>a<br><strong>- b</strong></p>`, "a\n**- b**"],
    [
      "bold-blockquote",
      `<figure ${attrs(1)}><blockquote><p ${attrs(2)}>a<br><strong>- b</strong></p></blockquote><figcaption></figcaption></figure>`,
      "> a\n> **- b**",
    ],
    ["hash-without-space", `<p ${attrs(1)}>a<br>#b</p>`, "a\n#b"],
    ["hyphen-without-space", `<p ${attrs(1)}>a<br>-b</p>`, "a\n-b"],
    ["number-without-space", `<p ${attrs(1)}>a<br>1.b</p>`, "a\n1.b"],
    ["marker-inside-line", `<p ${attrs(1)}>a<br>b - c</p>`, "a\nb - c"],
  ])("line not read as block is not escaped: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });
});

describe("Ordered List Continuation Indent", () => {
  test.each([
    ["second-paragraph", `<ol ${attrs(1)}><li><p ${attrs(2)}>a</p><p ${attrs(3)}>b</p></li></ol>`, "1. a\n\n   b"],
    [
      "nested-bullet-list",
      `<ol ${attrs(1)}><li><p ${attrs(2)}>a</p><ul ${attrs(3)}><li><p ${attrs(4)}>b</p></li></ul></li></ol>`,
      "1. a\n   - b",
    ],
    [
      "nested-ordered-list",
      `<ol ${attrs(1)}><li><p ${attrs(2)}>a</p><ol ${attrs(3)}><li><p ${attrs(4)}>b</p><p ${attrs(5)}>c</p></li></ol></li></ol>`,
      "1. a\n   1. b\n\n      c",
    ],
    [
      "ordered-in-bullet",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p><ol ${attrs(3)}><li><p ${attrs(4)}>b</p><p ${attrs(5)}>c</p></li></ol></li></ul>`,
      "- a\n  1. b\n\n     c",
    ],
    [
      "code-block",
      `<ol ${attrs(1)}><li><p ${attrs(2)}>a</p><pre ${attrs(3)} class="codeBlock"><code>x\n</code></pre></li></ol>`,
      "1. a\n\n   ```\n   x\n   ```",
    ],
    [
      "tenth-item",
      `<ol ${attrs(1)}>${Array.from({ length: 10 - 1 }, (_, index) => index + 1)
        .map((n) => `<li><p ${attrs(n + 2)}>${n}</p></li>`)
        .join("")}<li><p ${attrs(20)}>10</p><p ${attrs(21)}>x</p></li></ol>`,
      `${Array.from({ length: 10 - 1 }, (_, index) => index + 1)
        .map((n) => `${n}. ${n}`)
        .join("\n")}\n10. 10\n\n    x`,
    ],
  ])("round trip: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });
});

function bullet(n: number, content: string): string {
  return `<ul ${attrs(n)}><li><p ${attrs(n + 1)}>${content}</p></li></ul>`;
}

function ordered(n: number, content: string): string {
  return `<ol ${attrs(n)}><li><p ${attrs(n + 1)}>${content}</p></li></ol>`;
}

describe("Adjacent Lists", () => {
  test.each([
    ["bullet", bullet(1, "a") + bullet(3, "b") + bullet(5, "c"), "- a\n\n* b\n\n- c"],
    ["ordered", ordered(1, "a") + ordered(3, "b") + ordered(5, "c"), "1. a\n\n1) b\n\n1. c"],
    [
      "ordered-editor-dom",
      '<ol data-start="1"><li><p>c</p></li></ol><ol data-start="1" class="orderedList"><li><p>d</p></li></ol>',
      "1. c\n\n1) d",
    ],
    [
      "nested",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p>${bullet(3, "b")}${bullet(5, "c")}${ordered(7, "d")}${ordered(9, "e")}</li></ul>`,
      "- a\n  - b\n  * c\n  1. d\n  1) e",
    ],
    [
      "item-content-of-second-ordered",
      `${ordered(1, "a")}<ol ${attrs(3)}><li><p ${attrs(4)}>b<br>c</p><p ${attrs(5)}>d</p>${ordered(6, "e")}</li><li><p ${attrs(8)}>f</p></li></ol>`,
      "1. a\n\n1) b\n   c\n\n   d\n   1. e\n2) f",
    ],
    [
      "code-block-in-second-bullet",
      `${bullet(1, "a")}<ul ${attrs(3)}><li><pre ${attrs(4)} class="codeBlock"><code>x\ny\n</code></pre></li></ul>`,
      "- a\n\n* ```\n  x\n  y\n  ```",
    ],
    [
      "code-block-in-second-ordered",
      `${ordered(1, "a")}<ol ${attrs(3)}><li><pre ${attrs(4)} class="codeBlock"><code>x\ny\n</code></pre></li></ol>`,
      "1. a\n\n1) ```\n   x\n   y\n   ```",
    ],
  ])("round trip: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each([
    ["whitespace", "\n"],
    ["empty-editor-paragraph", "<p><br></p>"],
    ["empty-list", "<ul></ul>"],
  ])("lists separated only by dropped content: %s", (_id, dropped) => {
    expect(htmlToMarkdown(ordered(1, "a") + dropped + ordered(3, "b"))).toBe("1. a\n\n1) b");
  });

  test("nested empty list between lists", () => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p>${ordered(3, "b")}<ul></ul>${ordered(5, "c")}</li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- a\n  1. b\n\n  1) c");
  });

  test.each([
    ["paragraph", `${ordered(1, "a")}<p ${attrs(3)}>p</p>${ordered(4, "b")}`, "1. a\n\np\n\n1. b"],
    ["horizontal-rule", `${bullet(1, "a")}<hr>${bullet(3, "b")}`, "- a\n\n---\n\n- b"],
    [
      "code-block",
      `${bullet(1, "a")}<pre ${attrs(3)} class="codeBlock"><code>x\n</code></pre>${bullet(4, "b")}`,
      "- a\n\n```\nx\n```\n\n- b",
    ],
    [
      "other-list-type",
      bullet(1, "a") + ordered(3, "b") + bullet(5, "c") + ordered(7, "d"),
      "- a\n\n1. b\n\n- c\n\n1. d",
    ],
    [
      "nested-in-different-items",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p>${bullet(3, "b")}</li><li><p ${attrs(5)}>c</p>${bullet(6, "d")}</li></ul>`,
      "- a\n  - b\n- c\n  - d",
    ],
  ])("lists not adjacent keep their marker: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["bold", "<strong>a</strong>", "**a**"],
    ["italic", "<em>a</em>", "*a*"],
    ["cjk-emphasis", "あ<strong>「掴んだ」</strong>い", "あ**「掴んだ」**い"],
    ["cjk-emphasis-at-start", "<strong>「掴んだ」</strong>い", "**「掴んだ」**い"],
    ["text-bullet", "* a", "\\* a"],
    ["text-thematic-break", "***", "\\***"],
    ["text-two-asterisks", "**", "\\**"],
    ["text-two-asterisks-first-line", "**<br>b", "\\**\n  b"],
  ])("asterisk marker before asterisks: %s", (_id, content, itemMarkdown) => {
    const html = bullet(1, "a") + bullet(3, content);
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(`- a\n\n* ${itemMarkdown}`);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });
});

const GITHUB_URL = "https://github.com/drillan/note-mcp";

describe("Inline Elements In List Item", () => {
  test.each([
    [
      "bold-italic-br",
      `<ul ${attrs(1)}><li><p ${attrs(2)}><strong>a</strong> b<br><em>c</em></p></li></ul>`,
      "- **a** b\n  *c*",
    ],
    [
      "ordered-link-strike-code",
      `<ol ${attrs(1)}><li><p ${attrs(2)}><a href="${GITHUB_URL}">x</a> と <s>y</s> と \`z\`</p></li></ol>`,
      `1. [x](${GITHUB_URL}) と ~~y~~ と \`z\``,
    ],
    [
      "nested",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>a</p><ol ${attrs(3)}><li><p ${attrs(4)}><strong>b</strong> と <em>c</em></p></li></ol></li></ul>`,
      "- a\n  1. **b** と *c*",
    ],
    [
      "second-paragraph",
      `<ol ${attrs(1)}><li><p ${attrs(2)}>a</p><p ${attrs(3)}><em>b</em> と \`c\`</p></li></ol>`,
      "1. a\n\n   *b* と `c`",
    ],
    [
      "with-code-block",
      `<ul ${attrs(1)}><li><p ${attrs(2)}><strong>a</strong></p><pre ${attrs(3)} class="codeBlock"><code>code\n</code></pre></li></ul>`,
      "- **a**\n\n  ```\n  code\n  ```",
    ],
    [
      "ruby-in-bold",
      `<ul ${attrs(1)}><li><p ${attrs(2)}><strong>｜重要《じゅうよう》</strong>な情報</p></li></ul>`,
      "- **｜重要《じゅうよう》**な情報",
    ],
    [
      "cjk-emphasis",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>あ<strong>「掴んだ」</strong>い</p></li><li><p ${attrs(3)}>あ<s>「掴んだ」</s>い</p></li></ul>`,
      "- あ**「掴んだ」**い\n- あ~~「掴んだ」~~い",
    ],
  ])("round trip: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each([
    [
      "bold-hyphen-after-br",
      `<ul ${attrs(1)}><li><p ${attrs(2)}>a<br><strong>- b</strong></p></li></ul>`,
      "- a\n  **- b**",
    ],
    ["bold-ordered-marker", `<ul ${attrs(1)}><li><p ${attrs(2)}><strong>1. a</strong></p></li></ul>`, "- **1. a**"],
    ["code-quote-marker", `<ol ${attrs(1)}><li><p ${attrs(2)}>\`&gt; a\`</p></li></ol>`, "1. `> a`"],
  ])("marker inside inline element is not escaped: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("marker after inline element is escaped", () => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a<br>- <strong>b</strong></p></li></ul>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("- a\n  \\- **b**");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test.each(["del", "strike"])("other strikethrough tags become tildes (%#)", (tag) => {
    const html = `<ul ${attrs(1)}><li><p ${attrs(2)}>a<${tag}>b</${tag}>c</p></li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- a~~b~~c");
  });
});

describe("Aligned Line Break", () => {
  test.each([
    ["center", "->a<br>- b<-"],
    ["right", "->a<br>- b"],
    ["left", "<-a<br>- b"],
  ])("round trip (%#)", (alignment, markdown) => {
    const html = `<p style="text-align: ${alignment}" ${attrs(1)}>a<br>- b</p>`;
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("empty lines are kept", () => {
    const html = `<p style="text-align: center" ${attrs(1)}><br>a<br><br>b<br></p>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("-><br>a<br><br>b<br><-");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("empty paragraph is dropped", () => {
    expect(htmlToMarkdown('<p>a</p><p style="text-align: center"><br></p><p>b</p>')).toBe("a\n\nb");
  });
});

function quoteFigure(paragraphs: string, caption = ""): string {
  return `<figure ${attrs(1)}><blockquote>${paragraphs}</blockquote><figcaption>${caption}</figcaption></figure>`;
}

describe("Blockquote Paragraphs", () => {
  test("two paragraphs", () => {
    const html = quoteFigure(`<p ${attrs(2)}>a</p><p ${attrs(3)}>b</p>`);
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("> a\n>\n> b");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("paragraphs with line breaks and citation", () => {
    const html = quoteFigure(`<p ${attrs(2)}>a<br>b</p><p ${attrs(3)}>c</p>`, "出典");
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe("> a\n> b\n>\n> c\n> — 出典");
    expect(structure(markdownToHtml(markdown))).toBe(structure(html));
  });

  test("empty paragraph is dropped", () => {
    const html = quoteFigure(`<p ${attrs(2)}>a</p><p ${attrs(3)}><br></p><p ${attrs(4)}>b</p>`);
    expect(htmlToMarkdown(html)).toBe("> a\n>\n> b");
  });
});

function imageFigure(alt: string, caption: string, src = "https://example.com/a.png"): string {
  return `<figure ${attrs(1)}><img src="${src}" alt="${alt}" width="620" height="457" contenteditable="false" draggable="false"><figcaption>${caption}</figcaption></figure>`;
}

function withHref(html: string): string {
  return html.replace(/\s(?:name|id)="[^"]*"/g, "");
}

const TEXT_SYMBOLS = [
  ["emphasis", "a*b*c", "a\\*b*c"],
  ["strong", "x **a** y", "x \\*\\*a** y"],
  ["underscore", "x _a_ y", "x \\_a_ y"],
  ["strikethrough", "x ~~a~~ y", "x \\~~a~~ y"],
  ["backslash", "a\\*b", "a\\\\*b"],
  ["link", "x [a](http://x) y", "x \\[a](http://x) y"],
  ["image", "x ![a](http://x) y", "x !\\[a](http://x) y"],
  ["tag", "a &lt;b&gt; c", "a \\<b> c"],
  ["autolink", "a &lt;http://x&gt; c", "a \\<http://x> c"],
  ["entity-lt", "x &amp;lt; y", "x \\&lt; y"],
  ["entity-copy", "x &amp;copy; y", "x \\&copy; y"],
  ["open-math", "x $${a_b*c* y", "x $${a_b\\*c* y"],
  ["cjk-strong", "あ**「掴んだ」**い", "あ\\**「掴んだ」**い"],
  ["cjk-strikethrough", "あ~~「掴んだ」~~い", "あ\\~~「掴んだ」~~い"],
];

const PLAIN_TEXTS = [
  "x $${a_b*c*}$$ y",
  "snake_case_name",
  "2 * 3 * 4",
  "C:\\dir\\x",
  "1 &lt; 2 &gt; 0",
  "｜漢字《かんじ》",
  "$${x}$$",
  "$${\\sum_{n=1}^{\\infty} \\frac{1}{n^2}}$$",
  "a*b",
  "a [b] (c) ! &amp; #d",
  "AT&amp;T",
  "__「掴んだ」__い",
  "x `a` y",
  "x `*a*` y",
];

describe("Text Symbols Are Escaped", () => {
  describe.each(TEXT_SYMBOLS)("%s", (_id, text, markdown) => {
    test.each([
      ["paragraph", "<p>{}</p>", "{}"],
      ["after-br", "<p>前<br>{}</p>", "前\n{}"],
      ["heading", "<h2>{}</h2>", "## {}"],
      ["bullet", "<ul><li><p>{}</p></li></ul>", "- {}"],
      ["ordered", "<ol><li><p>{}</p></li></ol>", "1. {}"],
      ["quote", quoteFigure("<p>{}</p>"), "> {}"],
      ["citation", quoteFigure("<p>q</p>", "{}"), "> q\n> — {}"],
      ["aligned", '<p style="text-align: center">{}</p>', "->{}<-"],
    ])("round trip: %s", (_id, htmlTemplate, markdownTemplate) => {
      const html = htmlTemplate.replaceAll("{}", () => text);
      const result = htmlToMarkdown(html);
      expect(result).toBe(markdownTemplate.replaceAll("{}", () => markdown));
      expect(structure(markdownToHtml(result))).toBe(structure(html));
    });
  });

  describe.each(TEXT_SYMBOLS)("%s", (_id, text) => {
    test.each(["strong", "em", "s"])("inside formatting (%#)", (tag) => {
      const html = `<p>あ<${tag}>${text}</${tag}>い</p>`;
      expect(structure(markdownToHtml(htmlToMarkdown(html)))).toBe(structure(html));
    });
  });

  describe.each(PLAIN_TEXTS)("case (%#)", (text) => {
    test.each(["<p>{}</p>", "<h2>{}</h2>", "<ul><li><p>{}</p></li></ul>"])(
      "text read as text is not escaped (%#)",
      (template) => {
        const html = template.replaceAll("{}", () => text);
        const result = htmlToMarkdown(html);
        expect(result.replaceAll(decodeHTML(text), "")).not.toContain("\\");
        expect(result).toContain(decodeHTML(text));
        expect(structure(markdownToHtml(result))).toBe(structure(html));
      },
    );
  });

  test.each([
    ["link-text", '<p><a href="https://note.com">a]b</a></p>', "[a\\]b](https://note.com)"],
    [
      "link-url-plain",
      '<p><a href="https://example.com/a_b_c?x=*y*&amp;z=1">a</a></p>',
      "[a](https://example.com/a_b_c?x=*y*&z=1)",
    ],
    ["link-url-paren", '<p><a href="https://example.com/a)b">a</a></p>', "[a](<https://example.com/a)b>)"],
    ["heading-closing-sequence", "<h2>a #</h2>", "## a \\#"],
    ["aligned-right-arrow", '<p style="text-align: right">a&lt;-</p>', "->a<\\-"],
    ["line-start-and-inline", "<p>a<br>* b*c*</p>", "a\n\\* b\\*c*"],
  ])("elements round trip: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(withHref(markdownToHtml(result))).toBe(withHref(html));
  });

  test.each([
    ["space-before-close", "<p><strong>a </strong>b</p>", "<strong>a </strong>b"],
    ["asterisk-before-close", "<p><strong>a*</strong>b</p>", "<strong>a*</strong>b"],
    ["quotation-mark", '<p><strong>"a"</strong>b</p>', '<strong>"a"</strong>b'],
    ["adjacent", "<p><strong>a</strong><strong>b</strong></p>", "<strong>a</strong>**b**"],
    ["italic-in-bold", "<p><strong><em>a</em></strong></p>", "**_a_**"],
    ["bold-in-italic", "<p><em><strong>a</strong></em></p>", "***a***"],
    ["bold-in-code", "<p><code><strong>a</strong></code></p>", "<code>**a**</code>"],
  ])("element without working delimiters is html: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(structure(markdownToHtml(result))).toBe(structure(html).replaceAll('"a"', "&quot;a&quot;"));
  });

  test.each([
    ["alt-emphasis", "a*b*", "", "![a\\*b*](https://example.com/a.png)"],
    ["alt-bracket", "a]b", "", "![a\\]b](https://example.com/a.png)"],
    ["caption-emphasis", "a", "a*b*", '![a](https://example.com/a.png "a*b*")'],
    ["caption-quotation-entity", "a", "a&quot;b&amp;lt;", '![a](https://example.com/a.png "a\\"b\\&lt;")'],
    ["tag", "&lt;b&gt;", "&lt;b&gt;", '![<b>](https://example.com/a.png "<b>")'],
  ])("image round trips: %s", (_id, alt, caption, markdown) => {
    const html = imageFigure(alt, caption);
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(structure(markdownToHtml(result))).toBe(structure(html));
  });

  test.each([
    ["dash-line", quoteFigure("<p>a<br>— b</p>"), "> a<br />— b"],
    ["with-citation", quoteFigure("<p>a<br>— b</p>", "出典"), "> a<br />— b\n> — 出典"],
    ["first-line-is-no-citation", quoteFigure("<p>— a</p>"), "> — a"],
    ["dash-without-space", quoteFigure("<p>a<br>—b</p>"), "> a\n> —b"],
    ["outside-quote", "<p>a<br>— b</p>", "a\n— b"],
  ])("dash line in quote is no citation: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(structure(markdownToHtml(result))).toBe(structure(html));
  });

  test("citation link with symbols", () => {
    const html = quoteFigure("<p>q</p>", '<a href="https://example.com/*a*?b=1&amp;c=2">x*y*</a>');
    const result = htmlToMarkdown(html);
    expect(result).toBe("> q\n> — x\\*y* (https://example.com/\\*a*?b=1&c=2)");
    expect(withHref(markdownToHtml(result))).toBe(withHref(html));
  });

  test.each([
    ["emphasis", "<p>a *b</p>", "c* d", "> a \\*b\n> — c* d"],
    ["code", "<p>a `b</p>", "c` d", "> a \\`b\n> — c` d"],
    ["code-in-citation", "<p>a `b</p>", "`c`", "> a \\`b\n> — `c`"],
    ["last-paragraph", "<p>x</p><p>a *b<br></p>", "c* d", "> x\n>\n> a \\*b<br>\n> — c* d"],
    ["nested", "<p>x</p><blockquote><p>a *b</p></blockquote>", "c*", "> x\n>\n> > a \\*b\n> > — c*"],
    ["link", "<p>a *b</p>", '<a href="https://example.com">c* d</a>', "> a \\*b\n> — c* d (https://example.com)"],
    ["line-break-in-citation", "<p>a</p>", "b<br>c", "> a\n> — b<br>c"],
  ])("symbols of quote and citation do not pair: %s", (_id, body, caption, markdown) => {
    const html = quoteFigure(body, caption);
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(withHref(markdownToHtml(result))).toBe(withHref(html));
  });

  test("code block is unchanged", () => {
    const html = '<pre class="codeBlock"><code>a*b*c &amp;lt; \\* [a](b) `x`\n</code></pre>';
    expect(htmlToMarkdown(html)).toBe("```\na*b*c &lt; \\* [a](b) `x`\n```");
  });

  test("code block in quote is kept", () => {
    const html = quoteFigure('<p>a</p><pre class="codeBlock"><code>x*y*z\n</code></pre>');
    expect(htmlToMarkdown(html)).toBe("> a\n>\n> ```\n> x*y*z\n> ```");
  });

  test("quote in list item is kept", () => {
    const html = `<ul><li><p>a</p>${quoteFigure("<p>b*c*<br>d</p>")}</li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- a\n\n  > b\\*c*\n  > d");
  });

  test("image in list item is not escaped", () => {
    const html = `<ul><li><p>a</p>${imageFigure("b*c*", "")}</li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- a\n\n  ![b\\*c*](https://example.com/a.png)");
  });
});

const CODE = '<pre class="codeBlock"><code>{}\n</code></pre>';

const URL = "https://www.python.org/";

const MARK = String.fromCodePoint(64976);

describe("Text Is Never Read As Placeholder", () => {
  describe.each([
    "__BLOCK_0__",
    "a __BLOCK_0__ b",
    "__CODE_BLOCK_0__",
    `${MARK}0${MARK}`,
    `a${MARK}b`,
    `${MARK}x0${MARK}x`,
    `${MARK}${MARK}xx`,
    `${MARK}x${MARK}`,
    `${MARK}${MARK}0${MARK}${MARK}`,
    `${MARK}*__a__*`,
    `*__a__*${MARK}`,
  ])("case (%#)", (text) => {
    test.each([
      "<p>{}</p>",
      "<h2>{}</h2>",
      "<ul><li><p>{}</p></li></ul>",
      "<ol><li><p>a</p><p>{}</p></li></ol>",
      '<p style="text-align: center">{}</p>',
      "<p>a<br><strong>{}</strong></p>",
      "<p>`{}`</p>",
      '<p><a href="https://example.com">{}</a></p>',
      CODE,
      quoteFigure("<p>{}</p>"),
      quoteFigure("<p>q</p>", "{}"),
      quoteFigure("<p>q</p>", '<a href="https://example.com">{}</a>'),
      imageFigure("{}", "{}"),
    ])("round trip beside a code block (%#)", (template) => {
      const html = CODE.replaceAll("{}", "x") + template.replaceAll("{}", () => text);
      expect(withHref(markdownToHtml(htmlToMarkdown(html)))).toBe(withHref(html));
    });
  });

  test.each(["__BLOCK_0__", `${MARK}0${MARK}`])("url is kept (%#)", (text) => {
    const url = `https://example.com/${text}`;
    const html = `${CODE.replaceAll("{}", "x")}<p><a href="${url}">a</a></p>${imageFigure("a", "", url)}`;
    expect(htmlToMarkdown(html)).toBe(`\`\`\`\nx\n\`\`\`\n\n[a](${url})\n\n![a](${url})`);
  });

  test.each(["&#xFDD0;0&#xFDD0;", "&#64976;0&#64976;"])("entity cannot make a placeholder (%#)", (entity) => {
    expect(htmlToMarkdown(`${CODE.replaceAll("{}", "x")}<p>a</p>${entity}`)).toBe("```\nx\n```\n\na\n\n0");
  });
});

describe("Figure Inside Block", () => {
  test.each([
    ["heading", `<h2>${imageFigure("a", "")}</h2>`, "## ![a](https://example.com/a.png)"],
    ["aligned", `<p style="text-align: center">${imageFigure("a", "")}</p>`, "->![a](https://example.com/a.png)<-"],
    ["quote", quoteFigure(`<p>q</p>${imageFigure("a*b*", "")}`), "> q\n>\n> ![a\\*b*](https://example.com/a.png)"],
  ])("image: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("Structure Is Kept", () => {
  test.each([
    ["two", "<p>a<br><br>b</p>", "a<br>\nb"],
    ["three", "<p>a<br><br><br>b</p>", "a\n<br>\nb"],
    ["start-and-end", "<p><br>a<br></p>", "<br>a<br>"],
    ["in-bold", "<p><strong>a<br><br>b</strong></p>", "**a<br>\nb**"],
    ["before-block-marker", "<p>a<br><br>- b</p>", "a<br>\n\\- b"],
    ["bullet", "<ul><li><p>a<br><br>b</p></li></ul>", "- a<br>\n  b"],
    ["ordered", "<ol><li><p>a<br><br>b</p></li></ol>", "1. a<br>\n   b"],
    ["quote", quoteFigure("<p>a<br><br>b</p>"), "> a<br>\n> b"],
    ["quote-dash-line", quoteFigure("<p>a<br><br>— b</p>"), "> a\n> <br />— b"],
    ["heading", "<h2>a<br>b</h2>", "## a<br>b"],
    ["heading-two", "<h3>a<br><br>b</h3>", "### a<br><br>b"],
  ])("line breaks: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(structure(markdownToHtml(result))).toBe(structure(html));
  });

  test.each(["<p><br></p>", "<p><br><br></p>", "<p> <br class='x'> </p>"])(
    "paragraph of line breaks only is dropped (%#)",
    (html) => {
      expect(htmlToMarkdown(`<p>a</p>${html}<p>b</p>`)).toBe("a\n\nb");
    },
  );

  test.each([
    ["nested", "<p>a</p><blockquote><p>b</p></blockquote>", "", "> a\n>\n> > b"],
    ["paragraph-after", "<p>a</p><blockquote><p>b<br>c</p></blockquote><p>d</p>", "", "> a\n>\n> > b\n> > c\n>\n> d"],
    [
      "three-levels",
      "<p>a</p><blockquote><p>b</p><blockquote><p>c</p></blockquote></blockquote>",
      "",
      "> a\n>\n> > b\n> >\n> > > c",
    ],
    ["adjacent", "<blockquote><p>a</p></blockquote><blockquote><p>b</p></blockquote>", "", "> > a\n>\n> > b"],
    ["citation", "<p>a</p><blockquote><p>b</p></blockquote>", "出典", "> a\n>\n> > b\n> > — 出典"],
    ["dash-line", "<p>a</p><blockquote><p>b*c*<br>— d</p></blockquote>", "", "> a\n>\n> > b\\*c*<br />— d"],
  ])("nested quotes: %s", (_id, body, caption, markdown) => {
    const html = quoteFigure(body, caption);
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(structure(markdownToHtml(result))).toBe(structure(html));
  });

  describe.each(["strong", "em", "s", "del", "strike", "code"])("case (%#)", (tag) => {
    test.each(["<p>{}</p>", "<h2>{}</h2>", "<ul><li><p>{}</p></li></ul>", imageFigure("a", "{}"), "{}"])(
      "attributes do not change the markdown (%#)",
      (template) => {
        const plain = template.replaceAll("{}", () => `あ<${tag}>b</${tag}>う`);
        const withAttribute = template.replaceAll("{}", () => `あ<${tag} class="x">b</${tag}>う`);
        expect(htmlToMarkdown(withAttribute)).toBe(htmlToMarkdown(plain));
        expect(htmlToMarkdown(plain)).not.toBe(htmlToMarkdown(template.replaceAll("{}", "あbう")));
      },
    );
  });
});

describe("Block After Text Outside Paragraph", () => {
  describe.each(["<div>注記</div>", "<center>注記</center>", "注記", "<div>\n  注記\n</div>\n"])(
    "case (%#)",
    (text) => {
      test.each([
        ["heading", "<h2>見出し</h2>", "## 見出し"],
        ["paragraph", "<p>段落</p>", "段落"],
        ["aligned", '<p style="text-align: center">中央</p>', "->中央<-"],
        ["bullet", "<ul><li><p>a</p></li></ul>", "- a"],
        ["ordered", "<ol><li><p>a</p></li></ol>", "1. a"],
        ["horizontal-rule", "<hr />", "---"],
        ["toc", "<table-of-contents></table-of-contents>", "[TOC]"],
        ["toc-class", '<div class="TableOfContents">...</div>', "[TOC]"],
      ])("blank line: %s", (_id, block, markdown) => {
        expect(htmlToMarkdown(`${text}${block}<p>後</p>`)).toBe(`注記\n\n${markdown}\n\n後`);
      });
    },
  );

  test("indented html", () => {
    expect(htmlToMarkdown("<div>\n  <h2>a</h2>\n  <p>b</p>\n  <hr>\n  <p>c</p>\n</div>")).toBe("## a\n\nb\n\n---\n\nc");
  });

  test("lists around text keep the usual marker", () => {
    const html = "<ul><li><p>a</p></li></ul><div>注記</div><ul><li><p>b</p></li></ul>";
    expect(htmlToMarkdown(html)).toBe("- a\n\n注記\n\n- b");
  });

  test("image in the text is one paragraph", () => {
    const html = '<div>注記 <img src="https://example.com/a.png" alt="a"></div><h2>b</h2>';
    expect(htmlToMarkdown(html)).toBe("注記 ![a](https://example.com/a.png)\n\n## b");
  });
});

describe("Block Tags Between Texts", () => {
  test.each([
    ["div", "<div>a</div><div>b</div>", "a\n\nb"],
    ["center-then-paragraph", "<center>a</center><p>b</p>", "a\n\nb"],
    ["nested", "<section>a<div>b</div>c</section>d", "a\n\nb\n\nc\n\nd"],
    ["address-article", "<address>a</address><article>b</article>", "a\n\nb"],
    ["quote-without-figure", "<blockquote>a</blockquote><blockquote>b</blockquote>", "a\n\nb"],
    ["definition", "<dl><dt>a</dt><dd>b</dd></dl>", "a\n\nb"],
    ["details", "<details><summary>a</summary>b</details>", "a\n\nb"],
    [
      "table",
      "<table>\n  <tr>\n    <th>a</th>\n    <th>b</th>\n  </tr>\n  <tr><td>c</td></tr>\n</table>",
      "a\n\nb\n\nc",
    ],
    ["attributes-and-indentation", "<DIV class='x'>a</DIV>\n      <div>b</div>", "a\n\nb"],
    ["item-without-list", "<menu><li>a</li><li>b</li></menu>", "a\n\nb"],
    ["in-item", "<ul><li><div>a</div><div>b</div></li></ul>", "- a\n\n  b"],
    ["in-quote", quoteFigure("<div>a</div><div>b</div>"), "> a\n>\n> b"],
    ["in-paragraph", "<p><div>a</div><div>b</div></p>", "a\n\nb"],
    ["symbols", "<div># a</div><div>- b</div><div>c*d*</div>", "\\# a\n\n\\- b\n\nc\\*d*"],
    ["empty", "<div>a</div><div></div><div> </div><div>b</div>", "a\n\nb"],
    ["adjacent-lists", "<ul><li><p>a</p></li></ul><div></div><ul><li><p>b</p></li></ul>", "- a\n\n* b"],
    ["toc", "<div>a</div><div><table-of-contents></table-of-contents></div>b", "a\n\n[TOC]\n\nb"],
    ["code", `<div>a${CODE.replaceAll("{}", "x")}b</div>`, "a\n\n```\nx\n```\n\nb"],
    ["in-link", `<a href="${URL}"><div>a</div><div>b</div></a>`, `[a](${URL})\n\n[b](${URL})`],
    ["text-and-paragraph-in-link", `<div>a <a href="${URL}"><p>b</p></a></div>`, `a\n\n[b](${URL})`],
  ])("paragraphs: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["span", "<div>a<span>b</span>c</div>", "abc"],
    ["other-inline-tags", "<div>a<kbd>b</kbd><font>c</font><q>d</q></div>", "abcd"],
    ["line-break", "<div>a<br>b</div>", "a\nb"],
    ["link", `<div>a<a href="${URL}">b</a>c</div>`, `a[b](${URL})c`],
    ["strong", "<div>a<strong>b</strong>c</div>", "a**b**c"],
  ])("inline tags do not separate: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["link", `<a href="${URL}"><div>a</div></a>`, `[a](${URL})`],
    ["link-in-item", `<ul><li><a href="${URL}"><div>a</div></a></li></ul>`, `- [a](${URL})`],
    ["link-in-quote", quoteFigure(`<a href="${URL}"><div>a</div></a>`), `> [a](${URL})`],
    ["paragraph-in-link", `<div><a href="${URL}"><p>a</p></a></div>`, `[a](${URL})`],
    ["strong", "<strong><div>a</div></strong>", "**a**"],
    ["heading", "<h2><div>a</div><div>b</div></h2>", "## a b"],
    ["heading-in-item", "<ul><li><h2><div>a</div><div>b</div></h2></li></ul>", "- ## a b"],
    ["aligned-paragraph", '<p style="text-align: center"><div>a</div><div>b</div></p>', "->a b<-"],
    ["citation", quoteFigure("<p>a</p>", "<div>b</div><div>c</div>"), "> a\n> — b c"],
    ["caption", imageFigure("a", "<div>b</div><div>c</div>"), '![a](https://example.com/a.png "b c")'],
  ])("one line: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("Block Inside Item Or Quote", () => {
  test.each([
    [
      "bullet-heading-then-paragraph",
      "<ul><li><h2>手順</h2><p>a<br>b</p></li><li><p>c</p></li></ul>",
      "- ## 手順\n\n  a\n  b\n- c",
    ],
    ["heading-after-paragraph", "<ol><li><p>a</p><h3>b</h3></li></ol>", "1. a\n\n   ### b"],
    ["headings-alone", "<ul><li><h2>a</h2></li><li><h3>b</h3></li></ul>", "- ## a\n- ### b"],
    ["heading-then-list", "<ul><li><h2>a</h2><ol><li><p>b</p></li></ol></li></ul>", "- ## a\n  1. b"],
    [
      "heading-in-nested-item",
      "<ul><li><p>a</p><ol><li><h2>b</h2><p>c</p></li></ol></li></ul>",
      "- a\n  1. ## b\n\n     c",
    ],
    ["formatting", "<ul><li><h2><strong>a</strong> b*c*<br>d</h2></li></ul>", "- ## **a** b\\*c*<br>d"],
    ["empty-heading", "<ul><li><h2></h2><p>a</p></li></ul>", "- ##\n\n  a"],
    ["text-with-hash", "<ul><li><p># a</p></li></ul>", "- \\# a"],
    [
      "heading-then-code",
      `${CODE.replaceAll("{}", "x")}<ol><li><h2>a</h2>${CODE.replaceAll("{}", "y")}</li></ol>`,
      "```\nx\n```\n\n1. ## a\n\n   ```\n   y\n   ```",
    ],
    ["rule-alone", "<ul><li><hr /></li><li><p>a</p></li></ul>", "- ___\n- a"],
    ["rule-between-paragraphs", "<ul><li><p>a</p><hr /><p>b</p></li></ul>", "- a\n\n  ___\n\n  b"],
    ["rule-with-other-bullet", "<ul><li><p>a</p></li></ul><ul><li><hr /></li></ul>", "- a\n\n* ___"],
    [
      "quote",
      quoteFigure("<h2>a*b*</h2><p>b</p><hr /><p>c</p>", "出典"),
      "> ## a\\*b*\n>\n> b\n>\n> ___\n>\n> c\n> — 出典",
    ],
    ["nested-quote", quoteFigure("<p>a</p><blockquote><h3>b</h3></blockquote>"), "> a\n>\n> > ### b"],
    ["quote-in-item", `<ul><li>${quoteFigure("<h2>a</h2>")}</li></ul>`, "- > ## a"],
  ])("round trip: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(withHref(markdownToHtml(result))).toBe(withHref(html));
  });

  test("heading with figure", () => {
    const html = `<ul><li><h2>a ${imageFigure("b", "")}</h2></li></ul>`;
    expect(htmlToMarkdown(html)).toBe("- ## a\n\n  ![b](https://example.com/a.png)");
  });

  test("empty heading in quote is left out", () => {
    const html = quoteFigure("<h2></h2><p>a</p><h3> </h3>", "出典");
    expect(htmlToMarkdown(html)).toBe("> a\n> — 出典");
  });

  test("kept figure is unchanged", () => {
    const figure = "<figure><blockquote><h2>a</h2><hr></blockquote><video></video></figure>";
    expect(htmlToMarkdown(figure)).toBe(figure);
  });
});

describe("Inline Element Around Blocks", () => {
  test.each([
    ["b", "<b><p>a</p><p>b</p><p>c</p></b>", "a\n\nb\n\nc"],
    ["i", "<i><div>a</div><div>b</div></i>", "a\n\nb"],
    ["anchor-without-link", '<a name="top"><p>a</p><p>b</p></a>', "a\n\nb"],
    ["attribute-ending-in-href", '<a data-href="x"><p>a</p><p>b</p></a>', "a\n\nb"],
    ["aligned", '<b><p style="text-align: center">a</p><p>b</p></b>', "->a<-\n\nb"],
    ["image", `<b><p>a</p>${imageFigure("x", "")}<p>b</p></b>`, "a\n\n![x](https://example.com/a.png)\n\nb"],
    ["b-across-paragraphs", "<p><b>a</p><p>b</p><p>c</b></p>", "a\n\nb\n\nc"],
    ["strong-across-paragraphs", "<p><strong>a</p><p>b</p><p>c</strong></p>", "**a**\n\n**b**\n\n**c**"],
    ["code-in-strong", `<strong><p>a</p>${CODE.replaceAll("{}", "x")}</strong>`, "**a**\n\n```\nx\n```"],
    ["code-in-heading", `<h2><div>a</div>${CODE.replaceAll("{}", "x")}</h2><p>b</p>`, "## a\n\n```\nx\n```\n\nb"],
    ["em-across-unclosed-paragraph", "<p>a<em>b<p>c</em>d</p>", "a*b*\n\n*c*d"],
    ["heading-in-strong", "<strong><h2>a</h2></strong>", "## **a**"],
    ["paragraphs-in-strong", "<strong><p>a</p><p>b</p></strong>c", "**a**\n\n**b**\n\nc"],
    [
      "nested-in-link",
      `<a href="${URL}"><h2>a</h2><em>b<p>c</p></em></a>`,
      `## [a](${URL})\n\n[*b*](${URL})\n\n[*c*](${URL})`,
    ],
    [
      "link-in-link",
      `<a href="${URL}"><p>a</p><p>b <a href="${GITHUB_URL}">c</a></p><p>d</p></a>`,
      `[a](${URL})\n\nb [c](${GITHUB_URL})\n\n[d](${URL})`,
    ],
    [
      "blocks-in-link-in-link",
      `<a href="${URL}"><p>a</p><a href="${GITHUB_URL}"><p>b</p><p>c</p></a></a>`,
      `[a](${URL})\n\n[b](${GITHUB_URL})\n\n[c](${GITHUB_URL})`,
    ],
    [
      "link-in-link-of-one-text",
      `<p><a href="${URL}">a <a href="${GITHUB_URL}">b</a></a> c</p>`,
      `[a ](${URL})[b](${GITHUB_URL}) c`,
    ],
    [
      "only-links-in-link",
      `<a href="${URL}"><a href="${GITHUB_URL}">a</a> <a href="${GITHUB_URL}">b</a></a>`,
      `[a](${GITHUB_URL}) [b](${GITHUB_URL})`,
    ],
    ["strong-without-end", "<p><strong>a</p><p>b</p>", "**a**\n\nb"],
    ["link-around-image", `<a href="${URL}">${imageFigure("x", "")}</a>`, `[![x](https://example.com/a.png)](${URL})`],
    ["s-in-quote", quoteFigure("<s><p>a</p><p>b</p></s>", "c"), "> ~~a~~\n>\n> ~~b~~\n> — c"],
    ["list-in-em", "<em><ul><li><p>a</p><p>b</p></li></ul></em>", "- *a*\n\n  *b*"],
    ["rule-in-s", "<s>a<hr>b</s>", "~~a~~\n\n---\n\n~~b~~"],
  ])("blocks stay apart: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test("code in html tags of markdown", () => {
    const markdown = "<i>\n\n説明\n\n```\ncode\n```\n\n本文の続き\n\n</i>\n\n次";
    const result = htmlToMarkdown(markdownToHtml(markdown));
    expect(result).toBe("説明\n\n```\ncode\n```\n\n本文の続き\n\n次");
  });
});

describe("Text Outside Paragraph", () => {
  describe.each([
    ["line-breaks", "a<br>b<br>c"],
    ["heading-marker", "# a"],
    ["list-markers", "- a<br>- b"],
    ["tag-as-text", "&lt;script&gt;a"],
    ["symbols", "a*b*c [d](e) $${x*y*z}$$"],
    ["inline", `<strong>a</strong>b <code>c*d*</code> <a href="${URL}">e</a>`],
    ["toc-as-text", "[TOC]"],
  ])("case: %s", (_id, text) => {
    test.each([
      ["alone", "{}"],
      ["between-headings", "<h2>x</h2>{}<h2>y</h2>"],
      ["between-paragraphs", "<p>x</p>{}<p>y</p>"],
      ["between-lists", "<ul><li>x</li></ul>{}<ol><li>y</li></ol>"],
      ["between-rules", "<hr>{}<hr>"],
      ["between-code-blocks", `${CODE.replaceAll("{}", "x")}{}${CODE.replaceAll("{}", "y")}`],
      ["between-figures", `${imageFigure("x", "")}{}${imageFigure("y", "")}`],
      ["after-table-of-contents", "<table-of-contents></table-of-contents>{}"],
    ])("same as in a paragraph: %s", (_id, html) => {
      const result = htmlToMarkdown(html.replaceAll("{}", () => text));
      expect(result).toBe(htmlToMarkdown(html.replaceAll("{}", () => `<p>${text}</p>`)));
    });
  });

  test.each([
    ["line-breaks", "<h2>a</h2>b<br>c<br>d<h2>e</h2>", "## a\n\nb\nc\nd\n\n## e"],
    ["heading-marker", "<p>a</p># b<p>c</p>", "a\n\n\\# b\n\nc"],
    ["no-block", "a<br>b", "a\nb"],
    ["line-break-alone", "<p>a</p><br><p>b</p>", "a\n\nb"],
    ["unclosed-paragraph", "<p># a<br>b", "\\# a\nb"],
    ["unclosed-paragraphs", "<p>a<p># b", "a\n\n\\# b"],
    ["heading-after-unclosed-paragraph", "<p>a<h2>b</h2># c", "a\n\n## b\n\n\\# c"],
    ["list-after-unclosed-paragraph", "<p>a<ul><li><p>b</li><li>c</li></ul># d", "a\n\n- b\n- c\n\n\\# d"],
    [
      "table-of-contents-in-item",
      "<ul><li><p>a</p><table-of-contents></table-of-contents></li><li>b</li></ul>",
      "- a\n\n  [TOC]\n- b",
    ],
    ["table-of-contents-in-text", "<p>a<table-of-contents></table-of-contents>b</p>", "a\n\n[TOC]\n\nb"],
  ])("markdown: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("Block In Caption", () => {
  test.each([
    [
      "code-of-image",
      imageFigure("a", `b${CODE.replaceAll("{}", "x<br>y")}c`),
      '![a](https://example.com/a.png "b `x y ` c")',
    ],
    ["code-of-quote", quoteFigure("<p>a</p>", `b${CODE.replaceAll("{}", "x")}c`), "> a\n> — b `x ` c"],
    [
      "code-of-small-image",
      '<figure><img src="https://example.com/a.png" width="300"><figcaption>a<pre>x\ny</pre>b</figcaption></figure>',
      '<figure><img src="https://example.com/a.png" width="300"><figcaption>a <pre>x y</pre> b</figcaption></figure>',
    ],
    ["table-of-contents", quoteFigure("<p>a</p>", "b<table-of-contents></table-of-contents>"), "> a\n> — b"],
    ["image", quoteFigure("<p>a</p>", `b${imageFigure("c", "")}`), "> a\n> — b !\\[c](https://example.com/a.png)"],
    [
      "code-of-attachment",
      '<figure embedded-service="attachment" embedded-content-key="k"><a href="https://example.com/a"><pre>x</pre></a></figure>',
      '<figure embedded-service="attachment" embedded-content-key="k"><a href="https://example.com/a">x</a></figure>',
    ],
  ])("text: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("List In Quote Without Paragraphs", () => {
  test.each([
    ["bullets", "<ul><li>a</li><li>b</li></ul>", "> a\n>\n> b"],
    ["text-after-list", "<ol><li>a</li></ol>b", "> a\n>\n> b"],
    ["nested", "a<ul><li>b<ul><li>c</li></ul></li></ul>", "> a\n>\n> b\n>\n> c"],
    ["paragraphs", "<p>a</p><ul><li><p>b</p></li><li><p>c</p></li></ul>", "> a\n>\n> b\n>\n> c"],
  ])("items are paragraphs: %s", (_id, body, markdown) => {
    expect(htmlToMarkdown(quoteFigure(body))).toBe(markdown);
  });
});

describe("Html Comment", () => {
  test.each([
    ["in-text", "<p>a<!-- x -->b</p>", "ab"],
    ["between", "<p>a</p><!-- x --><p>b</p>", "a\n\nb"],
    ["alone", "<p><!-- x --></p><p>b</p>", "b"],
    ["tags-inside", "<p>a</p><!--\n<h2>x</h2>\n<ul><li>y</li></ul>\n--><p>b</p>", "a\n\nb"],
    ["unclosed-tags-inside", "<p>a</p><!-- <figure><ul> --><p>b</p>", "a\n\nb"],
    ["code-inside", "<p>a</p><!-- <pre><code>x</code></pre> --><p>b</p>", "a\n\nb"],
    ["heading", "<h2>a<!-- x --></h2>", "## a"],
    ["item", "<ul><li><p>a<!-- x --></p></li><li><!-- x --></li></ul>", "- a"],
    ["quote", quoteFigure("<p>a<!-- x --></p>", "b<!-- y -->"), "> a\n> — b"],
    ["empty-comments", "<p>a<!---->b<!-->c</p>", "abc"],
    ["text", "<p>&lt;!-- a --&gt;</p>", "\\<!-- a -->"],
    ["text-in-line", "<p>a &lt;!-- b --&gt;</p>", "a \\<!-- b -->"],
    ["code", "<pre><code><!-- a -->\n</code></pre>", "```\n<!-- a -->\n```"],
    ["code-text", "<pre>&lt;!-- a --&gt;\n</pre>", "```\n<!-- a -->\n```"],
    [
      "attribute",
      '<p>b<img src="https://example.com/a.png" alt="<!-- a -->"></p>',
      "b![<!-- a -->](https://example.com/a.png)",
    ],
    ["other-end", "<p>a<!-- x --!>b</p><p>c</p>", "ab\n\nc"],
    ["start-in-attribute", '<p data-x="<!--">a</p><p>b</p><!-- x --><p>c</p>', "a\n\nb\n\nc"],
    ["single-quotes", "<p data-x='<!--'>a</p><p>b</p><!-- x --><p>c</p>", "a\n\nb\n\nc"],
    ["comment-in-attribute", '<p data-x="<!-- x -->">a</p><p>b</p>', "a\n\nb"],
    ["link", `<p><a href="${URL}?a=<!--">b</a></p><p>c</p><!-- x -->`, `[b](${URL}?a=<!--)\n\nc`],
    ["quotes-outside-tags", "<p>it's</p><!-- \"x' --><p>a</p>", "it's\n\na"],
  ])("markdown: %s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });
});

describe("Id Written As Text", () => {
  const ids = `name="0192f0c1-2b3c-4d5e-8f90-a1b2c3d4e5f6" id="0192f0c1-2b3c-4d5e-8f90-a1b2c3d4e5f6"`;

  test.each([
    ["paragraph", "<p>a {}</p>", "a {}"],
    ["heading", "<h2>a {}</h2>", "## a {}"],
    ["item", "<ul><li><p>a {}</p></li></ul>", "- a {}"],
    ["nested-item", "<ul><li><p>a {}</p><ol><li><p>b {}</p></li></ol></li></ul>", "- a {}\n  1. b {}"],
    ["quote", "<figure><blockquote><p>a {}</p></blockquote><figcaption>b {}</figcaption></figure>", "> a {}\n> — b {}"],
    ["centered", '<p style="text-align: center">a {}</p>', "->a {}<-"],
    ["outside-paragraph", "<div>a {}</div>", "a {}"],
  ])("comes back: %s", (_id, template, expected) => {
    const html = template.replaceAll("{}", ids);
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(expected.replaceAll("{}", ids));
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
  });

  test.each([
    ["inline-code", `<p><code>a ${ids}</code></p>`, `\`a ${ids}\``],
    ["tag-in-code", `<p><code>&lt;p ${ids}&gt;</code></p>`, `\`<p ${ids}>\``],
    ["code-block", `<pre><code>&lt;p ${ids}&gt;</code></pre>`, `\`\`\`\n<p ${ids}>\n\`\`\``],
  ])("code comes back: %s", (_id, html, expected) => {
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe(expected);
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
  });

  test("id of an element is dropped", () => {
    expect(htmlToMarkdown(`<h2 ${ids}>a</h2><div ${ids}><p ${ids}>b</p></div><span ${ids}>c</span>`)).toBe(
      "## a\n\nb\n\nc",
    );
  });
});

describe("Ordered List Start", () => {
  test.each([
    ["two-items", '<ol start="3"><li><p>a</p></li><li><p>b</p></li></ol>', "3. a\n4. b"],
    ["zero", '<ol start="0"><li><p>a</p></li></ol>', "0. a"],
    [
      "wider-marker",
      '<ol start="9"><li><p>a</p><p>b</p></li><li><p>c</p><p>d</p></li></ol>',
      "9. a\n\n   b\n10. c\n\n    d",
    ],
    ["adjacent", '<ol><li><p>a</p></li></ol><ol start="2"><li><p>b</p></li></ol>', "1. a\n\n2) b"],
    ["after-paragraph", '<ul><li><p>a</p><ol start="3"><li><p>b</p></li></ol></li></ul>', "- a\n\n  3. b"],
    [
      "after-quote",
      `<ul><li>${quoteFigure("<p>a</p>")}<ol start="3"><li><p>b</p></li></ol></li></ul>`,
      "- > a\n\n  3. b",
    ],
    ["item-of-list", '<ul><li><ol start="3"><li><p>b</p></li></ol></li></ul>', "- 3. b"],
    ["largest-number", '<ol start="999999999"><li><p>a</p></li><li><p>b</p></li></ol>', "999999999. a\n999999999. b"],
  ])("round trip: %s", (_id, html, markdown) => {
    const result = htmlToMarkdown(html);
    expect(result).toBe(markdown);
    expect(withHref(markdownToHtml(result))).toBe(withHref(html));
  });

  test.each([
    ['data-start="4"', 4],
    ['data-start="1" class="orderedList"', 1],
    ['start="3" data-start="1"', 3],
    ['start="03"', 3],
    ['start="1000000000"', 1],
    ['start="-1"', 1],
    ['start="x"', 1],
    ['start=""', 1],
  ])("attribute (%#)", (attributes, number) => {
    expect(htmlToMarkdown(`<p>p</p><ol ${attributes}><li><p>a</p></li></ol>`)).toBe(`p\n\n${number}. a`);
  });
});
