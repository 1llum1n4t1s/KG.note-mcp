import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { type CreatedDraft, createWithTool, getArticleHtml } from "./helpers/drafts.ts";
import { type HtmlElement, parseHtml } from "./helpers/html_elements.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { e2eTitle } from "./helpers/titles.ts";

setUpE2e();

/** All URLs here are from the table in .claude/rules/test-urls.md, but the one of twitter.com, which is the X post. */
const YOUTUBE_URL = "https://www.youtube.com/watch?v=NMHcEDcympM";
const X_URL = "https://x.com/patraqushe/status/1326880858007990275";
const TWITTER_URL = X_URL.replace("https://x.com/", "https://twitter.com/");
const MONEY_URL = "https://money.note.com/companies/5243";
const US_MONEY_URL = "https://money.note.com/us-companies/GOOG";

const DEDICATED_SERVICES = [
  ["https://codepen.io/valhead/pen/nyQbLO", "codepen"],
  ["https://www.docswell.com/s/praxi_S_pace/K4VVQL-python", "oembed"],
  ["https://vimeo.com/76979871", "vimeo"],
  ["https://www.nicovideo.jp/watch/sm9", "niconico"],
  ["https://soundcloud.com/forss/flickermood", "soundcloud"],
  ["https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", "oembed"],
  ["https://podcasts.apple.com/us/podcast/talk-python-to-me/id979020229", "apple-podcast"],
  ["https://bsky.app/profile/bsky.app/post/3kh5rarr3gn2n", "bluesky"],
] as const;

async function createDraft(title: string, body: string): Promise<CreatedDraft> {
  const draft = await createWithTool("note_create_draft", { title: e2eTitle(title), body });
  expect(draft.text).toContain("下書きを作成しました");
  expect(draft.text).toContain("ID:");
  expect(draft.text).not.toContain("埋め込みのキー取得に失敗しました");
  return draft;
}

/** Creates a draft, and returns its saved HTML. */
async function savedHtml(title: string, body: string): Promise<string> {
  return await getArticleHtml((await createDraft(title, body)).key);
}

/** Returns the services of the embeds of an URL. */
function embedServices(html: string, url: string): (string | undefined)[] {
  const isEmbed = ({ attributes }: HtmlElement): boolean =>
    attributes.get("data-src") === url && Boolean(attributes.get("embedded-content-key"));
  return parseHtml(html)
    .all("figure")
    .filter(isEmbed)
    .map(({ attributes }) => attributes.get("embedded-service"));
}

describe("embed_api: a paragraph becomes an embed", () => {
  test.each([
    ["YouTube", YOUTUBE_URL, YOUTUBE_URL, "youtube"],
    ["Twitter", TWITTER_URL, TWITTER_URL, "twitter"],
    ["X", X_URL, X_URL, "twitter"],
    ["Note", "https://note.com/drillan/n/n7379c02632c9", "https://note.com/drillan/n/n7379c02632c9", "note"],
    ["noteマネー", MONEY_URL, MONEY_URL, "oembed"],
    ["noteマネー Index", "https://money.note.com/indices/NKY", "https://money.note.com/indices/NKY", "oembed"],
    [
      "noteマネー Investment",
      "https://money.note.com/investments/0331418A",
      "https://money.note.com/investments/0331418A",
      "oembed",
    ],
    ["日本株記法", "^5243", MONEY_URL, "oembed"],
    ["米国株記法", "$GOOG", US_MONEY_URL, "oembed"],
    ["External Article", "https://www.python.org/", "https://www.python.org/", "external-article"],
    [
      "connpass",
      "https://fin-py.connpass.com/event/381982/",
      "https://fin-py.connpass.com/event/381982/",
      "external-article",
    ],
  ])("%s: %s", async (name, paragraph, url, service) => {
    const html = await savedHtml(`${name} Embed via API`, `埋め込みの前\n\n${paragraph}\n\n埋め込みの後`);
    expect(embedServices(html, url), html).toEqual([service]);
  });

  test("two URLs", async () => {
    const html = await savedHtml(
      "Multiple Embeds via API",
      `This article has multiple embeds.\n\n${YOUTUBE_URL}\n\nSome text between embeds.\n\n${TWITTER_URL}\n\n` +
        "Both should appear as embed cards.",
    );
    expect(embedServices(html, YOUTUBE_URL)).toEqual(["youtube"]);
    expect(embedServices(html, TWITTER_URL)).toEqual(["twitter"]);
  });

  test("stocks of Japan and the US below headings", async () => {
    const html = await savedHtml(
      "複合株価記法 Embed via API",
      "# 注目銘柄\n\n## note社 (日本株)\n\n^5243\n\n## Google (米国株)\n\n$GOOG\n\n" +
        "どちらも株価チャートとして表示されます。",
    );
    expect(embedServices(html, MONEY_URL)).toEqual(["oembed"]);
    expect(embedServices(html, US_MONEY_URL)).toEqual(["oembed"]);
  });

  test("the dedicated services (Issue #218)", async () => {
    const urls = DEDICATED_SERVICES.map(([url]) => url);
    const html = await savedHtml("Dedicated Service Embeds via API", ["専用の埋め込みのテスト", ...urls].join("\n\n"));
    for (const [url, service] of DEDICATED_SERVICES) expect(embedServices(html, url), url).toEqual([service]);
  });
});

describe("embed_api: no embed", () => {
  test("of an URL within a text, which stays a text (Issue #171)", async () => {
    const html = await savedHtml("Embed in Paragraph", `Check out this video: ${YOUTUBE_URL} which is great.`);
    expect(html).not.toContain('embedded-service="youtube"');
    expect(html).toContain(YOUTUBE_URL);
    expect(html).not.toContain(`href="${YOUTUBE_URL}"`);
  });

  test("of a Markdown link", async () => {
    const html = await savedHtml("Embed as Link", `Here's a link: [Watch this video](${YOUTUBE_URL})`);
    expect(html).not.toContain('embedded-service="youtube"');
    expect(html).toContain("Watch this video");
  });

  test("of the notation of a stock in a code block", async () => {
    const html = await savedHtml(
      "コードブロック内株価記法",
      "株価記法の使い方\n\n```\n日本株: ^5243\n米国株: $GOOG\n```\n\n上記はコードブロック内なので変換されません。",
    );
    expect(html).not.toContain('embedded-service="oembed"');
    expect(html).toContain("^5243");
    expect(html).toContain("$GOOG");
  });
});

test("embed_api: the preview shows an embed", async () => {
  const { key } = await createDraft("YouTube Embed Preview", `Test embed preview.\n\n${YOUTUBE_URL}\n`);
  const { page } = await openPreview(await realSession(), key);
  // The player may be missing, as it depends on the scripts of note.com
  await page.locator('figure[embedded-service="youtube"]').first().waitFor({ timeout: 10_000 });
});
