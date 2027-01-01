import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const LINK = "https://www.python.org/";

function convert(markdown: string): string {
  return withoutIdsAndKeys(markdownToHtml(markdown));
}

const FORMULAS = [
  ["row-separator", "$${\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}}$$"],
  ["braces", "$${\\{x \\mid x > 0\\}}$$"],
  ["spaces-and-norm", "$${\\int f(x)\\,dx\\;\\|v\\|\\!}$$"],
  ["escaped-symbols", "$${50\\% \\& \\$5 \\# \\_}$$"],
  ["asterisks", "$${a*b*c}$$"],
  ["underscores", "$${{}_aC_{b}}$$"],
  ["markdown-notations", "$${[a](b) ![c](d) <e> <b>f</b> ~~g~~ `h`}$$"],
  ["row-separator-and-asterisk", "$${a \\\\* b}$$"],
  ["character-references", "$${a&lt;b &amp; c}$$"],
  ["fraction", "$${x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}}$$"],
  ["empty", "$${}$$"],
];

const TEMPLATES = [
  ["paragraph", "{}", "<p>{}</p>"],
  ["two-in-text", "**前** {} と {} 後", "<p><strong>前</strong> {} と {} 後</p>"],
  ["bold", "**{}**", "<p><strong>{}</strong></p>"],
  ["link-text", `[{}](${LINK})`, `<p><a href="${LINK}">{}</a></p>`],
  ["heading", "## {}", "<h2>{}</h2>"],
  ["bullet", "- {}", "<ul><li><p>{}</p></li></ul>"],
  ["quote", "> {}", "<figure><blockquote><p>{}</p></blockquote><figcaption></figcaption></figure>"],
  ["citation", "> q\n> — {}", "<figure><blockquote><p>q</p></blockquote><figcaption>{}</figcaption></figure>"],
  ["aligned", "->{}<-", '<p style="text-align: center">{}</p>'],
];

function asHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

describe("Formula Is Text", () => {
  describe.each(FORMULAS)("%s", (_id, formula) => {
    test.each(TEMPLATES)("is unchanged in both directions: %s", (_block, markdownTemplate, htmlTemplate) => {
      const markdown = markdownTemplate.replaceAll("{}", () => formula);
      const html = htmlTemplate.replaceAll("{}", () => asHtml(formula));
      expect(convert(markdown)).toBe(html);
      expect(htmlToMarkdown(html)).toBe(markdown);
    });
  });

  test.each([
    ["$${a_b\\*c*}$$", "<p>$${a_b*c*}$$</p>"],
    ["$${a \\\\\\* b}$$", "<p>$${a \\\\* b}$$</p>"],
    ["$${a =\n  b}$$", "<p>$${a = b}$$</p>"],
    ["$${\\begin{aligned}\na \\\\\nb\n\\end{aligned}}$$", "<p>$${\\begin{aligned} a \\\\ b \\end{aligned}}$$</p>"],
    ["$${a*b*c", "<p>$${a<em>b</em>c</p>"],
    ["$${a*b*\n\nc}$$", "<p>$${a<em>b</em></p><p>c}$$</p>"],
    ["$$a*b*c \\{$$", "<p>$$a<em>b</em>c {$$</p>"],
    ["\\$${a*b*c}$$", "<p>$${a<em>b</em>c}$$</p>"],
    ["`$${a\\*b}$$`", "<p>`$${a\\*b}$$`</p>"],
    ["`$${` と `}$$` で *囲む*", "<p>`$${` と `}$$` で <em>囲む</em></p>"],
    ["```\n$${a\\*b}$$\n```", '<pre class="codeBlock"><code>$${a\\*b}$$\n</code></pre>'],
    ["$${x}$$ ｜漢字《かんじ》 *a*", "<p>$${x}$$ ｜漢字《かんじ》 <em>a</em></p>"],
  ])("markdown to html (%#)", (markdown, expected) => {
    expect(convert(markdown)).toBe(expected);
  });
});

describe("Stored Formula", () => {
  test.each([
    ["<p>$${a\\*b}$$</p>", "\\$${a\\\\*b}$$"],
    ["<p>$${a<br>b}$$</p>", "\\$${a\nb}$$"],
    ["<p>$${a<strong>b</strong>c}$$</p>", "\\$${a**b**c}$$"],
    ["<p>a*b* $${c*d*}$$</p>", "a\\*b* $${c*d*}$$"],
  ])("html comes back (%#)", (html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
    expect(convert(markdown)).toBe(html);
  });

  test("formulas in a long paragraph stay readable", () => {
    const formula = "$${\\left\\{ \\frac{a_{1}}{b_{1}} \\right\\} \\\\ \\{c*d*\\}}$$";
    const html = `<p>x*y* ${formula} ${"z*w* ".repeat(20)}${formula}</p>`;
    const result = htmlToMarkdown(html);
    expect(result.split(formula).length - 1).toBe(2);
    expect(convert(result)).toBe(html);
  });
});
