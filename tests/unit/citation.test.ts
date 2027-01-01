import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

function convert(markdown: string): string {
  return markdownToHtml(markdown).replace(/\s(?:name|id)="[^"]*"/g, "");
}

function quote(content: string, citation = ""): string {
  return `<figure><blockquote>${content}</blockquote><figcaption>${citation}</figcaption></figure>`;
}

describe("Last Line", () => {
  test.each([
    ["> a\n> — x", quote("<p>a</p>", "x")],
    ["> a\n> — x\n>\n> b\n> — x", quote("<p>a<br>— x</p><p>b</p>", "x")],
    ["> a\n> — x\n>\n> b", quote("<p>a<br>— x</p><p>b</p>")],
    ["> a\n> — x\n> b", quote("<p>a<br>— x<br>b</p>")],
    ["> a\n> — x\n> — y", quote("<p>a<br>— x</p>", "y")],
    ["> a  \n> — x", quote("<p>a</p>", "x")],
    ["> a\n>\n> > b\n> > — x", quote("<p>a</p><blockquote><p>b</p></blockquote>", "x")],
    ["> > b\n> > — x\n>\n> c", quote("<blockquote><p>b<br>— x</p></blockquote><p>c</p>")],
    ["> a<br>— x", quote("<p>a</p>", "x")],
    ["> a\n> — x<br>— y", quote("<p>a</p>", "x<br>— y")],
    ["> a<br />— x", quote("<p>a<br />— x</p>")],
    ["<blockquote><p>a<br>— x</p></blockquote>", quote("<p>a</p>", "x")],
    ["<blockquote><p>a<br>— x</p><p>b</p></blockquote>", quote("<p>a<br>— x</p><p>b</p>")],
  ])("html (%#)", (markdown, expected) => {
    expect(convert(markdown)).toBe(expected);
  });

  test.each([
    quote("<p>a<br />— x</p><p>b</p>", "x"),
    quote("<p>a<br />— x</p>", "y"),
    quote("<p>a</p>", "x<br>— y"),
    quote("<p>a</p>", "x<br>y"),
  ])("comes back (%#)", (html) => {
    expect(convert(htmlToMarkdown(html))).toBe(html);
  });

  test("code is unchanged", () => {
    expect(convert("> `<br source-line>`\n> b")).toContain("&lt;br source-line&gt;");
  });
});

describe("Url", () => {
  test.each([
    ["https://example.com/_a_", "https://example.com/_a_"],
    ["https://example.com/*a*b*", "https://example.com/*a*b*"],
    ["https://example.com/__init__.py", "https://example.com/__init__.py"],
    ["https://example.com/~~a~~", "https://example.com/~~a~~"],
    ["https://example.com/\\_a\\_", "https://example.com/_a_"],
    ["https://example.com/?a=1&b=2", "https://example.com/?a=1&amp;b=2"],
    ["https://example.com/?a=1&amp;b=2", "https://example.com/?a=1&amp;b=2"],
    ['https://example.com/"a', "https://example.com/&quot;a"],
  ])("symbols in the url are not formatting (%#)", (url, href) => {
    expect(convert(`> a\n> — s (${url})`)).toBe(quote("<p>a</p>", `<a href="${href}">s</a>`));
  });

  test("formatting of the text is kept", () => {
    const expected = quote("<p>a</p>", '<a href="https://example.com/_a_"><em>s</em></a>');
    expect(convert("> a\n> — *s* (https://example.com/_a_)")).toBe(expected);
  });

  describe.each(["javascript:alert(1)", "JavaScript:alert(1)", "vbscript:a", "data:text/html,a"])(
    "case (%#)",
    (url) => {
      test.each(["> a\n> — s ({})", "<blockquote><p>a<br>— s ({})</p></blockquote>"])(
        "a url no link may have stays text (%#)",
        (template) => {
          expect(convert(template.replaceAll("{}", () => url))).toBe(quote("<p>a</p>", `s (${url})`));
        },
      );
    },
  );

  test.each(["https://example.com/_a_", "https://example.com/a*b*?c=1&amp;copy=2"])("comes back (%#)", (url) => {
    const html = quote("<p>a *b</p>", `<a href="${url}">s</a>`);
    expect(convert(htmlToMarkdown(html))).toBe(html);
  });
});

describe("After A Block", () => {
  const code = '<pre class="codeBlock"><code>x\n</code></pre>';

  test.each([
    ["code", "> ```\n> x\n> ```\n> — b", quote(code, "b")],
    ["heading", "> ### x\n> — b", quote("<h3>x</h3>", "b")],
    ["rule", "> a\n>\n> ___\n> — b", quote("<p>a</p><hr />", "b")],
    ["paragraph-and-code", "> a\n>\n> ```\n> x\n> ```\n> — b<br>c", quote(`<p>a</p>${code}`, "b<br>c")],
    ["nested", "> > ```\n> > x\n> > ```\n> > — b", quote(`<blockquote>${code}</blockquote>`, "b")],
    ["link", "> ```\n> x\n> ```\n> — b (https://example.com/a)", quote(code, '<a href="https://example.com/a">b</a>')],
  ])("is the citation and comes back: %s", (_id, markdown, html) => {
    expect(convert(markdown)).toBe(html);
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  test.each([
    ["blank line", "> ```\n> x\n> ```\n>\n> — b", quote(`${code}<p>— b</p>`)],
    ["another line", "> ```\n> x\n> ```\n> — b\n> c", quote(`${code}<p>— b<br>c</p>`)],
    ["another block", "> ```\n> x\n> ```\n> — b\n>\n> c", quote(`${code}<p>— b</p><p>c</p>`)],
    ["text", "> ```\n> x\n> ```\n> —b", quote(`${code}<p>—b</p>`)],
    ["space only", "> ```\n> x\n> ```\n> — &#32;", quote(`${code}<p>—  </p>`)],
    ["no quote", "```\nx\n```\n— b", `${code}<p>— b</p>`],
    ["no block", "> — b", quote("<p>— b</p>")],
    [
      "quote in a figure",
      "<figure>\n\n> ### x\n> — b\n\n</figure>",
      "<figure><blockquote><h3>x</h3><p>— b</p></blockquote></figure>",
    ],
  ])("is text: %s", (_id, markdown, html) => {
    expect(convert(markdown)).toBe(html);
  });
});

describe("In A List Item", () => {
  const item = (content: string) => `<ul><li><p>a</p>${content}</li></ul>`;

  test.each([
    ["text", "- a\n\n  > b\n  > — c", quote("<p>b</p>", "c")],
    ["code", "- a\n\n  > ```\n  > x\n  > ```\n  > — c", quote('<pre class="codeBlock"><code>x\n</code></pre>', "c")],
    ["heading", "- a\n\n  > ### x\n  > — c", quote("<h3>x</h3>", "c")],
    ["rule", "- a\n\n  > b\n  >\n  > ___\n  > — c", quote("<p>b</p><hr />", "c")],
    ["nested", "- a\n\n  > > ### x\n  > > — c", quote("<blockquote><h3>x</h3></blockquote>", "c")],
    [
      "url",
      "- a\n\n  > b\n  > — s (https://example.com/_a_)",
      quote("<p>b</p>", '<a href="https://example.com/_a_">s</a>'),
    ],
  ])("is the citation and comes back: %s", (_id, markdown, html) => {
    expect(convert(markdown)).toBe(item(html));
    expect(convert(htmlToMarkdown(item(html)))).toBe(item(html));
  });

  test("a quote in the quote has no citation of its own", () => {
    expect(convert("- a\n\n  > > ### x\n  > > — c\n  >\n  > b")).toBe(
      item(quote("<blockquote><h3>x</h3><p>— c</p></blockquote><p>b</p>")),
    );
  });
});

describe("Without Text", () => {
  test.each(["&#32;", "&#9;", "<br>", " <br>\n<br> ", "<strong></strong>", "<p><br></p>", " "])(
    "is no citation (%j)",
    (citation) => {
      expect(htmlToMarkdown(quote("<p>a</p>", citation))).toBe("> a");
      expect(htmlToMarkdown(quote("", citation))).toBe("");
    },
  );
});
