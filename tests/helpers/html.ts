const ID_PATTERN = /\s(?:name|id)="[^"]*"/g;
const EMBED_KEY_PATTERN = /\sembedded-content-key="[^"]*"/g;

/** Drops the IDs of the elements, which differ on each conversion. */
export function withoutIds(html: string): string {
  return html.replace(ID_PATTERN, "");
}

/** Drops the IDs of the elements and the placeholder keys of the embeds, which differ on each conversion. */
export function withoutIdsAndKeys(html: string): string {
  return withoutIds(html).replace(EMBED_KEY_PATTERN, "");
}
