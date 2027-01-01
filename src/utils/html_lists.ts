import { ErrorCode, NoteAPIError } from "../errors.ts";
import { decodeReferences } from "./character_references.ts";
import { codePointLength, firstCodePoints } from "./code_points.ts";
import type { ConvertedBlocks } from "./converted_blocks.ts";
import { type FoundElement, findElements, IMAGE_TAG, splitPieces } from "./html_structure.ts";
import { attributesOf } from "./html_tags.ts";
import {
  convertOutsideLists,
  INNER_THEMATIC_BREAK,
  inlineToEscapedMarkdown,
  keepInnerBlocks,
} from "./html_text_blocks.ts";
import { LIST_ITEM, THEMATIC_BREAK_PATTERN } from "./inline_markdown.ts";
import { stripSpace, trim, trimEnd, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const LONE_IMAGE_PATTERN = new RegExp(`^${IMAGE_TAG}$`, "i");
const LIST_OPENING_TAG_PATTERN = new RegExp(`<(?:ul|ol)(?:${UNICODE_SPACE_CLASS}|>)`, "gi");
/** A newline before a line that is not empty. */
const LINE_START_PATTERN = /\n(?!\n)/g;
/** CommonMark reads a number of up to nine digits. */
const LIST_NUMBER_PATTERN = /^[0-9]{1,9}$/;
const MAX_LIST_NUMBER = 999_999_999;
/** Characters of the remaining list in a conversion error. */
const ERROR_FRAGMENT_LENGTH = 200;
/** How the Markdown of the blocks starts that are no image, embed or attachment. */
const TEXT_BLOCK_STARTS = ["```", ">", "#", INNER_THEMATIC_BREAK, "[TOC]"] as const;

/**
 * The usual marker of a list, and the one for a list right after a list with the usual one: CommonMark continues a list
 * over a blank line unless its bullet or the delimiter of its numbers changes (Issue #331).
 */
const BULLETS = ["-", "*"] as const;
const NUMBER_DELIMITERS = [".", ")"] as const;

type ListSymbol = (typeof BULLETS | typeof NUMBER_DELIMITERS)[number];

interface FoundList extends FoundElement {
  readonly isOrdered: boolean;
}

/** The Markdown of a paragraph, block placeholder or nested list of a list item. */
interface ItemPiece {
  readonly markdown: string;
  readonly kind: "paragraph" | "list" | "textBlock" | "figure";
  /** A paragraph `markdownToHtml` makes a figure in a loose list. */
  readonly isLoneImage?: boolean;
  /** A list that starts with a number other than 1: CommonMark does not let it end a paragraph. */
  readonly needsBlankLine?: boolean;
}

/** Returns the lists in no other list, in document order. An `<ol>` inside a `<ul>` belongs to it (Issue #467). */
function findLists(html: string): FoundList[] {
  const found = [
    ...findElements(html, "ul").map((list) => ({ ...list, isOrdered: false })),
    ...findElements(html, "ol").map((list) => ({ ...list, isOrdered: true })),
  ].sort((a, b) => a.start - b.start);
  const outermost: FoundList[] = [];
  for (const list of found) {
    const previous = outermost.at(-1);
    if (previous === undefined || list.start >= previous.end) outermost.push(list);
  }
  return outermost;
}

/**
 * Returns the number of a list's first item, 1 for one that Markdown cannot write.
 *
 * `markdownToHtml` writes it in `start`, note.com's editor in `data-start`.
 */
function firstNumber(html: string, list: FoundList): number {
  if (!list.isOrdered) return 1;
  const attributes = attributesOf(html.slice(list.start, html.indexOf(">", list.start)));
  const number = attributes.get("start") ?? attributes.get("data-start") ?? "";
  return LIST_NUMBER_PATTERN.test(number) ? Number(number) : 1;
}

/** Returns the marker of a list, given that of the list right before it, null if something else is before it. */
function chooseSymbol(isOrdered: boolean, previous: ListSymbol | null): ListSymbol {
  const [usual, other] = isOrdered ? NUMBER_DELIMITERS : BULLETS;
  return previous === usual ? other : usual;
}

/** Returns the paragraphs and blocks of a part of a list item that has no list. */
function textPieces(html: string, blocks: ConvertedBlocks): ItemPiece[] {
  return splitPieces(html).flatMap((piece): ItemPiece[] => {
    const block = blocks.markdownOf(piece);
    if (block !== null) {
      const isText = TEXT_BLOCK_STARTS.some((start) => block.startsWith(start));
      return [{ markdown: piece, kind: isText ? "textBlock" : "figure" }];
    }
    const markdown = inlineToEscapedMarkdown(piece, LIST_ITEM);
    // note.com may store the text without a <p> (<li>text<p></p>, Issue #295), so an empty paragraph is not the text
    if (markdown === "") return [];
    return [{ markdown, kind: "paragraph", isLoneImage: LONE_IMAGE_PATTERN.test(trim(piece)) }];
  });
}

/** Returns the paragraphs, blocks and nested lists of a list item, in document order. */
function itemPieces(html: string, blocks: ConvertedBlocks): ItemPiece[] {
  const pieces: ItemPiece[] = [];
  let previousSymbol: ListSymbol | null = null;
  let position = 0;
  for (const list of findLists(html)) {
    const text = textPieces(html.slice(position, list.start), blocks);
    if (text.length > 0) previousSymbol = null;
    const symbol = chooseSymbol(list.isOrdered, previousSymbol);
    const first = firstNumber(html, list);
    const markdown = trimEnd(convertList(list, symbol, first, blocks));
    pieces.push(...text, { markdown, kind: "list", needsBlankLine: first !== 1 });
    if (markdown !== "") previousSymbol = symbol;
    position = list.end;
  }
  return [...pieces, ...textPieces(html.slice(position), blocks)];
}

/** Joins the content of a list item; without blank lines where they can be left out, if the list is tight. */
function joinPieces(pieces: readonly ItemPiece[], isTight: boolean): string {
  let content = "";
  let previous: ItemPiece | undefined;
  for (const piece of pieces) {
    if (previous !== undefined && content !== "") {
      // An attachment's line of HTML ends at a blank line only
      const canFollow =
        previous.kind !== "figure" &&
        piece.needsBlankLine !== true &&
        (piece.kind === "list" || (isTight && piece.kind === "textBlock"));
      content += canFollow ? "\n" : "\n\n";
    }
    content += piece.markdown;
    previous = piece;
  }
  return trimEnd(content);
}

/**
 * Converts a list with the lists in it.
 *
 * An item's later lines, paragraphs and nested lists are indented to the column of its content, the width of its
 * marker: 2 for "- ", 3 for "1. ", 4 for "10. ". Indented by 2 for every marker, they left an ordered item (Issue #415).
 *
 * `markdownToHtml` makes a paragraph of an image or embed URL alone a figure in a loose list only, so a list with such a
 * figure is written with blank lines between its items, and one with a lone image that is no figure without blank lines
 * where possible (Issue #467).
 */
function convertList(list: FoundElement, symbol: ListSymbol, first: number, blocks: ConvertedBlocks): string {
  const items = findElements(list.content, "li").map(({ content }) => itemPieces(content, blocks));
  const isLoose = items.flat().some((piece) => piece.kind === "figure");
  const isTight = !isLoose && items.flat().some((piece) => piece.isLoneImage === true);
  const lines: string[] = [];
  for (const pieces of items) {
    const text = joinPieces(pieces, isTight);
    if (text === "") continue;
    const number = Math.min(first + lines.length, MAX_LIST_NUMBER);
    const marker = symbol === "." || symbol === ")" ? `${number}${symbol} ` : `${symbol} `;
    const [firstLine = ""] = text.split("\n", 1);
    // "**" is no block on its own, but "* **" is a thematic break (Issue #331)
    const backslash = THEMATIC_BREAK_PATTERN.test(marker + decodeReferences(firstLine)) ? "\\" : "";
    lines.push(marker + backslash + text.replace(LINE_START_PATTERN, `\n${" ".repeat(marker.length)}`));
  }
  return `${lines.join(isLoose ? "\n\n" : "\n")}\n`;
}

function countLists(html: string): number {
  return html.match(LIST_OPENING_TAG_PATTERN)?.length ?? 0;
}

/** Makes the error of a part of the HTML that cannot be converted. */
export function conversionError(problem: string, html: string, index: number): NoteAPIError {
  const position = codePointLength(html.slice(0, index));
  const fragment = firstCodePoints(html.slice(index), ERROR_FRAGMENT_LENGTH);
  return new NoteAPIError({
    code: ErrorCode.CONVERSION_FAILED,
    message: `${problem}（位置 ${position}）: ${fragment}`,
    details: { position, fragment },
  });
}

/**
 * Converts all lists of an HTML text, whose other blocks are converted later.
 *
 * @throws NoteAPIError CONVERSION_FAILED if lists are left that the conversion cannot reduce. There is no limit on their
 *   number, which silently dropped the later ones (Issue #282).
 */
export function convertLists(html: string, blocks: ConvertedBlocks): string {
  let result = html;
  // The last list with any item, and where its Markdown ends
  let previousSymbol: ListSymbol | null = null;
  let previousEnd = 0;
  for (;;) {
    const [list] = findLists(result);
    if (list === undefined) return result;
    const before = countLists(result);
    // Converted rather than compared with "": an empty paragraph between two lists is dropped later, which makes them
    // adjacent (Issue #331)
    const isAdjacent = trim(convertOutsideLists(result.slice(previousEnd, list.start), blocks)) === "";
    const symbol = chooseSymbol(list.isOrdered, isAdjacent ? previousSymbol : null);
    const content = keepInnerBlocks(list.content, blocks);
    // Without the blank line the next block is read as a lazy continuation of the last item (Issue #328)
    const markdown = `\n\n${convertList({ ...list, content }, symbol, firstNumber(result, list), blocks)}\n`;
    result = result.slice(0, list.start) + markdown + result.slice(list.end);
    if (stripSpace(markdown) !== "") {
      previousSymbol = symbol;
      previousEnd = list.start + markdown.length;
    }
    if (countLists(result) >= before) {
      throw conversionError("リストの変換が進みません", result, Math.max(result.search(LIST_OPENING_TAG_PATTERN), 0));
    }
  }
}
