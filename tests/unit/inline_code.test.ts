import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const LINK = "https://www.python.org/";

const VIDEO = "https://www.youtube.com/watch?v=NMHcEDcympM";

const IMAGE = "https://assets.st-note.com/img/1700000000000-abcdefghij.png";

const MARK = String.fromCodePoint(64976);

function convert(markdown: string): string {
  return withoutIdsAndKeys(markdownToHtml(markdown));
}

describe("Inline Code Is Text", () => {
  test.each([
    ["in-text", "文中の `code` です", "文中の `code` です"],
    ["alone", "`code`", "`code`"],
    ["html-symbols", '`<b> & &lt; "q"`', "`&lt;b&gt; &amp; &amp;lt; &quot;q&quot;`"],
    ["formatting", "`*a* **b** _c_ ~~d~~`", "`*a* **b** _c_ ~~d~~`"],
    ["link", `\`[a](${LINK})\``, `\`[a](${LINK})\``],
    ["backslash", "`a\\*b\\`", "`a\\*b\\`"],
    ["two-backticks", "``a`b``", "``a`b``"],
    ["padding", "`` `a` ``", "`` `a` ``"],
    ["three-backticks", "``` a``b ```", "``` a``b ```"],
    ["longer-run-inside", "`a``b`", "`a``b`"],
    ["line-break", "`a\nb`", "`a b`"],
    ["math-and-ruby", "`$${x}$$` `｜漢字《かんじ》`", "`$${x}$$` `｜漢字《かんじ》`"],
  ])("paragraph: %s", (_id, markdown, expected) => {
    expect(convert(markdown)).toBe(`<p>${expected}</p>`);
  });

  test.each([
    ["bold", "**`a*b`**", "<p><strong>`a*b`</strong></p>"],
    ["bold-between-cjk", "日本語**`a`**です", "<p>日本語<strong>`a`</strong>です</p>"],
    ["bold-cjk-punctuation", "**「`a`」**い", "<p><strong>「`a`」</strong>い</p>"],
    ["italic", "*`a`*", "<p><em>`a`</em></p>"],
    ["strikethrough", "~~`a`~~", "<p><s>`a`</s></p>"],
    ["link", `[\`a]b\`](${LINK})`, `<p><a href="${LINK}">\`a]b\`</a></p>`],
    ["heading", "## `a`", "<h2>`a`</h2>"],
    ["bullet", "- `a`", "<ul><li><p>`a`</p></li></ul>"],
    ["ordered", "1. `a`", "<ol><li><p>`a`</p></li></ol>"],
    [
      "quote-and-citation",
      "> `a`\n> — `b`",
      "<figure><blockquote><p>`a`</p></blockquote><figcaption>`b`</figcaption></figure>",
    ],
    ["aligned", "->`a`<-", '<p style="text-align: center">`a`</p>'],
  ])("inside other elements: %s", (_id, markdown, expected) => {
    expect(convert(markdown)).toBe(expected);
  });

  describe.each([
    `![a](${IMAGE})`,
    `![a](${IMAGE} )`,
    VIDEO,
    LINK,
    "[TOC]",
    "^7203",
    "$GOOG",
    "->a<-",
    "- a",
    "# a",
    "> a",
  ])("case (%#)", (code) => {
    test.each(["`{}`", "前\n`{}`", "- `{}`", "> `{}`"])("notation in code is not converted (%#)", (template) => {
      const html = convert(template.replaceAll("{}", () => code));
      expect(html).toContain(`\`${code.replaceAll(">", "&gt;").replaceAll("<", "&lt;")}\``);
      expect(html).not.toMatch(/<(?:img|h\d|table-of-contents|a)\b|embedded-service|text-align/);
    });
  });

  test("image alt", () => {
    expect(convert(`![a \`b\`](${IMAGE})`)).toContain('alt="a `b`"');
  });

  test("citation dash in code is no citation", () => {
    const html = convert("> `a\n> — b`");
    expect(html).toBe("<figure><blockquote><p>`a — b`</p></blockquote><figcaption></figcaption></figure>");
  });

  test("code written as html is unchanged", () => {
    expect(convert("a <code>b</code> c")).toBe("<p>a <code>b</code> c</p>");
  });

  test("code block is unchanged", () => {
    expect(convert("```\na `b`\n```")).toBe('<pre class="codeBlock"><code>a `b`\n</code></pre>');
  });
});

const BLOCKS = [
  ["paragraph", "{}"],
  ["in-text", "前 {} 後"],
  ["bold", "**{}**"],
  ["heading", "## {}"],
  ["bullet", "- {}"],
  ["quote", "> {}"],
  ["citation", "> q\n> — {}"],
  ["aligned", "->{}<-"],
];

describe("Round Trip", () => {
  describe.each(BLOCKS)("%s", (_id, block) => {
    test.each(["`code`", "`*a* _b_ [c](d)`", "`<b> &lt;`", "`a\\*b`", "`a` と `b`", "`^7203`", "`$${a_b*c*}$$`"])(
      "code comes back without backslashes (%#)",
      (code) => {
        const markdown = block.replaceAll("{}", () => code);
        const result = htmlToMarkdown(convert(markdown));
        expect(result).toBe(markdown);
        expect(convert(result)).toBe(convert(markdown));
      },
    );
  });

  describe.each([
    "a ` b",
    "`a *b*",
    "`<strong>a</strong>`",
    "`a` *b* `",
    "`a<br>b`",
    "``a`",
    "`a\\`",
    "```",
    "```a```",
    "`&amp;lt;`",
  ])("case (%#)", (text) => {
    test.each(["<p>{}</p>", "<ul><li><p>{}</p></li></ul>", "<h2>{}</h2>"])(
      "html with backticks comes back (%#)",
      (template) => {
        const html = template.replaceAll("{}", () => text);
        expect(convert(htmlToMarkdown(html))).toBe(html);
      },
    );
  });
});

describe("Code Element Saved Before", () => {
  describe.each(BLOCKS)("%s", (_id, block) => {
    test.each([
      ["x", "`x`"],
      ["a*b* &amp;lt; &lt;b&gt; \\", "`a*b* &lt; <b> \\`"],
      ["a`b", "``a`b``"],
      ["`a`", "`` `a` ``"],
      [`__BLOCK_0__${MARK}0${MARK}`, `\`__BLOCK_0__${MARK}0${MARK}\``],
    ])("markdown (%#)", (code, markdown) => {
      const html = convert(block.replaceAll("{}", "CODE")).replaceAll("CODE", () => `<code>${code}</code>`);
      const result = htmlToMarkdown(html);
      expect(result).toBe(block.replaceAll("{}", () => markdown));
      expect(convert(result)).not.toContain("<code>");
      expect(htmlToMarkdown(convert(result))).toBe(result);
    });
  });
});
