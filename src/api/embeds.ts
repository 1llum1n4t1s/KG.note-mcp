import { NoteAPIError } from "../errors.ts";
import { getLogger } from "../logger.ts";
import type { Session } from "../models.ts";
import { NoteAPIClient } from "./client.ts";
import { EXTERNAL_ARTICLE, findEmbedFigures, getEmbedService, urlToRegister } from "./embed_urls.ts";
import { externalEmbedResponse, noteEmbedResponse, parseResponse } from "./responses.ts";

const logger = getLogger("api/embeds");

/** What the user can do about embeds that could not be registered. */
export const FAILED_EMBED_ADVICE =
  "同じ本文で note_update_article をもう一度実行すると、登録できることがあります。" +
  "登録できないときは、本文の URL を直してください。" +
  "埋め込みではなくリンクにするときは、<URL> と書きます。";

/** The HTML of an article with the keys that note.com registered for its embeds. */
export interface EmbedResolution {
  /** The embeds that failed keep their placeholder keys. */
  readonly html: string;
  /** The URLs that could not be registered, in the order of the HTML. The caller must report them to the user. */
  readonly failedUrls: readonly string[];
}

/** Returns the URLs of the embeds whose key is not among the registered ones, in the order of the HTML. */
export function findUnregisteredEmbedUrls(html: string, registeredKeys: ReadonlySet<string>): string[] {
  return findEmbedFigures(html)
    .filter(({ key }) => !registeredKeys.has(key))
    .map(({ url }) => url);
}

/**
 * Registers an embed for an article and returns its key, without which note.com shows no iframe.
 *
 * Articles of note.com have an endpoint of their own: the one for the other services answers HTTP 500 for them
 * (Issue #121).
 *
 * @throws NoteAPIError If note.com refuses it or answers in another shape
 */
export async function fetchEmbedKey(client: NoteAPIClient, url: string, articleKey: string): Promise<string> {
  const service = getEmbedService(url);
  if (service === null) throw new Error(`Unsupported embed URL: ${url}`);
  const target = { embeddable_key: articleKey, embeddable_type: "Note" };
  if (service === "note") {
    const registered = urlToRegister(url, service);
    const response = await client.post("/v1/embed", { json: { url: registered, ...target } });
    const operation = `埋め込みキーの取得（note: ${registered}）`;
    return parseResponse(noteEmbedResponse, response, operation).data.embedded_content.key;
  }
  const response = await client.get("/v2/embed_by_external_api", { url, service, ...target });
  return parseResponse(externalEmbedResponse, response, `埋め込みキーの取得（${service}: ${url}）`).data.key;
}

/**
 * Registers the embeds in the HTML of an article and puts their keys in it.
 *
 * An embed that note.com refuses does not stop the others (Issue #121). A figure written as HTML for a service that is
 * not supported here keeps its key, since one registered as `external-article` would not fit it (Issue #262).
 *
 * @throws TransportError If a request gets no response
 */
export async function resolveEmbedKeys(session: Session, html: string, articleKey: string): Promise<EmbedResolution> {
  const client = new NoteAPIClient(session);
  const failedUrls: string[] = [];
  let resolved = "";
  let position = 0;
  for (const { url, service: written, key, keyStart } of findEmbedFigures(html)) {
    const service = getEmbedService(url);
    if (service === null || (service === EXTERNAL_ARTICLE && written !== null && written !== service)) continue;
    try {
      resolved += html.slice(position, keyStart) + (await fetchEmbedKey(client, url, articleKey));
      position = keyStart + key.length;
    } catch (error) {
      if (!(error instanceof NoteAPIError)) throw error;
      logger.warning(`Embed key fetch failed for ${url}: ${error.message}`);
      failedUrls.push(url);
    }
  }
  return { html: resolved + html.slice(position), failedUrls };
}
