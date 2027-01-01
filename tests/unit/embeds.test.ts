import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { NoteAPIClient } from "../../src/api/client.ts";
import { generateEmbedHtml } from "../../src/api/embed_urls.ts";
import { fetchEmbedKey, findUnregisteredEmbedUrls, resolveEmbedKeys } from "../../src/api/embeds.ts";
import { ErrorCode, TransportError } from "../../src/errors.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const ARTICLE_KEY = "n1234567890ab";
const POST_NOTE = "POST /api/v1/embed";
const GET_EXTERNAL = "GET /api/v2/embed_by_external_api";

const YOUTUBE = "https://www.youtube.com/watch?v=NMHcEDcympM";
const X = "https://x.com/patraqushe/status/1326880858007990275";
const NOTE = "https://note.com/drillan/n/n7379c02632c9";
const GIST = "https://gist.github.com/drillan/71aab0a37b413be66bedf6c011d7cd37";
const SITE = "https://www.python.org/";
const ZENN = "https://zenn.dev/zenn/articles/markdown-guide";
const SLIDES = "https://docs.google.com/presentation/d/1W543BSd-hHANrJOzCPyNf-r3x0s5s7ljc9xA7a7x960";

const session = createSession();
const client = new NoteAPIClient(session);

function figure(url: string, service: string, key: string): string {
  return (
    `<figure name="f" id="f" data-src="${url}" embedded-service="${service}" ` +
    `embedded-content-key="${key}" contenteditable="false"></figure>`
  );
}

/** Registers every URL with the last part of its path as the key, except those that note.com refuses. */
function registering(...refused: string[]): NoteCom {
  const keyOf = (url: unknown): string => `emb-${String(url).split("/").filter(Boolean).at(-1)}`;
  const refuse = (): Response => Response.json({ error: { code: "invalid", message: "refused" } }, { status: 400 });
  return fakeNoteCom()
    .answerWith(GET_EXTERNAL, ({ url }) => {
      const target = url.searchParams.get("url") ?? "";
      if (refused.includes(target)) return refuse();
      return Response.json({ data: { key: keyOf(target), html_for_embed: "<div></div>" } });
    })
    .answerWith(POST_NOTE, (request) => {
      const { url } = JSON.parse(request.text);
      if (refused.includes(url)) return refuse();
      return Response.json({ data: { embedded_content: { key: keyOf(url), html_for_embed: "<div></div>" } } });
    });
}

function registeredUrls(noteCom: NoteCom): unknown[] {
  return noteCom.requests.map((request) =>
    request.method === "GET" ? request.url.searchParams.get("url") : JSON.parse(request.text).url,
  );
}

const keysIn = (html: string): (string | undefined)[] =>
  Array.from(html.matchAll(/embedded-content-key="([^"]+)"/g), (match) => match[1]);

describe("fetchEmbedKey", () => {
  test("registers an article of note.com with the endpoint for it (Issue #121)", async () => {
    const noteCom = fakeNoteCom().answer(POST_NOTE, loadNoteResponse("note_embed.json"));

    expect(await fetchEmbedKey(client, NOTE, ARTICLE_KEY)).toBe("embb2927b0126ab");
    expect(noteCom.calls).toEqual([POST_NOTE]);
    expect(noteCom.requestOf(POST_NOTE).json()).toEqual({
      url: NOTE,
      embeddable_key: ARTICLE_KEY,
      embeddable_type: "Note",
    });
  });

  test("registers an article of note.com without its query", async () => {
    const noteCom = registering();

    await fetchEmbedKey(client, `${NOTE}?a=1`, ARTICLE_KEY);

    expect(registeredUrls(noteCom)).toEqual([NOTE]);
  });

  test.each([
    ["youtube", YOUTUBE],
    ["twitter", X],
    ["gist", GIST],
    ["external-article", ZENN],
    ["external-article", "https://qiita.com/driller/items/31c1ff4d0bf5813f624f"],
    ["external-article", "https://fin-py.connpass.com/event/381982/"],
    ["githubRepository", "https://github.com/drillan/note-mcp"],
    ["googlepresentation", `${SLIDES}/edit`],
    ["speakerdeck", "https://speakerdeck.com/tomohisa/introducing-decider-pattern-with-event-sourcing"],
  ])("registers the service %s: %s", async (service, url) => {
    const noteCom = fakeNoteCom().answer(GET_EXTERNAL, loadNoteResponse("external_embed.json"));

    expect(await fetchEmbedKey(client, url, ARTICLE_KEY)).toBe("emb4a53571a820a");
    expect(noteCom.calls).toEqual([GET_EXTERNAL]);
    expect(Object.fromEntries(noteCom.requestOf(GET_EXTERNAL).url.searchParams)).toEqual({
      url,
      service,
      embeddable_key: ARTICLE_KEY,
      embeddable_type: "Note",
    });
  });

  test("refuses what is no http(s) URL", async () => {
    const noteCom = fakeNoteCom();

    await expect(fetchEmbedKey(client, "ftp://www.python.org/", ARTICLE_KEY)).rejects.toThrow("Unsupported embed URL");
    expect(noteCom.calls).toEqual([]);
  });

  test("throws the error of the API", async () => {
    fakeNoteCom().answer(GET_EXTERNAL, {}, 400);

    expect((await noteApiError(() => fetchEmbedKey(client, YOUTUBE, ARTICLE_KEY))).code).toBe(ErrorCode.API_ERROR);
  });

  test.each([
    ["an external URL without a key", YOUTUBE, GET_EXTERNAL, { data: {} }, "data.key"],
    [
      "an article without the HTML",
      NOTE,
      POST_NOTE,
      { data: { embedded_content: { key: "emb1" } } },
      "data.embedded_content.html_for_embed",
    ],
    [
      "an article without a key",
      NOTE,
      POST_NOTE,
      { data: { embedded_content: { html_for_embed: "<div></div>" } } },
      "data.embedded_content.key",
    ],
  ])("throws for the answer to %s", async (_id, url, call, answer, field) => {
    fakeNoteCom().answer(call, answer);

    const error = await noteApiError(() => fetchEmbedKey(client, url, ARTICLE_KEY));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(field);
    expect(error.message).toContain(`埋め込みキーの取得（${url === NOTE ? "note" : "youtube"}: ${url}）`);
  });
});

describe("resolveEmbedKeys", () => {
  test.each([
    ["an external URL", YOUTUBE, "youtube", "emb-watch?v=NMHcEDcympM"],
    ["an article of note.com", NOTE, "note", "emb-n7379c02632c9"],
  ])("replaces the key of %s", async (_id, url, service, key) => {
    const noteCom = registering();
    const body = `<p name="p1" id="p1">Hello</p>${figure(url, service, "embrandomkey1234")}`;

    expect(await resolveEmbedKeys(session, body, ARTICLE_KEY)).toEqual({
      html: `<p name="p1" id="p1">Hello</p>${figure(url, service, key)}`,
      failedUrls: [],
    });
    expect(registeredUrls(noteCom)).toEqual([url]);
  });

  test("replaces every key, one after another in the order of the body", async () => {
    const noteCom = registering();
    const body = (first: string, second: string): string =>
      `${figure(GIST, "gist", first)}<p>Between embeds</p>${figure(X, "twitter", second)}`;

    const { html } = await resolveEmbedKeys(session, body("embrandom1", "embrandom2"), ARTICLE_KEY);

    expect(html).toBe(body("emb-71aab0a37b413be66bedf6c011d7cd37", "emb-1326880858007990275"));
    expect(registeredUrls(noteCom)).toEqual([GIST, X]);
  });

  test("sends nothing for a body without an embed", async () => {
    const noteCom = fakeNoteCom();

    expect(await resolveEmbedKeys(session, "<p>a</p>", ARTICLE_KEY)).toEqual({ html: "<p>a</p>", failedUrls: [] });
    expect(noteCom.calls).toEqual([]);
  });

  test("one failure keeps its key, is reported and logged, and does not stop the others", async () => {
    const urls = [YOUTUBE, SITE, NOTE];
    registering(SITE);
    const logs = captureLogs();
    const body = urls.map((url, index) => generateEmbedHtml(url, null, `emb${index}`)).join("");

    const { html, failedUrls } = await resolveEmbedKeys(session, body, ARTICLE_KEY);

    expect(keysIn(html)).toEqual(["emb-watch?v=NMHcEDcympM", "emb1", "emb-n7379c02632c9"]);
    expect(failedUrls).toEqual([SITE]);
    expect(logs.text).toContain(`Embed key fetch failed for ${SITE}: API request failed with status 400.`);
  });

  test("reports every URL when all fail (Issue #282)", async () => {
    registering(NOTE, X);
    const body = figure(NOTE, "note", "embrandom0") + figure(X, "twitter", "embrandom1");

    expect(await resolveEmbedKeys(session, body, ARTICLE_KEY)).toEqual({ html: body, failedUrls: [NOTE, X] });
  });

  test("a failure in transfer is thrown", async () => {
    fakeNoteCom().fail(GET_EXTERNAL, "ECONNRESET");

    await errorOf(TransportError, () =>
      resolveEmbedKeys(session, figure(YOUTUBE, "youtube", "embrandom"), ARTICLE_KEY),
    );
  });

  test("figures with the same key get the key of their own URL (Issue #475)", async () => {
    registering(ZENN);
    const body = (...keys: string[]): string =>
      [SITE, ZENN, GIST].map((url, index) => figure(url, "gist", keys[index] ?? "")).join("<p>a</p>");
    const bodyOf = (...keys: string[]): string => body(...keys).replaceAll('"gist"', '"external-article"');

    const { html, failedUrls } = await resolveEmbedKeys(session, bodyOf("same", "same", "same"), ARTICLE_KEY);

    expect(html).toBe(bodyOf("emb-www.python.org", "same", "emb-71aab0a37b413be66bedf6c011d7cd37"));
    expect(failedUrls).toEqual([ZENN]);
  });

  test("registers the same URL twice", async () => {
    let count = 0;
    fakeNoteCom().answerWith(GET_EXTERNAL, () => {
      count++;
      return Response.json({ data: { key: `embserver${count}`, html_for_embed: "<div></div>" } });
    });

    const { html, failedUrls } = await resolveEmbedKeys(session, markdownToHtml(`${SITE}\n\n${SITE}`), ARTICLE_KEY);

    expect(keysIn(html)).toEqual(["embserver1", "embserver2"]);
    expect(failedUrls).toEqual([]);
  });

  test("a URL that failed is not made a link", async () => {
    registering(SITE);
    const body = markdownToHtml(SITE);

    expect(await resolveEmbedKeys(session, body, ARTICLE_KEY)).toEqual({ html: body, failedUrls: [SITE] });
  });

  test("a figure of a service not supported here keeps its key", async () => {
    const noteCom = fakeNoteCom();
    const body = figure(SITE, "codepen", "emb1");

    expect((await resolveEmbedKeys(session, body, ARTICLE_KEY)).html).toBe(body);
    expect(noteCom.calls).toEqual([]);
  });

  describe.each([
    ["?a=1&b=2&c=3", "?a=1&b=2&c=3"],
    ["?a='x'&b=\"y\"", "?a='x'&b=\"y\""],
    ["?a=1&amp;b=2", "?a=1&b=2"],
    ["?a=1&amp;amp;b=2", "?a=1&amp;b=2"],
    ["?a=1&copy=2", "?a=1&copy=2"],
  ])("a URL with %s is escaped once and registered as it was written", (written, query) => {
    test.each([
      [SITE, "external-article", ""],
      [SITE, "external-article", "  "],
      [SLIDES, "googlepresentation", ""],
      [SLIDES, "googlepresentation", "  "],
    ])("%s (%s), indented by %j", async (base, service, indent) => {
      const noteCom = registering();
      const html = markdownToHtml(indent + base + written);

      await resolveEmbedKeys(session, html, ARTICLE_KEY);

      expect(html).toContain(`data-src="${Bun.escapeHTML(base + query)}" embedded-service="${service}"`);
      expect(registeredUrls(noteCom)).toEqual([base + query]);
    });
  });
});

describe("figures that htmlToMarkdown keeps as HTML (Issue #475)", () => {
  test("a figure without a URL is left alone", async () => {
    const noteCom = fakeNoteCom();
    const slide = '<figure embedded-service="note-slide" embedded-content-key="emb1"></figure>';
    const body = markdownToHtml(htmlToMarkdown(slide));

    expect(await resolveEmbedKeys(session, body, ARTICLE_KEY)).toEqual({ html: slide, failedUrls: [] });
    expect(findUnregisteredEmbedUrls(body, new Set())).toEqual([]);
    expect(noteCom.calls).toEqual([]);
  });

  test("a figure with a URL and content is registered by its URL", async () => {
    registering();
    const figureOf = (key: string): string =>
      `<figure data-src="${SITE}" embedded-content-key="${key}"><video></video></figure>`;
    const body = markdownToHtml(htmlToMarkdown(figureOf("emb1")));

    expect((await resolveEmbedKeys(session, body, ARTICLE_KEY)).html).toBe(figureOf("emb-www.python.org"));
    expect(findUnregisteredEmbedUrls(body, new Set())).toEqual([SITE]);
  });
});
