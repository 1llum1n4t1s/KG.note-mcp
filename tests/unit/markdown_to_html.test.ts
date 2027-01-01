import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

function withoutIds(html: string): string {
  return html.replace(/\s(?:name|id)="[^"]*"/g, "");
}

describe("Markdown To Html", () => {
  test("blockquote multiline with formatting", () => {
    const markdown = `> **Bold** line
> *Italic* line`;
    const result = markdownToHtml(markdown);
    expect(result).toContain("<figure");
    expect(result).toContain("<blockquote");
    expect(result).toContain("<strong>");
    expect(result).toContain("<em>");
    expect(result).toContain("<br>");
  });

  test("large document", () => {
    const markdown = Array.from({ length: 100 }, (_, i) => `# Heading ${i}\n\nParagraph ${i}`).join("\n\n");
    const result = markdownToHtml(markdown);
    expect(result).toContain("<h2 ");
    expect(result).toContain("Heading 99");
  });

  test("special characters", () => {
    const result = withoutIds(markdownToHtml("Special chars: < > & \" '"));
    expect(result).toBe("<p>Special chars: &lt; &gt; &amp; &quot; '</p>");
  });

  test("image caption with special characters", () => {
    const result = markdownToHtml('![Alt](https://example.com/img.png "図1: 構成図")');
    expect(result).toContain("<figcaption>図1: 構成図</figcaption>");
  });

  test("image caption empty string", () => {
    const result = markdownToHtml('![Alt](https://example.com/img.png "")');
    expect(result).toContain("<figcaption></figcaption>");
  });

  test("blockquote em dash not at start", () => {
    const result = markdownToHtml("> Text with — em-dash in middle");
    expect(result).toContain("<figcaption></figcaption>");
    expect(result).toContain("em-dash");
  });

  test("blockquote citation empty text", () => {
    const markdown = `> Quote
> — `;
    const result = markdownToHtml(markdown);
    expect(result).toContain("<figcaption></figcaption>");
  });

  test("strikethrough with bold", () => {
    const result = markdownToHtml("**~~bold and deleted~~**");
    expect(result).toContain("<strong>");
    expect(result).toContain("<s>");
  });

  test("math display basic", () => {
    const markdown = `$$
x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}
$$`;
    const result = withoutIds(markdownToHtml(markdown));
    expect(result).toBe("<p>$$<br>x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}<br>$$</p>");
  });

  test("math display multiline", () => {
    const markdown = `$$
\\begin{align}
a^2 + b^2 &= c^2 \\\\
e^{i\\pi} + 1 &= 0
\\end{align}
$$`;
    const result = markdownToHtml(markdown);
    expect(result).toContain("align");
    expect(result).toContain("a^2");
  });

  test("math in code block not affected", () => {
    const markdown = `\`\`\`python
# Math example
formula = "$\${y = x^2}$$"
print(formula)
\`\`\``;
    const result = markdownToHtml(markdown);
    expect(result).toContain("codeBlock");
    expect(result).toContain("$${y = x^2}$$");
  });

  test("math inline with bold", () => {
    const markdown = "**公式**: $${a + b = c}$$";
    const result = markdownToHtml(markdown);
    expect(result).toContain("<strong>");
    expect(result).toContain("$${a + b = c}$$");
  });

  test("math inline with italic", () => {
    const markdown = "*注*: $${x + 1}$$";
    const result = markdownToHtml(markdown);
    expect(result).toContain("<em>");
    expect(result).toContain("$${x + 1}$$");
  });

  test("math multiple inline", () => {
    const markdown = "$${a}$$ + $${b}$$ = $${c}$$";
    const result = markdownToHtml(markdown);
    expect(result).toContain("$${a}$$");
    expect(result).toContain("$${b}$$");
    expect(result).toContain("$${c}$$");
  });

  test("math subscript superscript", () => {
    const markdown = "$${x_1^2 + x_2^2}$$";
    const result = markdownToHtml(markdown);
    expect(result).toContain("x_1");
    expect(result).toContain("x_2");
    expect(result).toContain("^2");
  });

  test("text align center with bold", () => {
    const result = markdownToHtml("->**太字**テキスト<-");
    expect(result).toContain('style="text-align: center"');
    expect(result).toContain("<strong>");
    expect(result).toContain("太字");
  });

  test("text align right with italic", () => {
    const result = markdownToHtml("->*斜体*テキスト");
    expect(result).toContain('style="text-align: right"');
    expect(result).toContain("<em>");
    expect(result).toContain("斜体");
  });

  test("text align center multiline paragraph", () => {
    const markdown = `->中央寄せ<-

通常のテキスト`;
    const result = markdownToHtml(markdown);
    expect(result).toContain('style="text-align: center"');
    expect(result).toContain("中央寄せ");
    expect(result).toContain("通常のテキスト");
  });

  test("text align not in code block", () => {
    const markdown = `\`\`\`
->テキスト<-
\`\`\``;
    const result = markdownToHtml(markdown);
    expect(result).toContain("-&gt;テキスト&lt;-");
    expect(result).not.toContain('style="text-align');
  });

  test("text align center with link", () => {
    const result = markdownToHtml("->[リンク](https://example.com)<-");
    expect(result).toContain('style="text-align: center"');
    expect(result).toContain('href="https://example.com"');
    expect(result).toContain("リンク");
  });

  test("text align arrow in middle not processed", () => {
    const result = withoutIds(markdownToHtml("これは->矢印<-です"));
    expect(result).toBe("<p>これは-&gt;矢印&lt;-です</p>");
  });
});

describe("Embed Url Conversion", () => {
  test("embed url as link not converted", () => {
    const markdown = "[動画を見る](https://www.youtube.com/watch?v=dQw4w9WgXcQ)";
    const result = markdownToHtml(markdown);
    expect(result).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(result).not.toContain('embedded-service="youtube"');
  });
});

const YOUTUBE_URL = "https://www.youtube.com/watch?v=NMHcEDcympM";

const STOCK_PAGE_URL = "https://money.note.com/companies/7203";

describe("Embed Url In Blockquote", () => {
  test.each([
    ["only-line", `> ${YOUTUBE_URL}\n`, YOUTUBE_URL],
    ["stock-page-url", `> ${STOCK_PAGE_URL}\n`, STOCK_PAGE_URL],
    ["after-paragraph", `> 前の段落\n>\n> ${YOUTUBE_URL}\n`, YOUTUBE_URL],
    ["nested-blockquote", `> > ${YOUTUBE_URL}\n`, YOUTUBE_URL],
  ])("url line in blockquote stays text: %s", (_id, markdown, url) => {
    const result = markdownToHtml(markdown);
    expect(result).not.toContain("embedded-service");
    expect(result).not.toContain("data-src");
    expect(result).not.toContain("<a");
    expect(result.replace(/<p name="[^"]+" id="[^"]+">/g, "<p id>")).toContain(`<p id>${url}</p>`);
  });

  test("same url outside blockquote still becomes embed", () => {
    const result = markdownToHtml(`> ${YOUTUBE_URL}\n\n${YOUTUBE_URL}\n`);
    expect(result.split('embedded-service="youtube"').length - 1).toBe(1);
    const quoteEnd = result.indexOf("</blockquote>");
    expect(result.indexOf('embedded-service="youtube"')).toBeGreaterThan(quoteEnd);
  });

  test("round trip keeps url as quoted text", () => {
    const markdown = htmlToMarkdown(markdownToHtml(`> ${YOUTUBE_URL}\n`));
    expect(markdown).toBe(`> ${YOUTUBE_URL}`);
    expect(markdownToHtml(markdown)).not.toContain("embedded-service");
  });
});

describe("Stock Notation Conversion", () => {
  test("jp stock notation 5 digits", () => {
    const result = markdownToHtml("^12345");
    expect(result).toContain('embedded-service="oembed"');
    expect(result).toContain('data-src="https://money.note.com/companies/12345"');
  });

  test("jp stock notation inline code not converted", () => {
    const result = markdownToHtml("Use `^5243` for note stock");
    expect(result).not.toContain('embedded-service="oembed"');
    expect(result).toContain("^5243");
  });

  test("us stock notation inline code not converted", () => {
    const result = markdownToHtml("Use `$GOOG` for Google stock");
    expect(result).not.toContain('embedded-service="oembed"');
    expect(result).toContain("$GOOG");
  });

  test("jp stock in text not converted", () => {
    const result = markdownToHtml("Stock code is ^5243 for note");
    expect(result).not.toContain('embedded-service="oembed"');
  });

  test("us stock in text not converted", () => {
    const result = markdownToHtml("Google stock is $GOOG today");
    expect(result).not.toContain('embedded-service="oembed"');
  });

  test("jp stock notation invalid length not converted", () => {
    const result = markdownToHtml("^123");
    expect(result).not.toContain('embedded-service="oembed"');
  });

  test("us stock notation lowercase not converted", () => {
    const result = markdownToHtml("$goog");
    expect(result).not.toContain('embedded-service="oembed"');
  });
});

describe("Loose List Paragraphs", () => {
  test("loose list items have single paragraph", () => {
    const result = markdownToHtml("- a\n- b\n\n- c\n- d\n");
    const items = Array.from(result.matchAll(/<li[^>]*>(.*?)<\/li>/gs), ([, content = ""]) => content);
    expect(items).toHaveLength(4);
    for (const item of items) {
      expect(item.match(/<p[\s>]/g)).toHaveLength(1);
    }
  });

  test("tight list items still wrapped in paragraph", () => {
    const result = markdownToHtml("- a\n- b\n");
    const items = Array.from(result.matchAll(/<li[^>]*>(.*?)<\/li>/gs), ([, content = ""]) => content);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.match(/<p[\s>]/g)).toHaveLength(1);
    }
  });

  test("list item starting with code block is not wrapped", () => {
    const result = markdownToHtml("- ```\n  code\n  ```\n- b\n");
    const items = Array.from(result.matchAll(/<li[^>]*>(.*?)<\/li>/gs), ([, content = ""]) => content);
    expect(items).toHaveLength(2);
    expect(items[0]).toStartWith("<pre");
    expect(items[1]).toMatch(/<p[\s>]/);
  });
});

function stripIds(html: string): string {
  return html.replace(/\s(?:name|id)="[0-9a-f-]{36}"/g, "");
}

describe("Note Compatible Html", () => {
  test("nested list wraps each item text before the nested list", () => {
    const html = stripIds(markdownToHtml("- みかん\n  - 温州みかん\n  - 伊予柑\n- ぶどう\n"));
    expect(html).toBe(
      "<ul><li><p>みかん</p><ul><li><p>温州みかん</p></li><li><p>伊予柑</p></li></ul></li><li><p>ぶどう</p></li></ul>",
    );
  });

  test("nested ordered list", () => {
    const html = stripIds(markdownToHtml("1. 親\n   1. 子\n"));
    expect(html).toBe("<ol><li><p>親</p><ol><li><p>子</p></li></ol></li></ol>");
  });

  test("list item starting with code block is not wrapped in paragraph", () => {
    const html = stripIds(markdownToHtml("- 前\n- ```\n  code first\n  ```\n- 後\n"));
    expect(html).toContain('<li><pre class="codeBlock"><code>code first\n</code></pre></li>');
    expect(html).not.toContain("<p><pre");
  });

  test.each([
    ["# 見出し", "h2"],
    ["## 見出し", "h2"],
    ["### 見出し", "h3"],
    ["#### 見出し", "h3"],
    ["##### 見出し", "h3"],
    ["###### 見出し", "h3"],
  ])("headings use only levels note keeps (%#)", (markdown, tag) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(`<${tag}>見出し</${tag}>`);
  });

  test("heading tags in code are not changed", () => {
    const html = markdownToHtml("```\n<h1>title</h1>\n```\n");
    expect(html).toContain("&lt;h1&gt;title&lt;/h1&gt;");
  });
});

const TOC = "<table-of-contents></table-of-contents>";

function aligned(alignment: string, text: string): string {
  return `<p style="text-align: ${alignment}">${text}</p>`;
}

function quoted(paragraph: string): string {
  return `<figure><blockquote><p>${paragraph}</p></blockquote><figcaption></figcaption></figure>`;
}

describe("Block Notation Without Blank Line", () => {
  test.each([
    ["- 項目 1\n- 項目 2\n[TOC]\n", `<ul><li><p>項目 1</p></li><li><p>項目 2</p></li></ul>${TOC}`],
    ["1. 項目\n[TOC]\n", `<ol><li><p>項目</p></li></ol>${TOC}`],
    ["段落\n[TOC]\n", `<p>段落</p>${TOC}`],
    ["[TOC]\n続き\n", `${TOC}<p>続き</p>`],
    ["前\n[TOC]\n後\n", `<p>前</p>${TOC}<p>後</p>`],
    ["[TOC]\n===\n", `${TOC}<p>===</p>`],
    ["> 引用\n[TOC]\n", `${quoted("引用")}${TOC}`],
    ["- a\n[TOC]\n\n[TOC]\n", `<ul><li><p>a</p></li></ul>${TOC}`],
  ])("toc line ends the block before it (%#)", (markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });

  test.each([
    [
      "- 項目 1\n- 項目 2\n->中央<-\n",
      `<ul><li><p>項目 1</p></li><li><p>項目 2</p></li></ul>${aligned("center", "中央")}`,
    ],
    ["- 項目 1\n->右\n", `<ul><li><p>項目 1</p></li></ul>${aligned("right", "右")}`],
    ["- 項目 1\n<-左\n", `<ul><li><p>項目 1</p></li></ul>${aligned("left", "左")}`],
    ["段落\n->中央<-\n", `<p>段落</p>${aligned("center", "中央")}`],
    ["->中央<-\n続き\n", `${aligned("center", "中央")}<p>続き</p>`],
    ["->a<-\n->b<-\n", `${aligned("center", "a")}${aligned("center", "b")}`],
    ["->a<-\n===\n", `${aligned("center", "a")}<p>===</p>`],
    ["> 引用\n->中央<-\n", `${quoted("引用")}${aligned("center", "中央")}`],
  ])("alignment line is a paragraph of its own (%#)", (markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });

  test.each([
    ["~~~\n[TOC]\n->中央<-\n~~~\n", '<pre class="codeBlock"><code>[TOC]\n-&gt;中央&lt;-\n</code></pre>'],
    ["<div>\n[TOC]\n->中央<-\n</div>\n", "<div>[TOC] ->中央<-</div>"],
    ["<!--\n[TOC]\n-->\n", "<!-- [TOC] -->"],
  ])("notation in code and html blocks is kept as text (%#)", (markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });

  test.each(["§§TOC§§", "§§ALIGN_CENTER§§中央§§/ALIGN§§"])(
    "text that looks like an internal marker is kept as text (%#)",
    (text) => {
      expect(stripIds(markdownToHtml(`${text}\n`))).toBe(`<p>${text}</p>`);
    },
  );

  test.each([
    ["- 項目\n\n  [TOC]\n", "<ul><li><p>項目</p><p>[TOC]</p></li></ul>"],
    ["- 項目\n  [TOC]\n", "<ul><li><p>項目<br>[TOC]</p></li></ul>"],
    ["- ->中央<-\n", "<ul><li><p>-&gt;中央&lt;-</p></li></ul>"],
    ["> ->中央<-\n", quoted("-&gt;中央&lt;-")],
    ["> [TOC]\n", quoted("[TOC]")],
    ["[TOC] \n", "<p>[TOC]</p>"],
    [" [TOC]\n", "<p>[TOC]</p>"],
    ["    [TOC]\n", '<pre class="codeBlock"><code>[TOC]\n</code></pre>'],
  ])("notation not at the start of a line is not converted (%#)", (markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });
});

const YOUTUBE = "https://www.youtube.com/watch?v=NMHcEDcympM";

const X = "https://x.com/patraqushe/status/1326880858007990275";

const NOTE = "https://note.com/drillan/n/n7379c02632c9";

const GIST = "https://gist.github.com/drillan/71aab0a37b413be66bedf6c011d7cd37";

const JP_STOCK_URL = "https://money.note.com/companies/7203";

const US_STOCK_URL = "https://money.note.com/us-companies/AAPL";

function stripIdsAndKeys(html: string): string {
  return stripIds(html).replace(/\sembedded-content-key="[^"]+"/g, "");
}

function embedded(url: string, service: string): string {
  return `<figure data-src="${url}" embedded-service="${service}" contenteditable="false"></figure>`;
}

describe("Embed Line Without Blank Line", () => {
  describe.each([
    ["^7203", embedded(JP_STOCK_URL, "oembed")],
    ["$AAPL", embedded(US_STOCK_URL, "oembed")],
    [YOUTUBE, embedded(YOUTUBE, "youtube")],
    [X, embedded(X, "twitter")],
    [NOTE, embedded(NOTE, "note")],
    [GIST, embedded(GIST, "gist")],
  ])("case (%#)", (line, embed) => {
    test.each([
      ["- 項目", "<ul><li><p>項目</p></li></ul>"],
      ["1. 項目", "<ol><li><p>項目</p></li></ol>"],
      ["段落", "<p>段落</p>"],
      ["> 引用", quoted("引用")],
      ["| a | b |\n|---|---|\n| 1 | 2 |", "<p>| a | b |<br>|---|---|<br>| 1 | 2 |</p>"],
    ])("line ends the block before it (%#)", (before, beforeHtml) => {
      expect(stripIdsAndKeys(markdownToHtml(`${before}\n${line}\n`))).toBe(`${beforeHtml}${embed}`);
    });
  });

  describe.each([
    ["^7203", embedded(JP_STOCK_URL, "oembed")],
    [YOUTUBE, embedded(YOUTUBE, "youtube")],
  ])("case (%#)", (line, embed) => {
    test.each([
      ["段落", "<p>段落</p>"],
      ["===", "<p>===</p>"],
      ["---", "<hr />"],
    ])("line is not continued by the next line (%#)", (after, afterHtml) => {
      expect(stripIdsAndKeys(markdownToHtml(`${line}\n${after}\n`))).toBe(`${embed}${afterHtml}`);
    });
  });

  test("line between paragraph lines", () => {
    const html = stripIdsAndKeys(markdownToHtml(`前\n${YOUTUBE}\n後\n`));
    expect(html).toBe(`<p>前</p>${embedded(YOUTUBE, "youtube")}<p>後</p>`);
  });

  test.each([
    ["~~~\n^7203\n$AAPL\n~~~\n", '<pre class="codeBlock"><code>^7203\n$AAPL\n</code></pre>'],
    ["```\n^7203\n$AAPL\n```\n", '<pre class="codeBlock"><code>^7203\n$AAPL\n</code></pre>'],
    ["    ^7203\n", '<pre class="codeBlock"><code>^7203\n</code></pre>'],
    ["<div>\n^7203\n$AAPL\n</div>\n", "<div>^7203 $AAPL</div>"],
    ["<!--\n^7203\n-->\n", "<!-- ^7203 -->"],
    [`~~~\n${YOUTUBE}\n~~~\n`, `<pre class="codeBlock"><code>${YOUTUBE}\n</code></pre>`],
  ])("line in code and html blocks is kept as text (%#)", (markdown, expected) => {
    expect(stripIdsAndKeys(markdownToHtml(markdown))).toBe(expected);
  });

  test.each([
    [`見て ${YOUTUBE} です\n`, `<p>見て ${YOUTUBE} です</p>`],
    ["段落\n<https://example.com/>\n", '<p>段落<br><a href="https://example.com/">https://example.com/</a></p>'],
    [`段落\n  ${YOUTUBE}\n`, `<p>段落<br>${YOUTUBE}</p>`],
    ["- 項目\n  ^7203\n", "<ul><li><p>項目<br>^7203</p></li></ul>"],
    [`- ${YOUTUBE}\n`, `<ul><li><p>${YOUTUBE}</p></li></ul>`],
    ["> ^7203\n", quoted("^7203")],
    [`段落\n${YOUTUBE}  \n`, `<p>段落<br>${YOUTUBE}</p>`],
    ["^7203 \n", "<p>^7203</p>"],
    ["段落\n^123\n", "<p>段落<br>^123</p>"],
    ["段落\n$aapl\n", "<p>段落<br>$aapl</p>"],
  ])("line out of scope is not converted (%#)", (markdown, expected) => {
    expect(stripIdsAndKeys(markdownToHtml(markdown))).toBe(expected);
  });
});

describe("Line Break", () => {
  test.each([
    ["段落\n次の行\n", "<p>段落<br>次の行</p>"],
    ["first line\nsecond line\n", "<p>first line<br>second line</p>"],
    ["a \nb\n", "<p>a<br>b</p>"],
    ["- a\n  b\n- c\n", "<ul><li><p>a<br>b</p></li><li><p>c</p></li></ul>"],
    ["- a\nb\n", "<ul><li><p>a<br>b</p></li></ul>"],
    ["- a\n  b\n\n- c\n", "<ul><li><p>a<br>b</p></li><li><p>c</p></li></ul>"],
    ["1. a\n   b\n", "<ol><li><p>a<br>b</p></li></ol>"],
    ["- a\n  - b\n    c\n", "<ul><li><p>a</p><ul><li><p>b<br>c</p></li></ul></li></ul>"],
    ["*a\nb*\n", "<p><em>a<br>b</em></p>"],
    ["a\nb\n===\n", "<h2>a<br>b</h2>"],
  ])("soft break is br (%#)", (markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });

  test.each(["a  \nb\n", "a\\\nb\n"])("hard break is br without slash (%#)", (markdown) => {
    expect(stripIds(markdownToHtml(markdown))).toBe("<p>a<br>b</p>");
  });

  test("every paragraph of a blockquote gets br", () => {
    const result = markdownToHtml("> a\n> b\n>\n> c\n> d\n");
    expect(stripIds(result)).toBe(quoted("a<br>b</p><p>c<br>d"));
  });

  test("citation after line break is still extracted", () => {
    const result = markdownToHtml("> a\n> b\n> — Src\n");
    expect(stripIds(result)).toBe(
      "<figure><blockquote><p>a<br>b</p></blockquote><figcaption>Src</figcaption></figure>",
    );
  });

  test("newlines in code block are kept", () => {
    const result = markdownToHtml("```\na\nb\n```\n");
    expect(stripIds(result)).toContain("<code>a\nb\n</code>");
    expect(result).not.toContain("<br>");
  });
});

describe("Nested Blockquote", () => {
  test.each([
    [
      "two-levels",
      "> > nested\n",
      "<figure><blockquote><blockquote><p>nested</p></blockquote></blockquote><figcaption></figcaption></figure>",
    ],
    [
      "three-levels",
      "> > > deep\n",
      "<figure><blockquote><blockquote><blockquote><p>deep</p></blockquote></blockquote></blockquote><figcaption></figcaption></figure>",
    ],
    [
      "between-paragraphs",
      "> a\n>\n> > b\n>\n> c\n",
      "<figure><blockquote><p>a</p><blockquote><p>b</p></blockquote><p>c</p></blockquote><figcaption></figcaption></figure>",
    ],
    [
      "citation",
      "> a\n> > b\n> — c\n",
      "<figure><blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote><figcaption>c</figcaption></figure>",
    ],
    [
      "next-quote",
      "> > a\n\n> b\n",
      "<figure><blockquote><blockquote><p>a</p></blockquote></blockquote><figcaption></figcaption></figure><figure><blockquote><p>b</p></blockquote><figcaption></figcaption></figure>",
    ],
  ])("only outermost quote is wrapped: %s", (_id, markdown, expected) => {
    expect(stripIds(markdownToHtml(markdown))).toBe(expected);
  });
});

describe("Aligned Url", () => {
  describe.each(["https://example.com/a", "https://www.youtube.com/watch?v=NMHcEDcympM"])("case (%#)", (url) => {
    test.each([
      ["->{}<-", "center"],
      ["->{}", "right"],
      ["<-{}", "left"],
    ])("alignment is kept (%#)", (notation, alignment) => {
      const html = markdownToHtml(notation.replaceAll("{}", () => url)).replace(/\s(?:name|id)="[^"]*"/g, "");
      expect(html).toBe(`<p style="text-align: ${alignment}">${url}</p>`);
      expect(htmlToMarkdown(html)).toBe(notation.replaceAll("{}", () => url));
    });
  });
});

describe("Newline In Tag", () => {
  test.each([
    ['a <span\nclass="x">b</span>', '<p>a <span class="x">b</span></p>'],
    ['<div\nclass="x"\n>\nb\n</div>', '<div class="x" >b</div>'],
    ['<div title="a > b\nc">d</div>', '<div title="a > b c">d</div>'],
    ["<div title='a > b\nc'>d</div>", "<div title='a > b c'>d</div>"],
  ])("becomes a space (%#)", (markdown, expected) => {
    expect(markdownToHtml(markdown).replace(/\s(?:name|id)="[^"]*"/g, "")).toBe(expected);
  });
});

describe("Newline In Html Block", () => {
  test.each([
    ["<div>a\nb\nc</div>", "<div>a b c</div>"],
    ["<div>\na\n</div>\n<div>b</div>", "<div>a</div><div>b</div>"],
    ["<div>a\n<p>b</p>\nc</div>", "<div>a<p>b</p>c</div>"],
  ])("between text becomes a space (%#)", (markdown, expected) => {
    expect(markdownToHtml(markdown).replace(/\s(?:name|id)="[^"]*"/g, "")).toBe(expected);
  });

  test("code blocks stay next to each other", () => {
    const html = markdownToHtml("```\na\nb\n```\n\n```\nc\n```").replace(/\s(?:name|id)="[^"]*"/g, "");
    expect(html).toBe('<pre class="codeBlock"><code>a\nb\n</code></pre><pre class="codeBlock"><code>c\n</code></pre>');
  });

  test("text like a placeholder is text", () => {
    const html = markdownToHtml("__PRE_BLOCK_0__ \\_\\_PRE_BLOCK_0\\_\\_\n\n```\na\n```");
    expect(html.split("<pre").length - 1).toBe(1);
    expect(html).toContain("__PRE_BLOCK_0__");
  });
});
