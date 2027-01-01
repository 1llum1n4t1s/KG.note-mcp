import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { getEmbedService } from "../../src/api/embed_urls.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";

const CODEPEN = "https://codepen.io/valhead/pen/nyQbLO";

const DOCSWELL = "https://www.docswell.com/s/praxi_S_pace/K4VVQL-python";

const VIMEO = "https://vimeo.com/76979871";

const NICONICO = "https://www.nicovideo.jp/watch/sm9";

const SOUNDCLOUD = "https://soundcloud.com/forss/flickermood";

const SPOTIFY = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";

const APPLE_PODCASTS = "https://podcasts.apple.com/us/podcast/talk-python-to-me/id979020229";

const BLUESKY = "https://bsky.app/profile/bsky.app/post/3kh5rarr3gn2n";

const BLUESKY_DID = "did:plc:z72i7hdynmk6r22z27h6tvur";

const SERVICES: [string, string][] = [
  [CODEPEN, "codepen"],
  [DOCSWELL, "oembed"],
  [VIMEO, "vimeo"],
  [NICONICO, "niconico"],
  [SOUNDCLOUD, "soundcloud"],
  [SPOTIFY, "oembed"],
  [APPLE_PODCASTS, "apple-podcast"],
  [BLUESKY, "bluesky"],
];

const URLS = SERVICES.map(([url]) => url);

const FURTHER_FORMS = [
  [`${CODEPEN}?editors=1100`, "codepen"],
  [CODEPEN.replaceAll("/pen/", "/full/"), "codepen"],
  [CODEPEN.replaceAll("/pen/", "/details/"), "codepen"],
  ["https://codepen.io/team/css-tricks/pen/ZGYZBx", "codepen"],
  [`${DOCSWELL}?a=1&b=2`, "oembed"],
  [`${VIMEO}?share=copy`, "vimeo"],
  ["https://player.vimeo.com/video/76979871", "vimeo"],
  [`${NICONICO}?from=10`, "niconico"],
  [`${SOUNDCLOUD}?si=1`, "soundcloud"],
  ["https://soundcloud.com/forss/tracks", "soundcloud"],
  ["https://soundcloud.com/freeambientmusic/sets/ambient-music", "soundcloud"],
  [`${SPOTIFY}?si=a`, "oembed"],
  ["https://open.spotify.com/album/0bIumJekzhCF39qE59Q5ld", "oembed"],
  ["https://open.spotify.com/playlist/3r9Atus504uqFgTs4VgG50", "oembed"],
  ["https://open.spotify.com/artist/2wOqMjp9TyABvtHdOSOTUS", "oembed"],
  ["https://open.spotify.com/episode/2KusHSqtXBjREVnj0Ql97M", "oembed"],
  [`${APPLE_PODCASTS}?i=1`, "apple-podcast"],
  ["https://podcasts.apple.com/us/podcast/id979020229", "apple-podcast"],
  ["https://bsky.app/profile/bsky.app", "bluesky"],
  [`https://bsky.app/profile/${BLUESKY_DID}`, "bluesky"],
  [BLUESKY.replaceAll("profile/bsky.app", () => `profile/${BLUESKY_DID}`), "bluesky"],
];

function converted(markdown: string): string {
  return withoutIdsAndKeys(markdownToHtml(markdown)).replaceAll(' contenteditable="false"', "");
}

function figure(url: string, service: string): string {
  return `<figure data-src="${Bun.escapeHTML(url)}" embedded-service="${service}"></figure>`;
}

describe("Dedicated Form", () => {
  test.each([...SERVICES, ...FURTHER_FORMS])("url line is the dedicated embed (%#)", (url, service) => {
    expect(converted(url)).toBe(figure(url, service));
  });

  test.each([...SERVICES, ...FURTHER_FORMS])("round trip (%#)", (url, service) => {
    const html = figure(url, service);
    expect(converted(htmlToMarkdown(html))).toBe(html);
  });

  test.each(SERVICES)("saving an existing card again makes it the dedicated embed (%#)", (url, service) => {
    expect(converted(htmlToMarkdown(figure(url, "external-article")))).toBe(figure(url, service));
  });
});

describe("Stays Card", () => {
  test.each(URLS)("http trailing slash and fragment (%#)", (url) => {
    for (const form of [url.replaceAll("https://", "http://"), `${url}/`, `${url}/?a=1`, `${url}#a`, `${url}?a=1#b`]) {
      expect(getEmbedService(form)).toBe("external-article");
    }
  });

  test.each([
    "https://codepen.io/valhead",
    "https://codepen.io/team/css-tricks/full/ZGYZBx",
    "https://docswell.com/s/kyoto-kaira/ZN7JMV-2026-04-30-210720",
    "https://www.docswell.com/tag/python",
    "https://vimeo.com/",
    `${VIMEO}a`,
    NICONICO.replaceAll("www.", ""),
    "https://soundcloud.com/forss",
    "https://soundcloud.com/freeambientmusic/sets",
    "https://soundcloud.com/freeambientmusic/sets?si=1",
    "https://soundcloud.com/freeambientmusic/sets/ambient-music?si=1",
    "https://soundcloud.com/pages/contact",
    "https://soundcloud.com/pages/contact?si=1",
    "https://soundcloud.com/search/sounds?q=a",
    "https://m.soundcloud.com/spitbox/sets/ambient",
    "https://open.spotify.com/",
    APPLE_PODCASTS.replaceAll("/us/", "/"),
    "https://bsky.app/",
    `${BLUESKY}?a=1`,
    "https://bsky.app/profile/bsky.app?a=1",
  ])("other form (%#)", (url) => {
    expect(getEmbedService(url)).toBe("external-article");
  });
});

describe("Inside Other Blocks", () => {
  describe.each(URLS)("case (%#)", (url) => {
    test.each([
      ["- {}", "<ul><li><p>{}</p></li></ul>"],
      ["- {}\n\n- b", "<ul><li><p>{}</p></li><li><p>b</p></li></ul>"],
      ["- a\n\n  {}", "<ul><li><p>a</p><p>{}</p></li></ul>"],
      ["> {}", "<figure><blockquote><p>{}</p></blockquote><figcaption></figcaption></figure>"],
      ["<div>\n<p>{}</p>\n</div>", "<div><p>{}</p></div>"],
    ])("stays text (%#)", (template, expected) => {
      expect(converted(template.replaceAll("{}", () => url))).toBe(expected.replaceAll("{}", () => url));
    });
  });
});
