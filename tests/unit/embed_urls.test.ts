import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { findEmbedFigures, generateEmbedHtml, hasDedicatedPattern } from "../../src/api/embed_urls.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const SLIDES = "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960";

const SPEAKERDECK = "https://speakerdeck.com/tomohisa/introducing-decider-pattern-with-event-sourcing";

const SERVICE_URLS = [
  ["youtube-www", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"],
  ["youtube-apex", "https://youtube.com/watch?v=dQw4w9WgXcQ", "youtube"],
  ["youtube-http", "http://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"],
  ["youtube-short", "https://youtu.be/dQw4w9WgXcQ", "youtube"],
  ["youtube-short-http", "http://youtu.be/dQw4w9WgXcQ", "youtube"],
  ["twitter", "https://twitter.com/user/status/1234567890", "twitter"],
  ["twitter-www", "https://www.twitter.com/user/status/1234567890", "twitter"],
  ["x", "https://x.com/user/status/1234567890", "twitter"],
  ["x-www", "https://www.x.com/user/status/1234567890", "twitter"],
  ["note", "https://note.com/username/n/n1234567890ab", "note"],
  ["note-http", "http://note.com/username/n/n1234567890ab", "note"],
  ["gist", "https://gist.github.com/defunkt/2059", "gist"],
  ["gist-hyphen-user", "https://gist.github.com/user-name/abc123def", "gist"],
  ["gist-http", "http://gist.github.com/user/gist123", "gist"],
  ["repository", "https://github.com/anthropics/claude-code", "githubRepository"],
  ["repository-trailing-slash", "https://github.com/python/cpython/", "githubRepository"],
  ["slides-edit", `${SLIDES}/edit`, "googlepresentation"],
  ["slides-pub", `${SLIDES}/pub`, "googlepresentation"],
  ["slides-fragment", `${SLIDES}/edit#slide=id.p`, "googlepresentation"],
  ["speakerdeck", SPEAKERDECK, "speakerdeck"],
  ["speakerdeck-http", "http://speakerdeck.com/user/presentation", "speakerdeck"],
  ["money-companies", "https://money.note.com/companies/5243", "oembed"],
  ["money-us-companies", "https://money.note.com/us-companies/GOOG", "oembed"],
  ["money-indices", "https://money.note.com/indices/NKY", "oembed"],
  ["money-investments", "https://money.note.com/investments/0331418A", "oembed"],
  ["zenn", "https://zenn.dev/zenn/articles/markdown-guide", "external-article"],
  ["qiita", "https://qiita.com/driller/items/31c1ff4d0bf5813f624f", "external-article"],
  ["connpass", "https://fin-py.connpass.com/event/381982/", "external-article"],
  ["connpass-no-slash", "https://pycon-jp.connpass.com/event/123456", "external-article"],
  ["other-site", "https://example.com", "external-article"],
];

describe("Generate Embed Html", () => {
  test.each(SERVICE_URLS)("figure of url: %s", (_id, url, service) => {
    const html = withoutIdsAndKeys(generateEmbedHtml(url));
    expect(html).toBe(`<figure data-src="${url}" embedded-service="${service}" contenteditable="false"></figure>`);
  });

  test("embed key format", () => {
    const html = generateEmbedHtml("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(html).toMatch(/embedded-content-key="emb[a-f0-9]{13}"/);
  });

  test("uuid attributes", () => {
    const html = generateEmbedHtml("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const name = /name="([^"]+)"/.exec(html)?.[1];
    const id = /id="([^"]+)"/.exec(html)?.[1];
    expect(name).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(id).toBe(name);
  });

  test("url escaping", () => {
    const url = 'https://www.youtube.com/watch?v=test&feature=share"<script>';
    const html = generateEmbedHtml(url, "youtube");
    expect(html.match(/data-src="[^"]*"/g)).toEqual([
      'data-src="https://www.youtube.com/watch?v=test&amp;feature=share&quot;&lt;script&gt;"',
    ]);
    expect(html).not.toContain("<script>");
  });

  test("unsupported url raises error", () => {
    expect(() => {
      generateEmbedHtml("ftp://example.com");
    }).toThrow("Unsupported embed URL");
  });

  test.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", null, "emb0076d44f4f7f", "youtube"],
    ["https://twitter.com/user/status/1234567890", "twitter", "emb1234567890abc", "twitter"],
  ])("embed key and service parameters: %s", (url, given, serverKey, service) => {
    const html = generateEmbedHtml(url, given, serverKey);
    expect(html).toContain(`embedded-content-key="${serverKey}"`);
    expect(html).toContain(`embedded-service="${service}"`);
  });
});

describe("Embed Figure Pattern", () => {
  test("standard attribute order", () => {
    const html =
      '<figure name="fig1" id="fig1" data-src="https://www.youtube.com/watch?v=abc123" embedded-service="youtube" embedded-content-key="emb1234567890ab" contenteditable="false"></figure>';
    const [figure] = findEmbedFigures(html);
    expect(figure?.url).toBe("https://www.youtube.com/watch?v=abc123");
    expect(figure?.key).toBe("emb1234567890ab");
  });

  test("reversed attribute order", () => {
    const html =
      '<figure name="fig1" id="fig1" embedded-content-key="emb1234567890ab" embedded-service="youtube" data-src="https://www.youtube.com/watch?v=abc123" contenteditable="false"></figure>';
    const [figure] = findEmbedFigures(html);
    expect(figure?.url).toBe("https://www.youtube.com/watch?v=abc123");
    expect(figure?.key).toBe("emb1234567890ab");
  });

  test("minimal attributes", () => {
    const html = '<figure data-src="https://youtu.be/abc" embedded-content-key="emb123"></figure>';
    const [figure] = findEmbedFigures(html);
    expect(figure?.url).toBe("https://youtu.be/abc");
    expect(figure?.key).toBe("emb123");
  });

  test("escaped url in attribute", () => {
    const html =
      '<figure data-src="https://www.youtube.com/watch?v=abc&amp;feature=share" embedded-content-key="emb123"></figure>';
    const [figure] = findEmbedFigures(html);
    expect(figure?.url).toBe("https://www.youtube.com/watch?v=abc&feature=share");
  });
});

describe("Has Dedicated Pattern", () => {
  test.each([
    ["https://www.youtube.com/watch?v=abc123", true],
    ["https://youtu.be/abc123", true],
    ["https://twitter.com/user/status/123", true],
    ["https://x.com/user/status/123", true],
    ["https://note.com/user/n/nabc123", true],
    ["https://gist.github.com/defunkt/2059", true],
    ["https://gist.github.com/user-name/abc123def", true],
    ["https://github.com/user/repo", true],
    ["https://gist.github.com/defunkt/2059/", true],
    ["https://gist.github.com/user-name/abc123def/", true],
    ["https://gist.github.com/defunkt/2059#file-example-py", true],
    ["https://gist.github.com/user/abc123#file-test-js", true],
    ["https://gist.github.com/user/abc123/#file-test-js", true],
    ["https://zenn.dev/zenn/articles/markdown-guide", true],
    ["https://zenn.dev/user_name/articles/abc123def", true],
    ["http://zenn.dev/user/articles/article123", true],
    ["https://money.note.com/companies/5243", true],
    ["https://money.note.com/companies/7203", true],
    ["http://money.note.com/companies/5243", true],
    ["https://money.note.com/companies/5243/", true],
    ["https://money.note.com/us-companies/GOOG", true],
    ["https://money.note.com/us-companies/AAPL", true],
    ["https://money.note.com/us-companies/MSFT", true],
    ["https://money.note.com/us-companies/GOOG/", true],
    ["https://money.note.com/indices/NKY", true],
    ["https://money.note.com/indices/TOPX", true],
    ["https://money.note.com/indices/SPX", true],
    ["https://money.note.com/indices/NKY/", true],
    ["https://money.note.com/investments/0331418A", true],
    ["https://money.note.com/investments/abc123", true],
    ["https://money.note.com/investments/0331418A/", true],
    ["https://github.com/anthropics/claude-code", true],
    ["https://github.com/python/cpython", true],
    ["http://github.com/user/repo", true],
    ["https://github.com/user-name/repo.name", true],
    ["https://github.com/user_name/repo_name", true],
    ["https://github.com/python/cpython/", true],
    ["https://github.com/anthropics/claude-code/", true],
    ["https://gist.github.com/user/abc123", true],
    ["https://www.github.com/user/repo", true],
    ["http://www.github.com/user/repo", true],
    ["https://github.com/Anthropic/Claude", true],
    ["https://github.com/Microsoft/TypeScript", true],
    ["https://github.com/OWNER/REPO", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit", true],
    ["http://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit#slide=id.p", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit#slide=id.g12345", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/pub", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/view", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/embed", true],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit?usp=sharing", true],
    [
      "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/pub?start=true&loop=true",
      true,
    ],
    ["https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960", true],
    ["https://speakerdeck.com/tomohisa/introducing-decider-pattern-with-event-sourcing", true],
    ["https://speakerdeck.com/user/slide-name", true],
    ["http://speakerdeck.com/user/presentation", true],
    ["https://speakerdeck.com/user-name/slide-with-dashes", true],
    ["https://qiita.com/driller/items/31c1ff4d0bf5813f624f", true],
    ["https://qiita.com/user_name/items/abc123def456", true],
    ["http://qiita.com/user/items/item123", true],
    ["https://fin-py.connpass.com/event/381982/", true],
    ["https://fin-py.connpass.com/event/381982", true],
    ["https://pycon-jp.connpass.com/event/123456/", true],
    ["http://example-group.connpass.com/event/12345/", true],
    ["https://youtube.com/channel/abc", false],
    ["https://twitter.com/user", false],
    ["https://note.com/user", false],
    ["https://gist.github.com/", false],
    ["https://example.com/user/articles/abc", false],
    ["https://zenn.dev/user", false],
    ["https://zenn.dev/user/books/abc", false],
    ["https://zenn.dev/user/scraps/abc", false],
    ["https://zenn.dev/user/articles/", false],
    ["https://zenn.dev/user/articles", false],
    ["https://zenn.dev/user/articles/abc123/", false],
    ["https://zenn.dev/zenn/articles/markdown-guide/", false],
    ["https://zenn.dev/user/articles/abc123?ref=twitter", false],
    ["https://zenn.dev/zenn/articles/markdown-guide?utm_source=share", false],
    ["https://note.com/companies/5243", false],
    ["https://money.note.com/invalid/5243", false],
    ["https://money.note.com/companies/", false],
    ["https://example.com/companies/5243", false],
    ["https://example.com/user/repo", false],
    ["https://github.com/user", false],
    ["https://github.com/user/", false],
    ["https://github.com/user/repo/issues", false],
    ["https://github.com/user/repo/pull/123", false],
    ["https://github.com/user/repo/blob/main/file.py", false],
    ["https://example.com/presentation/d/1W543BSd/edit", false],
    ["https://docs.google.com/document/d/1W543BSd/edit", false],
    ["https://docs.google.com/spreadsheets/d/1W543BSd/edit", false],
    ["https://docs.google.com/presentation/d/", false],
    ["https://docs.google.com/presentation/", false],
    ["https://speakerdeck.com/user/slide/", false],
    ["https://example.com/user/slide", false],
    ["https://speakerdeck.com/user", false],
    ["https://speakerdeck.com/", false],
    ["https://speakerdeck.com", false],
    ["https://speakerdeck.com/user/slide/extra", false],
    ["https://example.com/user/items/abc", false],
    ["https://www.qiita.com/user/items/abc123", false],
    ["https://qiita.com/user", false],
    ["https://qiita.com/user/articles/abc", false],
    ["https://qiita.com/user/posts/abc", false],
    ["https://qiita.com/user/items/", false],
    ["https://qiita.com/user/items", false],
    ["https://qiita.com/user/items/abc123/", false],
    ["https://qiita.com/driller/items/31c1ff4d0bf5813f624f/", false],
    ["https://qiita.com/user/items/abc123?ref=twitter", false],
    ["https://qiita.com/driller/items/31c1ff4d0bf5813f624f?utm_source=share", false],
    ["https://example.com/event/123/", false],
    ["https://connpass.com/event/123/", false],
    ["https://www.connpass.com/event/123/", false],
    ["https://fin-py.connpass.com/user/123/", false],
    ["https://fin-py.connpass.com/", false],
    ["https://fin-py.connpass.com/event/", false],
    ["https://fin-py.connpass.com/event", false],
    ["https://fin-py.connpass.com/event/381982/?ref=series", false],
    ["https://fin-py.connpass.com/event/381982?utm_source=share", false],
    ["https://fin-py.connpass.com/user/drillan/", false],
    ["https://fin-py.connpass.com/event/381982/participation/", false],
    ["https://fin-py.connpass.com/event/381982/waitlist/", false],
  ])("url of a dedicated service: %s -> %p", (url, expected) => {
    expect(hasDedicatedPattern(url)).toBe(expected);
  });
});
