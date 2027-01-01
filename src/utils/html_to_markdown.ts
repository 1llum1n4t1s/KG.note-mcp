import { decodeReferences } from "./character_references.ts";
import { ConvertedBlocks, escapeMarks, restoreMarks } from "./converted_blocks.ts";
import { convertFigures } from "./html_figures.ts";
import { joinSourceLines } from "./html_line_breaks.ts";
import { convertLists } from "./html_lists.ts";
import { separateBlocks, wrapOutsideText } from "./html_structure.ts";
import { convertOutsideLists } from "./html_text_blocks.ts";
import { trim, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const S = UNICODE_SPACE_CLASS;

/** note.com's drafts keep the attributes `markdownToHtml` gives `<code>` (Issue #467). */
const CODE_BLOCK_PATTERN = new RegExp(`<pre[^>]*><code(?:${S}[^>]*)?>(.*?)</code${S}*></pre${S}*>`, "gis");
/** Some bodies on note.com have a code block without `<code>`. */
const PRE_ONLY_PATTERN = new RegExp(`<pre[^>]*>(?!<code(?:${S}|>))(.*?)</pre${S}*>`, "gis");
const MIN_FENCE_LENGTH = 3;
const TAG_OR_COMMENT_PATTERN = new RegExp(
  `<(?:!--(?:-?>|.*?--!?>)|/?[a-z](?:=${S}*(?:"[^"]*"?|'[^']*'?)|[^<>])*>?)`,
  "gis",
);
/** The start of a closing tag; what is after its name has no meaning. */
const CLOSING_TAG_NAME_PATTERN = new RegExp(`^</[a-z][a-z0-9-]*(?=${S}|[/>])`, "i");
/** The forms of a table of contents. note.com stores it as an empty custom element (Issue #295). */
const TABLE_OF_CONTENTS_PATTERNS: readonly RegExp[] = [
  /<[^>]*class="[^"]*TableOfContents[^"]*"[^>]*>.*?<\/(?:div|section|nav)>/gis,
  /<[^>]*class="[^"]*TableOfContents[^"]*"[^>]*>/gi,
  new RegExp(`<table-of-contents[^>]*>${S}*</table-of-contents>`, "gi"),
];
const BLANK_LINES_PATTERN = /\n(?:[ \t]*\n){2,}/g;

/**
 * Converts a code block to a fenced one, its text unchanged (Issue #467). The fence is longer than any backticks in the
 * code, so no line closes it.
 */
function convertCodeBlock(html: string): string {
  const code = decodeReferences(html);
  const longest = (code.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 0);
  const fence = "`".repeat(Math.max(MIN_FENCE_LENGTH, longest + 1));
  const end = code === "" || code.endsWith("\n") ? "" : "\n";
  return `${fence}\n${code}${end}${fence}`;
}

/**
 * Returns a tag with `<` and `>` in its attributes as character references, "" for a comment.
 *
 * A body may hold them as they are, and the patterns for tags would end the tag there or read another one. An unclosed
 * tag is unchanged.
 */
function cleanTag(tag: string): string {
  if (tag.startsWith("<!--")) return "";
  if (!tag.endsWith(">")) return tag;
  const closingName = CLOSING_TAG_NAME_PATTERN.exec(tag)?.[0];
  if (closingName !== undefined) return `${closingName}>`;
  return `<${tag.slice(1, -1).replaceAll("<", "&lt;").replaceAll(">", "&gt;")}>`;
}

/**
 * Converts the HTML of an article on note.com to Markdown, the reverse of `markdownToHtml`.
 *
 * @throws NoteAPIError CONVERSION_FAILED for HTML that cannot be converted without losing a part of the article
 */
export function htmlToMarkdown(html: string): string {
  if (trim(html) === "") return "";
  const blocks = new ConvertedBlocks();
  const keepCode = (source: string, code: string): string => blocks.add(convertCodeBlock(code), source);
  const source = escapeMarks(html).replace(CODE_BLOCK_PATTERN, keepCode).replace(PRE_ONLY_PATTERN, keepCode);
  let content = joinSourceLines(source.replace(TAG_OR_COMMENT_PATTERN, cleanTag));
  for (const pattern of TABLE_OF_CONTENTS_PATTERNS) {
    content = content.replace(pattern, (element) => blocks.add("[TOC]", element));
  }
  content = wrapOutsideText(separateBlocks(convertFigures(content, blocks), blocks));
  content = convertOutsideLists(convertLists(content, blocks), blocks);
  const markdown = trim(decodeReferences(content).replace(BLANK_LINES_PATTERN, "\n\n"));
  return restoreMarks(blocks.restore(markdown));
}
