import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { ErrorCode } from "../../src/errors.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds, withoutIdsAndKeys } from "../helpers/html.ts";
import { noteApiError } from "../helpers/rejection.ts";

const IMAGE = "https://assets.st-note.com/img/1700000000000-abcdefghij.png";

const LINK = "https://www.python.org/";

const VIDEO = "https://www.youtube.com/watch?v=NMHcEDcympM";

const SIZE = 'width="620" height="457"';

const IMG = `<img src="${IMAGE}" alt="a" ${SIZE}>`;

function between(figure: string): string {
  return `<p>b</p>${figure}<p>c</p>`;
}

describe("Forms", () => {
  test.each([
    [`<figure><img src="${IMAGE}" ${SIZE}><figcaption>d</figcaption></figure>`, `![](${IMAGE} "d")`],
    [`<figure>${IMG}</figure>`, `![a](${IMAGE})`],
    [`<figure>${IMG}<figcaption class="e">d</figcaption></figure>`, `![a](${IMAGE} "d")`],
    [`<figure><a href="${LINK}">${IMG}</a></figure>`, `[![a](${IMAGE})](${LINK})`],
    [
      `<figure><a href="${LINK}">${IMG}</a><figcaption class="e">d</figcaption></figure>`,
      `[![a](${IMAGE} "d")](${LINK})`,
    ],
    [`<figure><img ${SIZE} alt="a > d" src="${IMAGE}"></figure>`, `![a > d](${IMAGE})`],
    [`<figure data-src="${VIDEO}" embedded-service="youtube"><iframe src="x"></iframe></figure>`, VIDEO],
    ["<figure><blockquote><p>d</p></blockquote></figure>", "> d"],
    ['<figure><blockquote><p>d</p></blockquote><figcaption class="e">f</figcaption></figure>', "> d\n> — f"],
    [`<figure><blockquote><figure>${IMG}</figure></blockquote></figure>`, `> ![a](${IMAGE})`],
  ])("markdown (%#)", (figure, expected) => {
    expect(htmlToMarkdown(between(figure))).toBe(`b\n\n${expected}\n\nc`);
  });

  test("figures side by side stay apart", () => {
    const html =
      "<figure><blockquote><p>a</p></blockquote></figure>" +
      "<figure><blockquote><p>b</p></blockquote><figcaption>x</figcaption></figure>" +
      `<figure>${IMG}</figure>`;
    expect(htmlToMarkdown(html)).toBe(`> a\n\n> b\n> — x\n\n![a](${IMAGE})`);
  });
});

describe("Kept As Html", () => {
  describe.each([
    '<figure embedded-service="note-slide" embedded-content-key="k"></figure>',
    '<figure embedded-service="note-slide" embedded-content-key="k"><a href="u">a &lt;b&gt;</a></figure>',
    '<figure class="x" data-a="*b*"><video src="v" controls></video></figure>',
    '<figure><iframe src="v"></iframe><figcaption>d</figcaption></figure>',
    "<figure><img alt='a'></figure>",
    `<figure>${IMG}${IMG}</figure>`,
    `<figure><div>${IMG}</div><figcaption>d <strong>e</strong></figcaption></figure>`,
    `<figure><figure>${IMG}<figcaption>d</figcaption></figure><video></video></figure>`,
    "<figure><figure><p>d</p></figure><video></video></figure>",
    "<figure><blockquote><p>d</p></blockquote><video></video></figure>",
    "<figure><blockquote><p>d</p><blockquote><p>e</p></blockquote></blockquote><video></video></figure>",
    '<figure><pre class="codeBlock"><code>d</code></pre><video></video></figure>',
  ])("case (%#)", (figure) => {
    test.each([
      "<p>b</p>{}<p>c</p>",
      "{}{}",
      "<ul><li><p>b</p>{}</li><li><p>c</p></li></ul>",
      "<ol><li>{}<ul><li><p>b</p></li></ul></li></ol>",
      "<figure><blockquote><p>b</p>{}<p>c</p></blockquote><figcaption>d</figcaption></figure>",
    ])("comes back (%#)", (template) => {
      const html = template.replaceAll("{}", () => figure);
      const markdown = htmlToMarkdown(html);
      expect(markdown).toContain(figure);
      const back = markdownToHtml(markdown);
      expect(withoutIds(back)).toBe(html);
      expect(htmlToMarkdown(back)).toBe(markdown);
    });
  });

  test("one line without generated ids", () => {
    const uuid = "01234567-89ab-cdef-0123-456789abcdef";
    const html = `<figure name="${uuid}" id="${uuid}">\n\n<video\nsrc="v"></video>\n<p id="${uuid}">a\n\nb</p></figure>`;
    expect(htmlToMarkdown(html)).toBe('<figure> <video src="v"></video> <p>a b</p></figure>');
  });

  test("newlines of code are kept", () => {
    const html = '<figure><pre class="codeBlock"><code>a\n\nb\n</code></pre><video></video></figure>';
    const markdown = htmlToMarkdown(html);
    expect(markdown).toContain("a&#10;&#10;b&#10;");
    expect(markdown).not.toContain("\n");
    expect(markdownToHtml(markdown)).toContain("a&#10;&#10;b&#10;");
  });

  test("an unclosed figure is an error", async () => {
    const error = await noteApiError(() => htmlToMarkdown("<p>b</p><figure><video></video><p>c</p>"));
    expect(error.message).toContain("figure を Markdown に変換できません");
    expect(error.code).toBe(ErrorCode.CONVERSION_FAILED);
    expect(String(error.details.fragment)).toContain("<figure");
  });

  test("a figure of text keeps its text", () => {
    expect(htmlToMarkdown("<figure><p>a</p></figure><p>b</p>")).toBe("a\n\nb");
  });

  test("a figure written in code is text", () => {
    const html = '<pre class="codeBlock"><code>&lt;figure&gt;&lt;video&gt;\n</code></pre>';
    expect(htmlToMarkdown(html)).toBe("```\n<figure><video>\n```");
  });
});

describe("Image Outside Paragraph", () => {
  test.each([
    [`<div>${IMG}</div><p>b</p>`, `![a](${IMAGE})\n\nb`],
    [`<p>b</p>${IMG}<p>c</p>`, `b\n\n![a](${IMAGE})\n\nc`],
    [`<div><a href="${LINK}">${IMG}</a></div>`, `[![a](${IMAGE})](${LINK})`],
    [`<div>b <strong>c</strong> ${IMG} d*e*</div>`, `b **c** ![a](${IMAGE}) d\\*e*`],
    [`<ul><li><div>${IMG}</div></li></ul>`, `- ![a](${IMAGE})`],
    [`<blockquote><div>${IMG}</div></blockquote>`, `![a](${IMAGE})`],
    [`<figure><blockquote><div>${IMG}</div></blockquote><figcaption></figcaption></figure>`, `> ![a](${IMAGE})`],
    [`<figure><p>b ${IMG}</p></figure>`, `b ![a](${IMAGE})`],
  ])("is kept (%#)", (html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });
});

const SMALL = 'width="300" height="900"';

describe("Image Size", () => {
  test.each(["620", "621", "1280"])("wide image is markdown (%#)", (width) => {
    const html = `<figure><img src="${IMAGE}" alt="a" width="${width}" height="50"><figcaption></figcaption></figure>`;
    expect(htmlToMarkdown(html)).toBe(`![a](${IMAGE})`);
  });

  describe.each([SMALL, 'width="619"', 'height="900"', 'width="50%"', ""])("case (%#)", (size) => {
    describe.each(["", "d", `<strong>d</strong> &lt;e&gt; <a href="${LINK}">f</a>`])("case (%#)", (caption) => {
      test.each([false, true])("other image comes back (%#)", (isLinked) => {
        const img = `<img src="${IMAGE}?a=1&amp;b=2" alt="&lt;a&gt; *b*"${size ? " " : ""}${size}>`;
        const image = isLinked ? `<a href="${LINK}" target="_blank" rel="noopener">${img}</a>` : img;
        const figure = `<figure>${image}<figcaption>${caption}</figcaption></figure>`;
        const markdown = htmlToMarkdown(between(figure));
        expect(markdown).toBe(`b\n\n${figure}\n\nc`);
        expect(withoutIdsAndKeys(markdownToHtml(markdown))).toBe(between(figure));
      });
    });
  });

  test("only what the figure needs is written", () => {
    const html = `<figure name="1" id="1"><img name="2" ${SMALL} alt="a" src="${IMAGE}" contenteditable="false" draggable="false"><figcaption>d\n\ne</figcaption></figure>`;
    expect(htmlToMarkdown(html)).toBe(
      `<figure><img src="${IMAGE}" alt="a" ${SMALL}><figcaption>d e</figcaption></figure>`,
    );
  });

  test.each([
    "<ul><li><p>b</p>{}</li><li><p>c</p></li></ul>",
    "<ol><li>{}<ul><li><p>b</p></li></ul></li></ol><p>c</p>",
    "<figure><blockquote><p>b</p>{}<p>c</p></blockquote><figcaption>d</figcaption></figure>",
    "<h2>b</h2>{}{}<ul><li><p>c</p></li></ul>",
  ])("between other blocks comes back (%#)", (template) => {
    const figure = `<figure><img src="${IMAGE}" alt="a" ${SMALL}><figcaption>e</figcaption></figure>`;
    const html = template.replaceAll("{}", () => figure);
    expect(withoutIdsAndKeys(markdownToHtml(htmlToMarkdown(html)))).toBe(html);
  });
});
