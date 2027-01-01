import { escapeText } from "./character_references.ts";
import { type ConvertedBlocks, isPlaceholder } from "./converted_blocks.ts";
import { ANY_BLOCK_TAG, hasContent, joinBlocks, splitPieces, withoutTags } from "./html_structure.ts";
import {
  CENTERED,
  HEADING,
  type InlineContext,
  inlineToMarkdown,
  LEFT_ALIGNED,
  PARAGRAPH,
  RIGHT_ALIGNED,
} from "./inline_markdown.ts";
import { trim, trimEnd, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const HEADING_PATTERN = /<(h[1-6])[^>]*>(.*?)<\/\1>/gis;
const RULE_PATTERN = /<hr[^>]*>/gi;
const PARAGRAPH_PATTERN = /<p[^>]*>(.*?)<\/p>/gis;
/** A paragraph aligned by its style, which may have other properties (Issue #40). */
const ALIGNED_PARAGRAPH_PATTERN = new RegExp(
  `<p[^>]*style="[^"]*text-align:${UNICODE_SPACE_CLASS}*(center|right|left)[^"]*"[^>]*>(.*?)</p>`,
  "gis",
);
const ALIGNMENTS: ReadonlyMap<string, InlineContext> = new Map([
  ["center", CENTERED],
  ["right", RIGHT_ALIGNED],
  ["left", LEFT_ALIGNED],
]);
const IMAGE_MARKDOWN_PATTERN = /^\[?!\[/;
const UUID_ATTRIBUTE_PATTERN = new RegExp(`${UNICODE_SPACE_CLASS}(?:name|id)="[a-f0-9-]{36}"`, "gi");
const ANY_BLOCK_TAG_PATTERN = new RegExp(ANY_BLOCK_TAG, "gi");

/**
 * The Markdown of a horizontal rule in a list or quote: `- ---` would be one thematic break, and `---` after text the
 * underline of a heading.
 */
export const INNER_THEMATIC_BREAK = "___";

/** Replaces each paragraph. */
export function replaceParagraphElements(html: string, replace: (paragraph: string) => string): string {
  return html.replace(PARAGRAPH_PATTERN, (paragraph) => replace(paragraph));
}

/** Drops the generated IDs that note.com's editor gives elements. */
export function withoutUuids(html: string): string {
  return html.replace(UUID_ATTRIBUTE_PATTERN, "");
}

/** Replaces each heading, whose content is HTML. */
export function replaceHeadings(html: string, replace: (heading: string, content: string) => string): string {
  return html.replace(HEADING_PATTERN, (heading, _, content: string) => replace(heading, content));
}

function headingMarker(name: string): string {
  return "#".repeat(Number(name.slice(1)));
}

/**
 * Converts inline HTML to Markdown with `&`, `<` and `>` as character references: tags are stripped from the whole text
 * later, and references decoded last.
 */
export function inlineToEscapedMarkdown(html: string, context: InlineContext): string {
  return escapeText(inlineToMarkdown(html, context));
}

/**
 * Converts a block that is one line in Markdown. A figure or code in it stands between two such blocks.
 *
 * @param convert Returns the Markdown of a text without placeholders, "" for no block
 */
function convertOneLineBlock(html: string, convert: (text: string) => string): string {
  const pieces = splitPieces(html).filter(hasContent);
  return (pieces.length > 0 ? pieces : [""])
    .map((piece) => `\n\n${isPlaceholder(piece) ? piece : convert(piece)}\n\n`)
    .join("");
}

/** Replaces the headings and horizontal rules of a list or quote by placeholders. */
export function keepInnerBlocks(html: string, blocks: ConvertedBlocks): string {
  return html
    .replace(HEADING_PATTERN, (_, name: string, content: string) =>
      convertOneLineBlock(content, (text) =>
        blocks.add(trimEnd(`${headingMarker(name)} ${inlineToMarkdown(text, HEADING)}`)),
      ),
    )
    .replace(RULE_PATTERN, () => blocks.add(INNER_THEMATIC_BREAK));
}

/** Converts a one-line block outside lists and quotes, where an image alone in it stays in the line. */
function convertOuterOneLineBlock(html: string, blocks: ConvertedBlocks, convert: (text: string) => string): string {
  const isImage = IMAGE_MARKDOWN_PATTERN.test(blocks.markdownOf(trim(html)) ?? "");
  return isImage ? `\n\n${convert(html)}\n\n` : convertOneLineBlock(html, convert);
}

function convertAlignedParagraph(alignment: string, html: string, blocks: ConvertedBlocks): string {
  const context = ALIGNMENTS.get(alignment.toLowerCase()) ?? PARAGRAPH;
  return convertOuterOneLineBlock(joinBlocks(html), blocks, (text) => {
    const markdown = inlineToEscapedMarkdown(text, context);
    // An empty paragraph is dropped; "-><-" would be read as the text "<-"
    return markdown === "" ? "" : context.prefix + markdown + (context.suffix ?? "");
  });
}

function convertParagraph(html: string): string {
  const pieces = splitPieces(html).map((piece) =>
    isPlaceholder(piece) ? piece : inlineToEscapedMarkdown(piece, PARAGRAPH),
  );
  return `\n\n${pieces.join("\n\n")}\n\n`;
}

/**
 * Converts the headings, horizontal rules and paragraphs that are not in a list, and strips the other tags.
 *
 * Character references are left, so a tag written as text (`&lt;tag&gt;`) is kept.
 */
export function convertOutsideLists(html: string, blocks: ConvertedBlocks): string {
  const converted = html
    .replace(HEADING_PATTERN, (_, name: string, content: string) =>
      convertOuterOneLineBlock(
        content,
        blocks,
        (text) => `${headingMarker(name)} ${inlineToEscapedMarkdown(text, HEADING)}`,
      ),
    )
    .replace(RULE_PATTERN, "\n\n---\n\n")
    .replace(ALIGNED_PARAGRAPH_PATTERN, (_, alignment: string, content: string) =>
      convertAlignedParagraph(alignment, content, blocks),
    )
    .replace(PARAGRAPH_PATTERN, (_, content: string) => convertParagraph(content));
  return withoutTags(converted.replace(ANY_BLOCK_TAG_PATTERN, "\n\n"));
}
