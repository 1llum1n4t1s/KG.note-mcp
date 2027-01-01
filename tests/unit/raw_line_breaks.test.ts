import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds } from "../helpers/html.ts";

const IMAGE = "https://assets.st-note.com/img/1700000000000-abcdefghij.png";
const LINK = "https://www.python.org/";
const VIDEO = "https://www.youtube.com/watch?v=NMHcEDcympM";
const SIZE = 'width="620" height="457" contenteditable="false" draggable="false"';
/** The line breaks an HTML text can hold, none of which is a `<br>`. */
const RAW_BREAKS = [
  "\n",
  "\r\n",
  "\r",
  "\n\n",
  "\r\r",
  " \n\t\n  ",
  "\n\n        ",
  "&#10;",
  "&#13;&#10;&#10;",
  "&#xA;",
  "&#X00d;",
  "&NewLine;&Tab;",
  "&#32;\n&#9;",
];

function quote(content: string, citation: string): string {
  return `<figure><blockquote>${content}</blockquote><figcaption>${citation}</figcaption></figure>`;
}

function image(alt: string, caption: string): string {
  return `<figure><img src="${IMAGE}" alt="${alt}" ${SIZE}><figcaption>${caption}</figcaption></figure>`;
}

describe.each(RAW_BREAKS)("Space (%j)", (lineBreak) => {
  test.each([
    ["paragraph", "<p>a{}b</p>", "a b"],
    ["text-outside-paragraph", "a{}b<p>c{}d</p>", "a b\n\nc d"],
    ["div", "<div>a{}<strong>b</strong></div>", "a **b**"],
    ["symbols", "<p>a{}b*c* &lt;i&gt;</p>", "a b\\*c* \\<i>"],
    ["symbols-in-bold", "<p>a{}<strong>{}b*c* &lt;i&gt;</strong></p>", "a **b*c\\* \\<i>**"],
    ["bold", "<p><strong>a{}b</strong></p>", "**a b**"],
    ["link", `<p><a href="${LINK}">a{}b</a></p>`, `[a b](${LINK})`],
    ["code", "<p><code>a{}b</code></p>", "`a b`"],
    ["item", "<ul><li><p>a{}b</p></li><li>c{}d</li></ul>", "- a b\n- c d"],
    ["item-in-item", "<ul>{}<li>a{}b{}<ul>{}<li>c{}d</li></ul></li>{}</ul>", "- a b\n  - c d"],
    ["item-symbols", "<ul><li><p>a{}b*c*</p></li></ul>", "- a b\\*c*"],
    ["quote", quote("<p>a{}b*c*</p>", ""), "> a b\\*c*"],
    ["dash-in-quote", quote("<p>a{}— b</p>", ""), "> a — b"],
    ["dash-in-bold-in-quote", quote("<p><strong>a{}— b</strong>c</p>", ""), "> **a — b**c"],
    ["end-of-quote", quote("<p><span>a{}</span></p>", "b"), "> a\n> — b"],
    ["between-tags", "<p>a{}<span>{}<b>{}b</b>{}</span>{}c</p>", "a b c"],
    ["between-blocks", "{}<p>{}a{}</p>{}<p>{}</p>{}<h2>{}b{}</h2>{}", "a\n\n## b"],
    ["heading", "<h2>長い{}見出し</h2>", "## 長い 見出し"],
    ["heading-with-formatting", "<h3>長い{}<strong>見{}出</strong>し</h3>", "### 長い **見 出**し"],
    ["heading-with-link", `<h2><a href="${LINK}">長い{}見出し</a></h2>`, `## [長い 見出し](${LINK})`],
    ["heading-in-item", "<ul><li><h3>長い{}見出し</h3></li></ul>", "- ### 長い 見出し"],
    ["heading-in-quote", quote("<h3>長い{}見出し</h3><p>b</p>", ""), "> ### 長い 見出し\n>\n> b"],
    ["centered", '<p style="text-align: center">a{}b</p>', "->a b<-"],
    ["right", '<p style="text-align: right">a{}b</p>', "->a b"],
    ["left", '<p style="text-align: left">a{}b</p>', "<-a b"],
    ["image", image("a{}b", "c{}d"), `![a b](${IMAGE} "c d")`],
    ["citation", quote("<p>a</p>", "b{}c"), "> a\n> — b c"],
    ["citation-link", quote("<p>a</p>", `<a href="${LINK}">b{}c</a>`), `> a\n> — b c (${LINK})`],
    ["citation-with-link", quote("<p>a</p>", `<a href="${LINK}">b{}c</a>、d{}e`), `> a\n> — [b c](${LINK})、d e`],
    ["citation-after-code", quote("<pre><code>a</code></pre>", "b{}c"), "> ```\n> a\n> ```\n> — b c"],
    ["nested-citation", quote("<p>a</p><blockquote><p>b</p></blockquote>", "c{}d"), "> a\n>\n> > b\n> > — c d"],
  ])("raw line break is a space: %s", (_id, template, markdown) => {
    const html = template.replaceAll("{}", lineBreak);
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["paragraph", "<p>a{}b*c* &lt;i&gt;d</p>"],
    ["item", "<ul><li><p>a{}b*c* &lt;i&gt;d</p></li></ul>"],
    ["quote", quote("<p>a{}— b</p>", "c")],
    ["heading", "<h2>長い{}見出し</h2>"],
    ["centered", '<p style="text-align: center">a{}b</p>'],
    ["image", image("a{}b", "c{}d")],
    [
      "linked-image",
      `<figure><a href="${LINK}" target="_blank" rel="noopener"><img src="${IMAGE}" alt="a{}b" ${SIZE}></a><figcaption>c{}d</figcaption></figure>`,
    ],
    ["citation", quote("<p>a</p>", "b{}c")],
    ["citation-link", quote("<p>a</p>", `<a href="${LINK}">b{}c</a>`)],
  ])("saved again as with a space: %s", (_id, template) => {
    const markdown = htmlToMarkdown(template.replaceAll("{}", lineBreak));
    expect(withoutIds(markdownToHtml(markdown))).toBe(template.replaceAll("{}", " "));
  });

  test.each([
    ["paragraph", "<p>x {}</p>", "x {}"],
    ["item", "<ul><li><p>{}</p></li></ul>", "- {}"],
    ["heading", "<h2>{}</h2>", "## {}"],
  ])("alternative text and title of an image in a text: %s", (_id, template, markdown) => {
    const html = template.replace("{}", `<img src="${IMAGE}" alt="a${lineBreak}b" title="c${lineBreak}d">`);
    expect(htmlToMarkdown(html)).toBe(markdown.replace("{}", `![a b](${IMAGE} "c d")`));
  });

  test("small image is one line of html", () => {
    const html = `<figure><img src="${IMAGE}" alt="a" width="300"><figcaption>b${lineBreak}c</figcaption></figure>`;
    const markdown = htmlToMarkdown(html);
    expect(markdown).not.toMatch(/[\r\n]/);
    expect(withoutIds(markdownToHtml(markdown))).toBe(markdown);
  });
});

describe("Br Where Only Text Is Kept", () => {
  const breaks = [
    "<br>",
    "<br/>",
    "<br />",
    '<br class="x">',
    "<BR>",
    " <br> ",
    "\n<br>\n",
    "<br><br>",
    "<br>\n \n<br>",
  ];

  test.each(breaks)("is a space (%j)", (lineBreak) => {
    expect(htmlToMarkdown(image("a", `b${lineBreak}c`))).toBe(`![a](${IMAGE} "b c")`);
    expect(htmlToMarkdown(image("a", `<strong>b${lineBreak}c</strong>`))).toBe(`![a](${IMAGE} "**b c**")`);
    expect(htmlToMarkdown(image("a", `${lineBreak}b${lineBreak}`))).toBe(`![a](${IMAGE} "b")`);
    expect(htmlToMarkdown(image("a", lineBreak))).toBe(`![a](${IMAGE})`);
    const file = (name: string): string =>
      `<figure embedded-service="attachment" embedded-content-key="k"><a href="${LINK}">${name}</a></figure>`;
    expect(htmlToMarkdown(file(`<strong>a${lineBreak}b.pdf</strong>`))).toBe(file("a b.pdf"));
  });

  test("written as text is kept", () => {
    expect(htmlToMarkdown(image("a", "b&lt;br&gt;c"))).toBe(`![a](${IMAGE} "b<br>c")`);
  });
});

describe("Url", () => {
  test.each(["\n", "\r\n", "&#10;", "\n\n"])("line break is not part of it (%j)", (lineBreak) => {
    const [link, source, video] = [LINK, IMAGE, VIDEO].map((url) => `${url.slice(0, -2)}${lineBreak}${url.slice(-2)}`);
    expect(htmlToMarkdown(`<p><a href="${link}">a</a></p>`)).toBe(`[a](${LINK})`);
    expect(htmlToMarkdown(`<p><img src="${source}" alt="a"></p>`)).toBe(`![a](${IMAGE})`);
    expect(htmlToMarkdown(`<figure><img src="${source}" alt="a" ${SIZE}></figure>`)).toBe(`![a](${IMAGE})`);
    expect(htmlToMarkdown(quote("<p>a</p>", `<a href="${link}">b</a>`))).toBe(`> a\n> — b (${LINK})`);
    expect(htmlToMarkdown(`<figure data-src="${video}" embedded-service="youtube"></figure>`)).toBe(VIDEO);
    const small = (href: string, src: string): string =>
      `<figure><a href="${href}" target="_blank" rel="noopener"><img src="${src}" alt="a" width="300"></a><figcaption></figcaption></figure>`;
    expect(htmlToMarkdown(small(link ?? "", source ?? ""))).toBe(small(LINK, IMAGE));
    const file = (href: string): string =>
      `<figure embedded-service="attachment" embedded-content-key="k"><a href="${href}">b</a></figure>`;
    expect(htmlToMarkdown(file(link ?? ""))).toBe(file(LINK));
  });
});

describe("Kept", () => {
  test.each([
    ["br-in-heading", "<h2>a<br>\nb</h2>", "## a<br>b"],
    ["br-in-centered", '<p style="text-align: center">a<br>\nb</p>', "->a<br>b<-"],
    ["br-in-citation", quote("<p>a</p>", "b<br>c"), "> a\n> — b<br>c"],
    ["br-in-paragraph", "<p>a\n<br>\nb</p>", "a\nb"],
    ["comment-between-lines", "<p>a\n<!-- x -->\nb</p>", "a b"],
    ["spaces", "<p>a  b <b>  c</b></p>", "a  b   c"],
    ["other-spaces", "<p>　a　　b&nbsp;\u00a0c</p>", "　a　　b\u00a0\u00a0c"],
    ["reference-written-as-text", "<p>a&amp;#10;b &amp;NewLine; &newline;</p>", "a\\&#10;b \\&NewLine; &newline;"],
    ["greater-than-in-text", "<p>a >\nb</p>", "a > b"],
    ["code-block", "<pre><code>a\n\n\n b</code></pre>", "```\na\n\n\n b\n```"],
    ["full-width-space", "<h2>a\n　b</h2>", "## a 　b"],
  ])("%s", (_id, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test("tag of code in a figure kept as html", () => {
    const html = '<figure data-src="" embedded-service="x"><pre\nclass="y"><code>a\nb</code></pre></figure>';
    expect(htmlToMarkdown(html)).toBe(
      '<figure data-src="" embedded-service="x"><pre class="y"><code>a&#10;b</code></pre></figure>',
    );
  });

  test("code in a figure kept as html", () => {
    const html = `<figure data-src="" embedded-service="x"><pre><code>a\r\nb\n\nc</code></pre>d\r\re</figure>`;
    expect(htmlToMarkdown(html)).toBe(
      '<figure data-src="" embedded-service="x"><pre><code>a&#10;b&#10;&#10;c</code></pre>d e</figure>',
    );
  });
});

describe("Code In A One-Line Block", () => {
  const code = "```\nx\n\ny\n```";

  test.each([
    ["heading", "<h2>a{}- b</h2>", "## a\n\n{}\n\n## - b"],
    ["centered", '<p style="text-align: center">a{}b</p>', "->a<-\n\n{}\n\n->b<-"],
    ["right", '<p style="text-align: right">{}b</p>', "{}\n\n->b"],
    ["alone-in-heading", "<h2>{}</h2><p>b</p>", "{}\n\nb"],
    ["alone-in-centered", '<p style="text-align: center">{}</p><p>b</p>', "{}\n\nb"],
    ["after-br-in-heading", "<h2><br>{}</h2>", "{}"],
    ["after-empty-tag-in-heading", "<h2><strong></strong>{}<br></h2><p>b</p>", "{}\n\nb"],
    ["after-br-in-heading-in-item", "<ul><li><h3><br>{}</h3></li></ul>", "- {}"],
  ])("stands between two blocks: %s", (_id, template, markdown) => {
    const html = template.replace("{}", "<pre><code>x\n\ny</code></pre>");
    const indented = markdown.startsWith("- ") ? code.replaceAll("\n", "\n  ") : code;
    expect(htmlToMarkdown(html)).toBe(markdown.replace("{}", indented));
  });

  test("rule in a heading makes no empty heading", () => {
    expect(htmlToMarkdown("<h2><hr>a</h2>")).toBe("## a");
    expect(htmlToMarkdown("<h2><br></h2>")).toBe("##");
  });
});

describe("Line Break Before The First Text", () => {
  test.each([
    ["formatting", "<p><em>{}— d*b*</em></p>", "<p><em>— d*b*</em></p>"],
    ["nested-formatting", "<p><em><strong>{}a_b_</strong></em>c</p>", "<p><em><strong>a_b_</strong></em>c</p>"],
    ["item", "<ul><li><p><s>{}a*b*</s></p></li></ul>", "<ul><li><p><s>a*b*</s></p></li></ul>"],
    ["quote", quote("<p><s>{}a*b*</s></p>", ""), quote("<p><s>a*b*</s></p>", "")],
    ["item-text", "<ul><li><p>&#10;{}a</p></li></ul>", "<ul><li><p>a</p></li></ul>"],
    ["heading", "<h2><strong>{}a</strong></h2>", "<h2><strong>a</strong></h2>"],
  ])("is dropped: %s", (_id, template, saved) => {
    for (const lineBreak of ["\n", "\n\n", "&#10;"]) {
      const markdown = htmlToMarkdown(template.replace("{}", lineBreak));
      expect(withoutIds(markdownToHtml(markdown))).toBe(saved);
    }
  });

  test.each([
    ["after-br", "<p><br><span>{}- a &lt;i&gt;b</span></p>", "<p><br>- a &lt;i&gt;b</p>"],
    ["right-after-br", "<p><br>{}- a &lt;i&gt;b</p>", "<p><br>- a &lt;i&gt;b</p>"],
    ["in-many-tags", "<p><u>{}<b>{}<i>{}<span>{}a*b*</span></i></b></u></p>", "<p>a*b*</p>"],
  ])("loses no text when saved again: %s", (_id, template, saved) => {
    for (const lineBreak of RAW_BREAKS) {
      const html = markdownToHtml(htmlToMarkdown(template.replaceAll("{}", lineBreak)));
      expect(withoutIds(html)).toBe(saved);
      expect(withoutIds(markdownToHtml(htmlToMarkdown(html)))).toBe(saved);
    }
  });
});
