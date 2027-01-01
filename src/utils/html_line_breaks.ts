import { mapOutsidePlaceholders } from "./converted_blocks.ts";
import { ANY_BLOCK_TAG, LINE_BREAK_TAG, MEDIA_TAG_START, replaceTags } from "./html_structure.ts";
import { toOneLine } from "./markdown_text.ts";
import { UNICODE_SPACE_CLASS } from "./whitespace.ts";

/** A space, tab or line break, also as a character reference. The names of references are case-sensitive. */
const SPACE_REFERENCE =
  "&#(?:0*(?:9|10|13|32)(?![0-9])|[xX]0*(?:9|[aAdD]|20)(?![0-9a-fA-F]));?|(?-i:&(?:Tab|NewLine);)";
const SPACES = `(?:[ \\t\\r\\n]+|${SPACE_REFERENCE})`;
const LINE_BREAK = "[\\r\\n]|&#(?:0*1[03](?![0-9])|[xX]0*[aAdD](?![0-9a-fA-F]));?|&NewLine;";
/** A tag that is neither the end of a line nor shown itself. */
const INLINE_TAG = `(?!${ANY_BLOCK_TAG}|${LINE_BREAK_TAG}|${MEDIA_TAG_START})</?[a-z][^<>]*>`;

const LINE_BREAK_PATTERN = new RegExp(LINE_BREAK);
const LINE_BREAKS_PATTERN = new RegExp(LINE_BREAK, "g");
const SPACES_PATTERN = new RegExp(`${SPACES}+`, "gi");
const INLINE_TAG_PATTERN = new RegExp(INLINE_TAG, "gi");
/** The whitespace between two characters or ends of a line, with the inline tags in it. */
const GAP_PATTERN = new RegExp(
  `(?<start>^|${ANY_BLOCK_TAG}|${LINE_BREAK_TAG})?(?<gap>(?:${SPACES}|${INLINE_TAG})+)(?=(?<end>$|${ANY_BLOCK_TAG}|${LINE_BREAK_TAG})?)`,
  "gi",
);
const URL_ATTRIBUTE_PATTERN = new RegExp(`(?<=${UNICODE_SPACE_CLASS})(?:href|src|data-src)="[^"]*"`, "gi");
const TEXT_ATTRIBUTE_PATTERN = new RegExp(`(?<=${UNICODE_SPACE_CLASS})(?:alt|title)="[^"]*"`, "gi");

/** Returns a tag on one line. A URL has no line breaks in HTML either. */
function joinTagLines(tag: string): string {
  return toOneLine(
    tag
      .replace(URL_ATTRIBUTE_PATTERN, (attribute) => attribute.replace(LINE_BREAKS_PATTERN, ""))
      .replace(TEXT_ATTRIBUTE_PATTERN, (attribute) =>
        attribute.replace(SPACES_PATTERN, (spaces) => (LINE_BREAK_PATTERN.test(spaces) ? " " : spaces)),
      ),
  );
}

function joinTextLines(html: string): string {
  return html.replace(GAP_PATTERN, (match: string, ...others: unknown[]) => {
    const { start, gap = "", end } = others.at(-1) as Record<string, string | undefined>;
    const spaces = gap.split(INLINE_TAG_PATTERN);
    if (!spaces.some((text) => LINE_BREAK_PATTERN.test(text))) return match;
    const tags = gap.match(INLINE_TAG_PATTERN) ?? [];
    // At an end of a line the space is outside the inline tags, where it is dropped
    const inside = end === undefined ? spaces.findIndex((text) => text !== "") : tags.length;
    const position = start === undefined ? inside : 0;
    return `${start ?? ""}${tags.slice(0, position).join("")} ${tags.slice(position).join("")}`;
  });
}

/**
 * Returns HTML whose only line breaks are the `<br>` tags and those around the placeholders of converted blocks.
 *
 * A line break in the text of HTML is a space, but in Markdown it is a `<br>`, ends a heading or starts a block. So
 * whitespace with a line break in it is one space, over the inline tags between it too. Other whitespace is unchanged.
 *
 * @param html HTML without code blocks and comments, `<` and `>` in the attributes as character references
 */
export function joinSourceLines(html: string): string {
  return mapOutsidePlaceholders(replaceTags(html, joinTagLines), joinTextLines);
}
