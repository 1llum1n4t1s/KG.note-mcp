import { decodeHTML } from "entities";

const REFERENCE_PATTERN = /&(?:#(?:\d+|x[\da-f]+)|[a-z\d]+);?/gi;
const NOT_TEXT_PATTERN = /^[\p{Cc}\p{Noncharacter_Code_Point}]$/u;
/** Control characters that HTML keeps: tab and line breaks, and those of old encodings. */
const KEPT_CONTROL_PATTERN = /^[\t\n\f\r\x80-\x9f]$/;

/**
 * Replaces the character references of an HTML text by their characters.
 *
 * A reference to a control character or a noncharacter is dropped, so that no text makes one of the noncharacters that
 * stand for something else during a conversion.
 */
export function decodeReferences(html: string): string {
  return html.replace(REFERENCE_PATTERN, (reference) => {
    const text = decodeHTML(reference);
    return NOT_TEXT_PATTERN.test(text) && !KEPT_CONTROL_PATTERN.test(text) ? "" : text;
  });
}

/** Writes `&`, `<` and `>` as character references, which is all that a text outside a tag needs. */
export function escapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
