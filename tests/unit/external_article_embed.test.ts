import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { findEmbedFigures, generateEmbedHtml, getEmbedService, urlToRegister } from "../../src/api/embed_urls.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const SITE = "https://example.com/";

const PYTHON = "https://www.python.org/";

const YOUTUBE = "https://www.youtube.com/watch?v=NMHcEDcympM";

const X = "https://x.com/patraqushe/status/1326880858007990275";

const NOTE = "https://note.com/drillan/n/n7379c02632c9";

const GIST = "https://gist.github.com/drillan/71aab0a37b413be66bedf6c011d7cd37";

const REPOSITORY = "https://github.com/drillan/note-mcp";

const SLIDES = "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit";

const SPEAKERDECK = "https://speakerdeck.com/tomohisa/introducing-decider-pattern-with-event-sourcing";

function converted(markdown: string): string {
  return withoutIdsAndKeys(markdownToHtml(markdown)).replaceAll(' contenteditable="false"', "");
}

function card(url: string, service = "external-article"): string {
  return `<figure data-src="${Bun.escapeHTML(url)}" embedded-service="${service}"></figure>`;
}

describe("Service", () => {
  test.each([
    [SITE, "external-article"],
    [`${PYTHON}?a=1&b=2`, "external-article"],
    ["http://example.com/", "external-article"],
    ["http://localhost:3000", "external-article"],
    ["https://note.com/drillan", "external-article"],
    [`${YOUTUBE}&t=10s`, "youtube"],
    ["https://m.youtube.com/watch?v=NMHcEDcympM", "youtube"],
    ["https://www.youtube.com/live/NMHcEDcympM?si=a", "youtube"],
    ["https://www.youtube.com/shorts/NMHcEDcympM", "youtube"],
    ["https://youtu.be/NMHcEDcympM?t=10", "youtube"],
    [`${X}?s=20`, "twitter"],
    [`${X}/photo/1`, "twitter"],
    [X.replaceAll("x.com", "mobile.x.com"), "twitter"],
    [X.replaceAll("x.com", "mobile.twitter.com"), "twitter"],
    [`${NOTE}?a=1`, "note"],
    [`${NOTE}#b`, "note"],
    [`${GIST}?permalink_comment_id=1`, "gist"],
    [`${SPEAKERDECK}?slide=2`, "speakerdeck"],
    [`${SLIDES}?a=1&b=2`, "googlepresentation"],
    [REPOSITORY, "githubRepository"],
    [`${REPOSITORY}?tab=readme-ov-file#readme`, "githubRepository"],
    [`${REPOSITORY}/issues/262`, "external-article"],
    [`${REPOSITORY}/blob/main/README.md`, "external-article"],
  ])("service of url (%#)", (url, service) => {
    expect(getEmbedService(url)).toBe(service);
  });

  test.each([
    `${SITE}を参照`,
    `${YOUTUBE}を参照`,
    `${X}を参照`,
    `${SITE}。`,
    `${SITE} text`,
    `${SITE}\n`,
    `${SITE}<b>c</b>`,
    `${SITE}\`c\``,
    `${SITE}[a](${PYTHON})`,
    "https://",
    "https://...",
    "ftp://example.com/",
    "mailto:a@example.com",
  ])("not a url (%#)", (text) => {
    expect(getEmbedService(text)).toBeNull();
  });
});

describe("Line", () => {
  test.each([SITE, PYTHON, `${SITE}__init__.py`, `${SITE}*a*`, `${SITE}a_b_c~~d~~`])(
    "url line is a card (%#)",
    (url) => {
      expect(converted(url)).toBe(card(url));
    },
  );

  test("lines next to it are blocks of their own", () => {
    expect(converted(`x\n${SITE}\ny`)).toBe(`<p>x</p>${card(SITE)}<p>y</p>`);
    expect(converted(`- a\n${SITE}`)).toBe(`<ul><li><p>a</p></li></ul>${card(SITE)}`);
    expect(converted(`${SITE}\n${PYTHON}`)).toBe(card(SITE) + card(PYTHON));
  });

  test.each([`  ${SITE}`, `${SITE}  `, `\u3000${SITE}`])("space around a url alone in its paragraph (%#)", (line) => {
    expect(converted(`x\n\n${line}\n\ny`)).toBe(`<p>x</p>${card(SITE)}<p>y</p>`);
  });

  test.each([
    [`<${SITE}>`, `<p><a href="${SITE}">${SITE}</a></p>`],
    [`[a](${SITE})`, `<p><a href="${SITE}">a</a></p>`],
    [`見て ${SITE} です`, `<p>見て ${SITE} です</p>`],
    [`${SITE}を参照`, `<p>${SITE}を参照</p>`],
    [`${YOUTUBE}を参照`, `<p>${YOUTUBE}を参照</p>`],
    [`  ${SITE}\n  ${PYTHON}`, `<p>${SITE}<br>${PYTHON}</p>`],
    [`- ${SITE}`, `<ul><li><p>${SITE}</p></li></ul>`],
    [`- ${SITE}\n\n- b`, `<ul><li><p>${SITE}</p></li><li><p>b</p></li></ul>`],
    [`- a\n\n  ${SITE}`, `<ul><li><p>a</p><p>${SITE}</p></li></ul>`],
    [`- a\n\n  ${YOUTUBE}&t=1`, `<ul><li><p>a</p><p>${YOUTUBE}&amp;t=1</p></li></ul>`],
    [`> ${SITE}`, `<figure><blockquote><p>${SITE}</p></blockquote><figcaption></figcaption></figure>`],
    [`\`\`\`\n${SITE}\n\`\`\``, `<pre class="codeBlock"><code>${SITE}\n</code></pre>`],
    [`    ${SITE}`, `<pre class="codeBlock"><code>${SITE}\n</code></pre>`],
    [`<div>\n${SITE}\n</div>`, `<div>${SITE}</div>`],
    [`<div>\n<p>${SITE}</p>\n</div>`, `<div><p>${SITE}</p></div>`],
  ])("result is as before (%#)", (markdown, expected) => {
    expect(converted(markdown)).toBe(expected);
  });

  test("url between raw blockquote tags stays text", () => {
    for (const url of [SITE, YOUTUBE]) {
      const html = converted(`<blockquote>\n\n${url}\n\n</blockquote>`);
      expect(html).not.toContain("embedded-service");
      expect(html).toContain(`<p>${url}</p>`);
    }
  });

  test.each([`- ${YOUTUBE}\n\n- b`, `- a\n\n  ${YOUTUBE}`, `<div>\n<p>${YOUTUBE}</p>\n</div>`])(
    "dedicated service in item and html block is as before (%#)",
    (markdown) => {
      expect(converted(markdown)).toContain(card(YOUTUBE, "youtube"));
    },
  );
});

describe("Url Is Escaped Once", () => {
  describe.each([
    ["?a=1&b=2&c=3", "?a=1&b=2&c=3"],
    ["?a='x'&b=\"y\"", "?a='x'&b=\"y\""],
    ["?a=1&amp;b=2", "?a=1&b=2"],
    ["?a=1&amp;amp;b=2", "?a=1&amp;b=2"],
    ["?a=1&copy=2", "?a=1&copy=2"],
  ])("case (%#)", (written, url) => {
    describe.each([
      [SITE, "external-article"],
      [SLIDES, "googlepresentation"],
    ])("case (%#)", (base, service) => {
      test.each(["", "  "])("data src and url to register (%#)", (indent) => {
        const html = markdownToHtml(indent + base + written);
        expect(html).toContain(`data-src="${Bun.escapeHTML(base + url)}"`);
        expect(findEmbedFigures(html).map((figure) => figure.url)).toEqual([base + url]);
        expect(html).toContain(`embedded-service="${service}"`);
      });
    });
  });
});

describe("Note Article", () => {
  test.each(["?a=1&b=2", "#b", "?a=1#b"])("data src has no query and fragment (%#)", (suffix) => {
    expect(converted(NOTE + suffix)).toBe(card(NOTE, "note"));
    expect(generateEmbedHtml(NOTE + suffix)).toContain(`data-src="${NOTE}"`);
  });

  test("is registered without query", () => {
    expect(urlToRegister(`${NOTE}?a=1`, "note")).toBe(NOTE);
  });
});

describe("Round Trip", () => {
  test.each([SITE, `${SITE}?a=1&b=2`, `${SITE}?a=1&amp;b=2`, `${SITE}__init__.py`, `${SITE}?a="b"&c='d'`])(
    "card (%#)",
    (url) => {
      expect(converted(htmlToMarkdown(card(url)))).toBe(card(url));
    },
  );

  test("link made by the editor after a failed registration", () => {
    const html = `<p><a href="${SITE}">${SITE}</a></p>`;
    expect(converted(htmlToMarkdown(html))).toBe(html);
  });

  describe.each([
    SITE,
    `${SITE}?a=1&amp;b=2`,
    `${SITE}?a=1&amp;amp;b=2`,
    `${SITE}__init__.py`,
    `${SITE}*b*`,
    `${SITE}<strong>b</strong>`,
    `${SITE}を参照`,
  ])("case (%#)", (line) => {
    test.each(["<p>a<br>{}</p>", "<p>{}<br>a</p>", "<p>a<br>{}<br>b</p>"])(
      "url line of a paragraph stays in it (%#)",
      (template) => {
        const html = template.replaceAll("{}", () => line);
        expect(converted(htmlToMarkdown(html))).toBe(html);
      },
    );
  });

  test("url after line break is escaped at the colon only", () => {
    expect(htmlToMarkdown(`<p>a<br>${SITE}</p>`)).toBe("a\nhttps\\://example.com/");
  });

  test("paragraph of only the url text becomes a card", () => {
    const markdown = htmlToMarkdown(`<p>${SITE}</p>`);
    expect(markdown).toBe("https\\://example.com/");
    expect(converted(markdown)).toBe(card(SITE));
  });
});
