import { decodeReferences } from "./character_references.ts";
import { type ConvertedBlocks, hasPlaceholder, placeholderSource } from "./converted_blocks.ts";
import { attributesOf } from "./html_tags.ts";
import { toOneLine } from "./markdown_text.ts";
import { DROPPED_CLASS, trim, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const S = UNICODE_SPACE_CLASS;

/** The elements that start an HTML block in CommonMark. */
const BLOCK_NAMES: readonly string[] = [
  ..."address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div".split(
    " ",
  ),
  ..."dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html".split(" "),
  ..."iframe legend li link main menu menuitem nav noframes ol optgroup option p param search section".split(" "),
  ..."summary table tbody td tfoot th thead title tr track ul".split(" "),
];
const CONVERTED_BLOCK_NAMES: ReadonlySet<string> = new Set(
  "figcaption figure h1 h2 h3 h4 h5 h6 hr li ol p ul".split(" "),
);

/** Regex source of the attributes of a tag; a quoted value may hold `>`. */
export const ATTRIBUTES = '(?:[^>"]|"[^"]*")*';
/** Regex source of a tag of any block. */
export const ANY_BLOCK_TAG = `</?(?:${BLOCK_NAMES.join("|")})(?=${S}|[/>])[^>]*>`;
const UNCONVERTED_NAMES = BLOCK_NAMES.filter((name) => !CONVERTED_BLOCK_NAMES.has(name)).join("|");
/** Regex source of a tag of a block that has no Markdown of its own. */
const BLOCK_TAG = `</?(?:${UNCONVERTED_NAMES})(?=${S}|[/>])[^>]*>`;
const BLOCK_TAGS_PATTERN = new RegExp(`(?:(?:${BLOCK_TAG}|</?p(?=${S}|>)[^>]*>)${DROPPED_CLASS}*)+`, "gi");

/** Regex source of a `<br>` tag. */
export const LINE_BREAK_TAG = `<br(?:${S}[^>]*|/)?>`;
const LINE_BREAK_TAGS_PATTERN = new RegExp(LINE_BREAK_TAG, "gi");

/** Regex source of the start of an element that holds something other than its text. */
export const MEDIA_TAG_START = `<(?:img|iframe|video|audio|object|embed|svg|canvas)(?=${S}|[/>])`;
/** Regex source of an `<img>` tag. */
export const IMAGE_TAG = `<img(?=${S}|[/>])${ATTRIBUTES}>`;
const IMAGE_TAG_PATTERN = new RegExp(IMAGE_TAG, "i");
/** A real tag: `<` in a text is a character reference, and the alignment notations `<-` and `->` stay (Issue #295). */
const TAG_PATTERN = /<\/?[a-zA-Z][^>]*>/g;

const HEADING_ELEMENT_PATTERN = new RegExp(
  `(?<open><(?<name>h[1-6])(?:${S}[^>]*)?>)(?<content>.*?)(?<close></\\k<name>>)`,
  "gis",
);
const INLINE_TAG_PATTERN = new RegExp(
  `<(?<close>/?)(?<name>a|code|del|em|s|strike|strong)(?<attributes>(?:${S}[^>]*)?)>`,
  "gi",
);
const LINK_TAG = `<a(?=${S})[^>]*${S}href=`;
const LINK_TAG_PATTERN = new RegExp(LINK_TAG, "i");
const NESTED_LINK_PATTERN = new RegExp(`${LINK_TAG}[^>]*>([^<]*(?:<(?!/?a(?:${S}|>))[^<]*)*)(?=${LINK_TAG})`, "gi");
const LINKED_BLOCK_PATTERN = new RegExp(
  `<a(?=${S})[^>]*${S}href="([^"]+)"[^>]*>${S}*(${placeholderSource()})${S}*</a>`,
  "gi",
);
/**
 * The ends of the paragraphs inside a list item or quote, and the placeholders of converted blocks between them, which
 * are kept.
 */
const PIECE_SPLIT_PATTERN = new RegExp(
  `</?(?:h[1-6]|li|ol|p|ul)(?=${S}|[/>])[^>]*>|${BLOCK_TAG}|(${placeholderSource()})`,
  "i",
);
/** The tags that are not part of a line of text, and the placeholders. */
const BLOCK_SPLIT_PATTERN = new RegExp(`(${ANY_BLOCK_TAG}|${placeholderSource()})`, "i");
/** The tags that end a paragraph; the text in `<p>` and headings is converted with them. */
const PARAGRAPH_END_PATTERN = new RegExp(`^<(/?)(p|h[1-6]|hr|li|ol|ul)(?=${S}|[/>])`, "i");
const NO_TEXT_NAMES: ReadonlySet<string> = new Set(["hr", "li", "ol", "ul"]);
/** The tags that tell whether a heading ends before the next heading or list. */
const HEADING_PART_TAG_PATTERN = new RegExp(`<(?<close>/?)(?<name>h[1-6]|ol|ul)(?=${S}|[/>])[^>]*>`, "gi");

/** Drops all tags. */
export function withoutTags(html: string): string {
  return html.replace(TAG_PATTERN, "");
}

/** Returns the text in the HTML as one line, with a space for the line breaks. */
export function textInOneLine(html: string): string {
  return trim(toOneLine(decodeReferences(withoutTags(html.replace(LINE_BREAK_TAGS_PATTERN, "\n")))));
}

/** Replaces each tag. */
export function replaceTags(html: string, replace: (tag: string) => string): string {
  return html.replace(TAG_PATTERN, (tag) => replace(tag));
}

/** Tells whether an image or anything but tags, spaces, tabs and newlines is in the HTML. */
export function hasContent(html: string): boolean {
  return IMAGE_TAG_PATTERN.test(html) || trim(decodeReferences(withoutTags(html))) !== "";
}

/** Returns the paragraphs and placeholders of a list item or quote in order. */
export function splitPieces(html: string): string[] {
  return html.split(PIECE_SPLIT_PATTERN).filter((piece) => piece !== undefined && trim(piece) !== "");
}

/**
 * Returns the HTML of one line of Markdown, with a space for the tags of `<p>`, `<div>`, `<td>` and so on in it.
 *
 * Content with a converted block, such as code, cannot be one line and is unchanged.
 */
export function joinBlocks(html: string): string {
  if (hasPlaceholder(html)) return html;
  const joined = html.replace(BLOCK_TAGS_PATTERN, " ");
  return joined === html ? html : trim(joined);
}

/** A tag in one of the parts of a split HTML text. */
interface PlacedTag {
  readonly part: number;
  readonly start: number;
  readonly end: number;
  readonly html: string;
}

interface OpeningTag extends PlacedTag {
  readonly name: string;
  readonly attributes: string;
}

/** An inline element that holds blocks, and the numbers of the parts whose text it is put around instead. */
interface SpreadElement {
  readonly opening: PlacedTag;
  readonly closing: PlacedTag;
  readonly targets: ReadonlySet<number>;
}

function comparePlaces(a: PlacedTag, b: PlacedTag): number {
  return a.part - b.part || a.start - b.start;
}

/** Returns the inline elements that start and end in different parts. */
function findSpreadElements(parts: readonly string[]): SpreadElement[] {
  const opened: OpeningTag[] = [];
  const spread: SpreadElement[] = [];
  const linked = new Set<number>();
  for (const [part, text] of parts.entries()) {
    for (const match of text.matchAll(INLINE_TAG_PATTERN)) {
      const { close, name: writtenName = "", attributes = "" } = match.groups ?? {};
      const name = writtenName.toLowerCase();
      const [html] = match;
      const tag: PlacedTag = { part, start: match.index, end: match.index + html.length, html };
      if (close === "") {
        opened.push({ ...tag, name, attributes });
        continue;
      }
      const index = opened.findLastIndex((other) => other.name === name);
      const [opening] = index < 0 ? [] : opened.splice(index, 1);
      if (opening === undefined || opening.part === part) continue;
      if (name === "a" && !attributesOf(opening.attributes).has("href")) continue;
      const targets = new Set<number>();
      for (let number = opening.part; number <= part; number += 2) {
        let inside = parts[number] ?? "";
        if (number === part) inside = text.slice(0, tag.start);
        else if (number === opening.part) inside = inside.slice(opening.end);
        if (!hasContent(inside)) continue;
        if (name === "a" && (linked.has(number) || LINK_TAG_PATTERN.test(inside))) continue;
        targets.add(number);
      }
      if (name === "a") for (const number of targets) linked.add(number);
      spread.push({ opening, closing: tag, targets });
    }
  }
  return spread;
}

/**
 * Puts an inline element that blocks stand in around the text of each of them instead.
 *
 * `<strong><p>a</p><p>b</p></strong>` has no Markdown, and `<p><strong>a</strong></p><p><strong>b</strong></p>` has. An
 * element without its closing tag is unchanged. Markdown has no link in a link: a link ends at the next one in the same
 * text, as in a browser, and leaves out the other blocks with a link in them.
 */
function spreadInlineElements(html: string): string {
  const parts = html
    .split(BLOCK_SPLIT_PATTERN)
    .map((part) =>
      part.replace(NESTED_LINK_PATTERN, (link, content: string) => (hasContent(content) ? `${link}</a>` : content)),
    );
  const before = new Map<number, string>();
  const after = new Map<number, string>();
  const unused: PlacedTag[] = [];
  const spread = findSpreadElements(parts).sort((a, b) => comparePlaces(a.opening, b.opening));
  for (const { opening, closing, targets } of spread) {
    unused.push(...[opening, closing].filter((tag) => !targets.has(tag.part)));
    for (const number of targets) {
      if (number !== opening.part) before.set(number, (before.get(number) ?? "") + opening.html);
      if (number !== closing.part) after.set(number, closing.html + (after.get(number) ?? ""));
    }
  }
  for (const { part, start, end } of unused.sort(comparePlaces).reverse()) {
    const text = parts[part] ?? "";
    parts[part] = text.slice(0, start) + text.slice(end);
  }
  return parts
    .map((part, number) => {
      const [opening, closing] = [before.get(number) ?? "", after.get(number) ?? ""];
      return opening === "" && closing === "" ? part : opening + trim(part) + closing;
    })
    .join("");
}

/**
 * Makes the headings that do not end before the next heading or list paragraphs: a heading that held a list would
 * convert the Markdown of the list again, and one that held a heading would join their texts.
 */
function openHeadingsAsParagraphs(html: string): string {
  const open: { start: number; end: number }[] = [];
  let heading: { name: string; start: number; end: number } | null = null;
  for (const match of html.matchAll(HEADING_PART_TAG_PATTERN)) {
    const isClosing = match.groups?.close === "/";
    const name = (match.groups?.name ?? "").toLowerCase();
    if (isClosing) {
      if (heading?.name === name) heading = null;
      continue;
    }
    if (heading !== null) open.push(heading);
    heading = name.startsWith("h") ? { name, start: match.index, end: match.index + match[0].length } : null;
  }
  if (heading !== null) open.push(heading);
  let converted = "";
  let position = 0;
  for (const { start, end } of open) {
    converted += `${html.slice(position, start)}<p>`;
    position = end;
  }
  return converted + html.slice(position);
}

/** Makes each heading one line, and lets no inline element but the link of an image hold a block. */
export function separateBlocks(html: string, blocks: ConvertedBlocks): string {
  const separated = openHeadingsAsParagraphs(html)
    .replace(LINKED_BLOCK_PATTERN, (link, href: string, placeholder: string) => {
      const markdown = blocks.markdownOf(placeholder);
      if (markdown?.startsWith("![") !== true) return link;
      blocks.update(placeholder, `[${markdown}](${decodeReferences(href)})`);
      return placeholder;
    })
    .replace(
      HEADING_ELEMENT_PATTERN,
      (_, open: string, _name: string, content: string, close: string) => open + joinBlocks(content) + close,
    );
  return spreadInlineElements(separated);
}

/**
 * Puts the text and images outside paragraphs and headings in paragraphs.
 *
 * The texts of two `<div>` are two paragraphs, and a `#` that starts one is no heading. Only the images of these
 * elements are converted (Issue #475). A paragraph without its closing tag gets one where HTML ends it.
 *
 * The text in an item of a list is put in one too, as the list may turn out not to be one.
 */
export function wrapOutsideText(html: string): string {
  let wrapped = "";
  let textElement = "";
  for (const [number, part] of html.split(BLOCK_SPLIT_PATTERN).entries()) {
    const [tag, close, writtenName = ""] = PARAGRAPH_END_PATTERN.exec(part) ?? [];
    if (tag !== undefined) {
      const name = writtenName.toLowerCase();
      const isClosing = close === "/";
      if (textElement === "p" && !(name === "p" && isClosing)) wrapped += "</p>";
      textElement = isClosing || NO_TEXT_NAMES.has(name) ? "" : name;
    } else if (number % 2 === 0 && textElement === "" && hasContent(part)) {
      wrapped += `<p>${part}</p>`;
      continue;
    }
    wrapped += part;
  }
  return textElement === "p" ? `${wrapped}</p>` : wrapped;
}

/** An element found in an HTML text. */
export interface FoundElement {
  /** What is between its tags. */
  readonly content: string;
  readonly start: number;
  readonly end: number;
}

/** Returns the elements of a name that are in no other one of the same name. */
export function findElements(html: string, name: string): FoundElement[] {
  const found: FoundElement[] = [];
  const openTag = `<${name}`;
  const closeTag = `</${name}>`;
  const openPattern = new RegExp(`${openTag}(?=${S}|[/>])`, "g");
  const nextOpening = (from: number): number => {
    openPattern.lastIndex = from;
    return openPattern.exec(html)?.index ?? -1;
  };
  let position = 0;
  while (position < html.length) {
    const start = nextOpening(position);
    const contentStart = start < 0 ? 0 : html.indexOf(">", start) + 1;
    if (contentStart === 0) break;
    let depth = 1;
    position = contentStart;
    while (depth > 0 && position < html.length) {
      const nextClose = html.indexOf(closeTag, position);
      if (nextClose < 0) break;
      const nextOpen = nextOpening(position);
      if (nextOpen >= 0 && nextOpen < nextClose) {
        depth++;
        position = nextOpen + openTag.length;
        continue;
      }
      depth--;
      position = nextClose + closeTag.length;
      if (depth === 0) found.push({ content: html.slice(contentStart, nextClose), start, end: position });
    }
  }
  return found;
}
