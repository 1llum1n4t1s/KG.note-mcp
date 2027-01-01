import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseMarkdownFile, replaceLocalImagePath } from "../../src/utils/file_parser.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds } from "../helpers/html.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const IMAGE = "https://assets.st-note.com/img/1700000000000-abcdefghij.png";

const LINK = "https://www.python.org/";

const IMAGE_SIZE = 'width="620" height="457" contenteditable="false" draggable="false"';

function converted(markdown: string): string {
  return withoutIds(markdownToHtml(markdown));
}

function figure({ alt = "a", caption = "", href = LINK, src = IMAGE } = {}): string {
  return `<figure><a href="${href}" target="_blank" rel="noopener"><img src="${src}" alt="${alt}" ${IMAGE_SIZE}></a><figcaption>${caption}</figcaption></figure>`;
}

describe("Markdown To Html", () => {
  test.each([
    [`[![a](${IMAGE})](${LINK})`, figure()],
    [`[![a](${IMAGE} "CAP")](${LINK})`, figure({ caption: "CAP" })],
    [`[![](${IMAGE})](${LINK})`, figure({ alt: "" })],
    [`[![**a** b](${IMAGE})](${LINK})`, figure({ alt: "a b" })],
    [`[![a](${IMAGE})](${LINK}?a=1&b=2)`, figure({ href: `${LINK}?a=1&amp;b=2` })],
    [
      `[![a "b"](${IMAGE} 'C "D" <E>')](${LINK})`,
      figure({ alt: "a &quot;b&quot;", caption: "C &quot;D&quot; &lt;E&gt;" }),
    ],
    [`[![a](${IMAGE})][x]\n\n[x]: ${LINK}`, figure()],
    [`\u3000[![a](${IMAGE})](${LINK})\u3000`, figure()],
  ])("paragraph of a linked image is the figure of the editor (%#)", (markdown, expected) => {
    expect(converted(markdown)).toBe(expected);
  });

  test("title of the link is dropped", () => {
    expect(converted(`[![a](${IMAGE} "CAP")](${LINK} "x")`)).toBe(figure({ caption: "CAP" }));
  });

  test("figure has the same name and id", () => {
    const match = /<figure name="([^"]+)" id="([^"]+)">/.exec(markdownToHtml(`[![a](${IMAGE})](${LINK})`));
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe(match?.[2]);
  });

  test.each([
    [`b [![a](${IMAGE})](${LINK})`, `<p>b <a href="${LINK}"><img src="${IMAGE}" alt="a" /></a></p>`],
    [`[![a](${IMAGE}) b](${LINK})`, `<p><a href="${LINK}"><img src="${IMAGE}" alt="a" /> b</a></p>`],
    [`- [![a](${IMAGE})](${LINK})`, `<ul><li><p><a href="${LINK}"><img src="${IMAGE}" alt="a" /></a></p></li></ul>`],
    [
      `> [![a](${IMAGE})](${LINK})`,
      `<figure><blockquote><p><a href="${LINK}"><img src="${IMAGE}" alt="a" /></a></p></blockquote><figcaption></figcaption></figure>`,
    ],
    [
      `->[![a](${IMAGE})](${LINK})<-`,
      `<p style="text-align: center"><a href="${LINK}"><img src="${IMAGE}" alt="a" /></a></p>`,
    ],
  ])("linked image elsewhere stays inline (%#)", (markdown, expected) => {
    expect(converted(markdown)).toBe(expected);
  });
});

describe("Html To Markdown", () => {
  test.each([
    [figure(), `[![a](${IMAGE})](${LINK})`],
    [figure({ caption: "CAP" }), `[![a](${IMAGE} "CAP")](${LINK})`],
    [
      `<figure name="1" id="1"><a rel="nofollow noopener" target="_blank" href="${LINK}"><img width="620" alt="a > b" src="${IMAGE}"></a><figcaption>CAP</figcaption></figure>`,
      `[![a > b](${IMAGE} "CAP")](${LINK})`,
    ],
    [
      `<figure><a href="${LINK}"><img src="${IMAGE}" width="620"></a><figcaption></figcaption></figure>`,
      `[![](${IMAGE})](${LINK})`,
    ],
    [`<p name="1" id="1"><a href="${LINK}"><img src="${IMAGE}" alt="a"></a></p>`, `[![a](${IMAGE})](${LINK})`],
    [
      `<p><a target="_blank" href="${LINK}"><img alt="a" title="CAP" src="${IMAGE}" /></a></p>`,
      `[![a](${IMAGE} "CAP")](${LINK})`,
    ],
    [
      `<p style="text-align: center"><a href="${LINK}"><img src="${IMAGE}" alt="a"></a></p>`,
      `->[![a](${IMAGE})](${LINK})<-`,
    ],
  ])("image and link are kept (%#)", (html, expected) => {
    expect(htmlToMarkdown(html)).toBe(expected);
  });

  test("next paragraph is separate", () => {
    const html = `${figure({ caption: "CAP" })}<p>b</p>${figure()}`;
    expect(htmlToMarkdown(html)).toBe(`[![a](${IMAGE} "CAP")](${LINK})\n\nb\n\n[![a](${IMAGE})](${LINK})`);
  });

  test("formatting in the caption is written as for other images", () => {
    const caption = `<strong>b</strong> <a href="${LINK}">c</a>`;
    const image = `<img src="${IMAGE}" alt="a" ${IMAGE_SIZE}>`;
    const plain = htmlToMarkdown(`<figure>${image}<figcaption>${caption}</figcaption></figure>`);
    const linked = htmlToMarkdown(figure({ caption }));
    expect(linked).toBe(`[${plain}](${LINK})`);
  });

  test("linked image in a list item is kept", () => {
    const html = `<ul><li><p><a href="${LINK}"><img src="${IMAGE}" alt="a"></a></p></li></ul>`;
    expect(htmlToMarkdown(html)).toBe(`- [![a](${IMAGE})](${LINK})`);
  });
});

describe("Round Trip", () => {
  test.each([
    figure(),
    figure({ alt: "" }),
    figure({ caption: "C &quot;D&quot; 'E' (F) \\ &lt;b&gt; &amp;copy; *g*" }),
    figure({ alt: "a] [b](c) ![d](e) *f* &quot;g&quot; &amp;amp; \\" }),
    figure({ href: `${LINK}?a=1&amp;b=2&amp;copy=3` }),
    figure({ href: `${LINK}a(b)c`, src: "https://example.com/a(b.png?c=1&amp;d=2" }),
    figure({ href: `${LINK}a)b`, src: "https://example.com/a)b.png" }),
    figure() + figure({ caption: "CAP" }),
    `<p>b</p>${figure()}<p>c</p>`,
    `<h2>b</h2>${figure()}<h3>c</h3>`,
    `<ul><li><p>b</p></li></ul>${figure()}<ul><li><p>c</p></li></ul>`,
    `<ol><li><p>b</p></li></ol>${figure()}<ol><li><p>c</p></li></ol>`,
    `<figure><blockquote><p>b</p></blockquote><figcaption></figcaption></figure>${figure()}<figure><blockquote><p>c</p></blockquote><figcaption>d</figcaption></figure>`,
    `<figure><blockquote><p>b</p><p><a href="${LINK}"><img src="${IMAGE}" alt="a" title="CAP" /></a></p></blockquote><figcaption>d</figcaption></figure>`,
  ])("markdown converts back to the same html (%#)", (html) => {
    expect(converted(htmlToMarkdown(html))).toBe(html);
  });

  test("paragraph saved before becomes the figure", () => {
    const html = `<p><a href="${LINK}"><img src="${IMAGE}" alt="a"></a></p>`;
    expect(converted(htmlToMarkdown(html))).toBe(figure());
  });
});

describe("Local Image", () => {
  test("linked local image is detected and replaced", () => {
    const directory = makeTempDir();
    const file = join(directory, "article.md");
    writeFileSync(file, `# T\n\n[![a](./x.png)](${LINK})\n\n[![b](./y.png "CAP")](${LINK})\n`);
    const article = parseMarkdownFile(file);
    let body = article.body;
    for (const image of article.localImages) {
      body = replaceLocalImagePath(body, image.markdownPath, IMAGE);
    }
    expect(article.localImages.map((image) => [image.markdownPath, image.altText])).toEqual([
      ["./x.png", "a"],
      ["./y.png", "b"],
    ]);
    expect(converted(body)).toBe(figure() + figure({ alt: "b", caption: "CAP" }));
  });
});
