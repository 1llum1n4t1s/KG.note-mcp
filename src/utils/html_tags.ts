import { UNICODE_SPACE_CLASS } from "./whitespace.ts";

/**
 * Regex source that matches where a tag name ends. Unlike `\b` it does not match before a letter that is not ASCII;
 * the regex needs the flag `u`.
 */
export const NAME_END = "(?![\\p{L}\\p{N}_])";

const QUOTE_TAG_PATTERN = new RegExp(`(</?blockquote${NAME_END}[^>]*>)`, "iu");

/** A part of an HTML text: a `<blockquote>` tag, or what is between two of them. */
export interface QuotePart {
  readonly text: string;
  readonly kind: "opening" | "closing" | "content";
}

/** Splits an HTML text at its `<blockquote>` tags, which are parts too. */
export function splitAtQuoteTags(html: string): QuotePart[] {
  return html.split(QUOTE_TAG_PATTERN).map((text, index) => {
    if (index % 2 === 0) return { text, kind: "content" };
    return { text, kind: text.startsWith("</") ? "closing" : "opening" };
  });
}

const ATTRIBUTE_PATTERN = new RegExp(`${UNICODE_SPACE_CLASS}([a-z-]+)="([^"]*)"`, "gi");

/** Returns the attributes of a tag by their names in lower case, their values as HTML text. */
export function attributesOf(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(ATTRIBUTE_PATTERN)].map(([, name = "", value = ""]) => [name.toLowerCase(), value]));
}
