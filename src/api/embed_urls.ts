import { decodeReferences } from "../utils/character_references.ts";

export const YOUTUBE_PATTERN = /^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)[\w-]+$/;
export const TWITTER_PATTERN = /^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/\w+\/status\/\d+$/;
export const NOTE_PATTERN = /^https?:\/\/note\.com\/\w+\/n\/\w+$/;
export const GIST_PATTERN = /^https?:\/\/gist\.github\.com\/[\w-]+\/\w+\/?(?:#[\w-]+)?$/;
export const MONEY_PATTERN = /^https?:\/\/money\.note\.com\/(?:companies|us-companies|indices|investments)\/[\w-]+\/?$/;
export const ZENN_PATTERN = /^https?:\/\/zenn\.dev\/[\w-]+\/articles\/[\w-]+$/;
export const QIITA_PATTERN = /^https?:\/\/qiita\.com\/[\w-]+\/items\/\w+$/;
/** Pages of a group's subdomain: connpass has no event under `www.`. */
export const CONNPASS_PATTERN = /^https?:\/\/(?!www\.)[\w-]+\.connpass\.com\/event\/\d+\/?$/;
/** The top page of a repository only: registering a page below it as `githubRepository` failed with 400. */
export const GITHUB_REPO_PATTERN = /^https?:\/\/(?:www\.)?github\.com\/[\w-]+\/[\w.-]+\/?$/;
export const GOOGLE_SLIDES_PATTERN =
  /^https?:\/\/docs\.google\.com\/presentation\/d\/[\w-]+(?:\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/;
export const SPEAKERDECK_PATTERN = /^https?:\/\/speakerdeck\.com\/[\w-]+\/[\w-]+$/;

/** A page that is embedded as a card, as note.com's editor does with any URL of no other service (Issue #262). */
export const EXTERNAL_ARTICLE = "external-article";

type ServicePattern = readonly [pattern: RegExp, service: string];

const DEDICATED_PATTERNS: readonly ServicePattern[] = [
  [YOUTUBE_PATTERN, "youtube"],
  [TWITTER_PATTERN, "twitter"],
  [NOTE_PATTERN, "note"],
  [GIST_PATTERN, "gist"],
  [GITHUB_REPO_PATTERN, "githubRepository"],
  [GOOGLE_SLIDES_PATTERN, "googlepresentation"],
  [SPEAKERDECK_PATTERN, "speakerdeck"],
  [MONEY_PATTERN, "oembed"],
  [ZENN_PATTERN, EXTERNAL_ARTICLE],
  [QIITA_PATTERN, EXTERNAL_ARTICLE],
  [CONNPASS_PATTERN, EXTERNAL_ARTICLE],
];

/**
 * Further URLs that note.com's editor embeds with a service of its own (Issue #262, #218).
 *
 * For the services of Issue #218 only the forms whose registration was confirmed on the dev account: a page that is a
 * card now could otherwise fail to register.
 */
const FURTHER_PATTERNS: readonly ServicePattern[] = [
  [
    /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?v=|live\/|shorts\/)|youtu\.be\/)[\w-]+(?:[?&].*)?$/,
    "youtube",
  ],
  [/^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/\w+\/status\/\d+/, "twitter"],
  [/^https?:\/\/note\.com\/\w+\/n\/\w+[?#]/, "note"],
  [/^https?:\/\/gist\.github\.com\/[\w-]+\/./, "gist"],
  [/^https?:\/\/(?:www\.)?github\.com\/[\w-]+\/[\w.-]+\/?[?#]/, "githubRepository"],
  [/^https?:\/\/docs\.google\.com\/presentation\/d\/./, "googlepresentation"],
  [/^https?:\/\/speakerdeck\.com\/[\w-]+\/./, "speakerdeck"],
  [/^https:\/\/codepen\.io\/(?:[\w-]+\/(?:pen|full|details)|team\/[\w-]+\/pen)\/\w+(?:\?[^#]*)?$/, "codepen"],
  [/^https:\/\/www\.docswell\.com\/s\/[\w-]+\/[\w-]+(?:\?[^#]*)?$/, "oembed"],
  [/^https:\/\/(?:vimeo\.com|player\.vimeo\.com\/video)\/\d+(?:\?[^#]*)?$/, "vimeo"],
  [/^https:\/\/www\.nicovideo\.jp\/watch\/\w+(?:\?[^#]*)?$/, "niconico"],
  [/^https:\/\/soundcloud\.com\/(?!(?:pages|search)\/)[\w-]+\/(?!sets(?:\?|$))[\w-]+(?:\?[^#]*)?$/, "soundcloud"],
  [/^https:\/\/soundcloud\.com\/[\w-]+\/sets\/[\w-]+$/, "soundcloud"],
  [/^https:\/\/open\.spotify\.com\/(?:track|album|playlist|artist|episode)\/\w+(?:\?[^#]*)?$/, "oembed"],
  [/^https:\/\/podcasts\.apple\.com\/[a-z]{2}\/podcast\/(?:[^/?#]+\/)?id\d+(?:\?[^#]*)?$/, "apple-podcast"],
  [/^https:\/\/bsky\.app\/profile\/(?:did:plc:\w+|[\w.-]+)(?:\/post\/\w+)?$/, "bluesky"],
];

/**
 * What is taken as a URL: ASCII only, so that a sentence written right after a URL (`https://example.com/を参照`) is
 * not read as part of it, and nothing that is Markdown or HTML after a URL.
 */
const URL_PATTERN = /^https?:\/\/[A-Za-z0-9](?:(?!\]\()[!-;=?-[\]^_a-~])*$/;

/**
 * Tells whether a URL is of a service whose URLs also become embeds in a list item's later paragraph and in an HTML
 * block, as they did before Issue #262.
 */
export function hasDedicatedPattern(url: string): boolean {
  return URL_PATTERN.test(url) && DEDICATED_PATTERNS.some(([pattern]) => pattern.test(url));
}

/** Returns the service note.com embeds a URL with, or null if the text is no http(s) URL. */
export function getEmbedService(url: string): string | null {
  if (!URL_PATTERN.test(url)) return null;
  const found = [...DEDICATED_PATTERNS, ...FURTHER_PATTERNS].find(([pattern]) => pattern.test(url));
  return found?.[1] ?? EXTERNAL_ARTICLE;
}

/** Returns the URL to register: a note.com article's without query and fragment, as note.com's editor does. */
export function urlToRegister(url: string, service: string): string {
  return service === "note" ? url.replace(/[?#].*$/s, "") : url;
}

function placeholderKey(): string {
  return `emb${crypto.randomUUID().replaceAll("-", "").slice(0, 13)}`;
}

/**
 * Builds the `<figure>` of an embed, which note.com's page turns into an iframe.
 *
 * @param service The service, found from the URL if null
 * @param embedKey The key note.com registered, or a placeholder to be replaced before the article is saved if null:
 *   note.com shows an embed only with a registered key (Issue #116)
 * @throws Error if the text is no http(s) URL
 */
export function generateEmbedHtml(url: string, service: string | null = null, embedKey: string | null = null): string {
  const embedService = service ?? getEmbedService(url);
  if (embedService === null) throw new Error(`Unsupported embed URL: ${url}`);
  const key = embedKey ?? placeholderKey();
  const id = crypto.randomUUID();
  return (
    `<figure name="${id}" id="${id}" data-src="${Bun.escapeHTML(urlToRegister(url, embedService))}" ` +
    `embedded-service="${embedService}" embedded-content-key="${key}" contenteditable="false"></figure>`
  );
}

const FIGURE_PATTERN = /<figure\s+(?=[^>]*?data-src="([^"]+)")(?=[^>]*?embedded-content-key="([^"]+)")[^>]*>/dgi;
const SERVICE_PATTERN = /\sembedded-service="([^"]*)"/i;

/** An embed in the HTML of an article. */
export interface EmbedFigure {
  readonly url: string;
  /** The service written in the HTML, null if there is none. */
  readonly service: string | null;
  readonly key: string;
  /** Where the key starts in the HTML. */
  readonly keyStart: number;
}

/**
 * Finds the embeds of an article, in the order of the HTML.
 *
 * Attachments and slides of note.com's editor have a key but no `data-src`, and are left out.
 */
export function findEmbedFigures(html: string): EmbedFigure[] {
  return Array.from(html.matchAll(FIGURE_PATTERN), ({ 0: tag, 1: url = "", 2: key = "", indices }) => ({
    url: decodeReferences(url),
    service: SERVICE_PATTERN.exec(tag)?.[1] ?? null,
    key,
    keyStart: indices?.[2]?.[0] ?? 0,
  }));
}
