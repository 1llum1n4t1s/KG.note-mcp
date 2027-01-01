import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import {
  CONNPASS_PATTERN,
  findEmbedFigures,
  GIST_PATTERN,
  GITHUB_REPO_PATTERN,
  GOOGLE_SLIDES_PATTERN,
  generateEmbedHtml,
  MONEY_PATTERN,
  NOTE_PATTERN,
  QIITA_PATTERN,
  SPEAKERDECK_PATTERN,
  TWITTER_PATTERN,
  YOUTUBE_PATTERN,
  ZENN_PATTERN,
} from "../../src/api/embed_urls.ts";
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

  test("embed key parameter", () => {
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const serverKey = "emb0076d44f4f7f";
    const html = generateEmbedHtml(url, null, serverKey);
    expect(html).toContain(`embedded-content-key="${serverKey}"`);
    expect(html).toContain('embedded-service="youtube"');
  });

  test("embed key with service parameter", () => {
    const url = "https://twitter.com/user/status/1234567890";
    const serverKey = "emb1234567890abc";
    const html = generateEmbedHtml(url, "twitter", serverKey);
    expect(html).toContain(`embedded-content-key="${serverKey}"`);
    expect(html).toContain('embedded-service="twitter"');
  });
});

describe("Embed Patterns", () => {
  test("youtube pattern exports", () => {
    expect(YOUTUBE_PATTERN.test("https://www.youtube.com/watch?v=abc123")).toBe(true);
    expect(YOUTUBE_PATTERN.test("https://youtu.be/abc123")).toBe(true);
    expect(YOUTUBE_PATTERN.test("https://youtube.com/channel/abc")).toBe(false);
  });

  test("twitter pattern exports", () => {
    expect(TWITTER_PATTERN.test("https://twitter.com/user/status/123")).toBe(true);
    expect(TWITTER_PATTERN.test("https://x.com/user/status/123")).toBe(true);
    expect(TWITTER_PATTERN.test("https://twitter.com/user")).toBe(false);
  });

  test("note pattern exports", () => {
    expect(NOTE_PATTERN.test("https://note.com/user/n/nabc123")).toBe(true);
    expect(NOTE_PATTERN.test("https://note.com/user")).toBe(false);
  });

  test("gist pattern exports", () => {
    expect(GIST_PATTERN.test("https://gist.github.com/defunkt/2059")).toBe(true);
    expect(GIST_PATTERN.test("https://gist.github.com/user-name/abc123def")).toBe(true);
    expect(GIST_PATTERN.test("https://github.com/user/repo")).toBe(false);
    expect(GIST_PATTERN.test("https://gist.github.com/")).toBe(false);
  });

  test("gist pattern trailing slash", () => {
    expect(GIST_PATTERN.test("https://gist.github.com/defunkt/2059/")).toBe(true);
    expect(GIST_PATTERN.test("https://gist.github.com/user-name/abc123def/")).toBe(true);
  });

  test("gist pattern file fragment", () => {
    expect(GIST_PATTERN.test("https://gist.github.com/defunkt/2059#file-example-py")).toBe(true);
    expect(GIST_PATTERN.test("https://gist.github.com/user/abc123#file-test-js")).toBe(true);
    expect(GIST_PATTERN.test("https://gist.github.com/user/abc123/#file-test-js")).toBe(true);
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

describe("Zenn Pattern", () => {
  test("zenn article url", () => {
    expect(ZENN_PATTERN.test("https://zenn.dev/zenn/articles/markdown-guide")).toBe(true);
    expect(ZENN_PATTERN.test("https://zenn.dev/user_name/articles/abc123def")).toBe(true);
    expect(ZENN_PATTERN.test("http://zenn.dev/user/articles/article123")).toBe(true);
  });

  test("zenn pattern rejects invalid urls", () => {
    expect(ZENN_PATTERN.test("https://example.com/user/articles/abc")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/user")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/user/books/abc")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/user/scraps/abc")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/user/articles/")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/user/articles")).toBe(false);
  });
});

describe("Zenn Pattern Edge Cases", () => {
  test("zenn pattern rejects trailing slash", () => {
    expect(ZENN_PATTERN.test("https://zenn.dev/user/articles/abc123/")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/zenn/articles/markdown-guide/")).toBe(false);
  });

  test("zenn pattern rejects query parameters", () => {
    expect(ZENN_PATTERN.test("https://zenn.dev/user/articles/abc123?ref=twitter")).toBe(false);
    expect(ZENN_PATTERN.test("https://zenn.dev/zenn/articles/markdown-guide?utm_source=share")).toBe(false);
  });
});

describe("Money Pattern", () => {
  test("money companies url", () => {
    expect(MONEY_PATTERN.test("https://money.note.com/companies/5243")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/companies/7203")).toBe(true);
    expect(MONEY_PATTERN.test("http://money.note.com/companies/5243")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/companies/5243/")).toBe(true);
  });

  test("money us companies url", () => {
    expect(MONEY_PATTERN.test("https://money.note.com/us-companies/GOOG")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/us-companies/AAPL")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/us-companies/MSFT")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/us-companies/GOOG/")).toBe(true);
  });

  test("money indices url", () => {
    expect(MONEY_PATTERN.test("https://money.note.com/indices/NKY")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/indices/TOPX")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/indices/SPX")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/indices/NKY/")).toBe(true);
  });

  test("money investments url", () => {
    expect(MONEY_PATTERN.test("https://money.note.com/investments/0331418A")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/investments/abc123")).toBe(true);
    expect(MONEY_PATTERN.test("https://money.note.com/investments/0331418A/")).toBe(true);
  });

  test("money pattern rejects invalid urls", () => {
    expect(MONEY_PATTERN.test("https://note.com/companies/5243")).toBe(false);
    expect(MONEY_PATTERN.test("https://money.note.com/invalid/5243")).toBe(false);
    expect(MONEY_PATTERN.test("https://money.note.com/companies/")).toBe(false);
    expect(MONEY_PATTERN.test("https://example.com/companies/5243")).toBe(false);
  });
});

describe("Git Hub Repo Pattern", () => {
  test("github repo url", () => {
    expect(GITHUB_REPO_PATTERN.test("https://github.com/anthropics/claude-code")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/python/cpython")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("http://github.com/user/repo")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user-name/repo.name")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user_name/repo_name")).toBe(true);
  });

  test("github repo trailing slash", () => {
    expect(GITHUB_REPO_PATTERN.test("https://github.com/python/cpython/")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/anthropics/claude-code/")).toBe(true);
  });

  test("github repo pattern rejects invalid urls", () => {
    expect(GITHUB_REPO_PATTERN.test("https://example.com/user/repo")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user/")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://gist.github.com/user/abc123")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user/repo/issues")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user/repo/pull/123")).toBe(false);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/user/repo/blob/main/file.py")).toBe(false);
  });

  test("github repo pattern accepts www", () => {
    expect(GITHUB_REPO_PATTERN.test("https://www.github.com/user/repo")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("http://www.github.com/user/repo")).toBe(true);
  });

  test("github repo pattern with uppercase", () => {
    expect(GITHUB_REPO_PATTERN.test("https://github.com/Anthropic/Claude")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/Microsoft/TypeScript")).toBe(true);
    expect(GITHUB_REPO_PATTERN.test("https://github.com/OWNER/REPO")).toBe(true);
  });
});

describe("Google Slides Pattern", () => {
  test("google slides edit url", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit",
      ),
    ).toBe(true);
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "http://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit",
      ),
    ).toBe(true);
  });

  test("google slides edit url with fragment", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit#slide=id.p",
      ),
    ).toBe(true);
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit#slide=id.g12345",
      ),
    ).toBe(true);
  });

  test("google slides pub url", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/pub",
      ),
    ).toBe(true);
  });

  test("google slides view url", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/view",
      ),
    ).toBe(true);
  });

  test("google slides embed url", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/embed",
      ),
    ).toBe(true);
  });

  test("google slides url with query params", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/edit?usp=sharing",
      ),
    ).toBe(true);
    expect(
      GOOGLE_SLIDES_PATTERN.test(
        "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960/pub?start=true&loop=true",
      ),
    ).toBe(true);
  });

  test("google slides base url", () => {
    expect(
      GOOGLE_SLIDES_PATTERN.test("https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960"),
    ).toBe(true);
  });

  test("google slides pattern rejects invalid urls", () => {
    expect(GOOGLE_SLIDES_PATTERN.test("https://example.com/presentation/d/1W543BSd/edit")).toBe(false);
    expect(GOOGLE_SLIDES_PATTERN.test("https://docs.google.com/document/d/1W543BSd/edit")).toBe(false);
    expect(GOOGLE_SLIDES_PATTERN.test("https://docs.google.com/spreadsheets/d/1W543BSd/edit")).toBe(false);
    expect(GOOGLE_SLIDES_PATTERN.test("https://docs.google.com/presentation/d/")).toBe(false);
    expect(GOOGLE_SLIDES_PATTERN.test("https://docs.google.com/presentation/")).toBe(false);
  });
});

describe("Speaker Deck Pattern", () => {
  test("speakerdeck url", () => {
    expect(
      SPEAKERDECK_PATTERN.test("https://speakerdeck.com/tomohisa/introducing-decider-pattern-with-event-sourcing"),
    ).toBe(true);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/user/slide-name")).toBe(true);
    expect(SPEAKERDECK_PATTERN.test("http://speakerdeck.com/user/presentation")).toBe(true);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/user-name/slide-with-dashes")).toBe(true);
  });

  test("speakerdeck url with trailing slash", () => {
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/user/slide/")).toBe(false);
  });

  test("speakerdeck pattern rejects invalid urls", () => {
    expect(SPEAKERDECK_PATTERN.test("https://example.com/user/slide")).toBe(false);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/user")).toBe(false);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/")).toBe(false);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com")).toBe(false);
    expect(SPEAKERDECK_PATTERN.test("https://speakerdeck.com/user/slide/extra")).toBe(false);
  });
});

describe("Qiita Pattern", () => {
  test("qiita article url", () => {
    expect(QIITA_PATTERN.test("https://qiita.com/driller/items/31c1ff4d0bf5813f624f")).toBe(true);
    expect(QIITA_PATTERN.test("https://qiita.com/user_name/items/abc123def456")).toBe(true);
    expect(QIITA_PATTERN.test("http://qiita.com/user/items/item123")).toBe(true);
  });

  test("qiita pattern rejects invalid urls", () => {
    expect(QIITA_PATTERN.test("https://example.com/user/items/abc")).toBe(false);
    expect(QIITA_PATTERN.test("https://www.qiita.com/user/items/abc123")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/user")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/user/articles/abc")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/user/posts/abc")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/user/items/")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/user/items")).toBe(false);
  });
});

describe("Qiita Pattern Edge Cases", () => {
  test("qiita pattern rejects trailing slash", () => {
    expect(QIITA_PATTERN.test("https://qiita.com/user/items/abc123/")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/driller/items/31c1ff4d0bf5813f624f/")).toBe(false);
  });

  test("qiita pattern rejects query parameters", () => {
    expect(QIITA_PATTERN.test("https://qiita.com/user/items/abc123?ref=twitter")).toBe(false);
    expect(QIITA_PATTERN.test("https://qiita.com/driller/items/31c1ff4d0bf5813f624f?utm_source=share")).toBe(false);
  });
});

describe("Connpass Pattern", () => {
  test("connpass event url", () => {
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982/")).toBe(true);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982")).toBe(true);
    expect(CONNPASS_PATTERN.test("https://pycon-jp.connpass.com/event/123456/")).toBe(true);
    expect(CONNPASS_PATTERN.test("http://example-group.connpass.com/event/12345/")).toBe(true);
  });

  test("connpass pattern rejects invalid urls", () => {
    expect(CONNPASS_PATTERN.test("https://example.com/event/123/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://connpass.com/event/123/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://www.connpass.com/event/123/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/user/123/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event")).toBe(false);
  });
});

describe("Connpass Pattern Edge Cases", () => {
  test("connpass pattern accepts trailing slash", () => {
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982/")).toBe(true);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982")).toBe(true);
  });

  test("connpass pattern rejects query parameters", () => {
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982/?ref=series")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982?utm_source=share")).toBe(false);
  });

  test("connpass pattern rejects non event paths", () => {
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/user/drillan/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982/participation/")).toBe(false);
    expect(CONNPASS_PATTERN.test("https://fin-py.connpass.com/event/381982/waitlist/")).toBe(false);
  });
});
