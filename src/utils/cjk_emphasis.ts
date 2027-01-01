import type { StateInline } from "markdown-it";
import { markdownUtils } from "./markdown_standard.ts";

const { isMdAsciiPunct, isPunctCharCode, isWhiteSpace } = markdownUtils;

/**
 * Characters whose East_Asian_Width is F, H or W and that are no emoji, Hangul (Unicode 17), and U+FDD0, which stands for
 * a converted block while `htmlToMarkdown` reads the text beside it.
 */
const CJK_PATTERN =
  /[\u{1100}-\u{11ff}\u{20a9}\u{2329}-\u{232a}\u{2630}-\u{2637}\u{268a}-\u{268f}\u{2e80}-\u{303e}\u{3041}-\u{3247}\u{3250}-\u{a4c6}\u{a960}-\u{a97c}\u{ac00}-\u{d7fb}\u{f900}-\u{fad9}\u{fdd0}\u{fe10}-\u{fe19}\u{fe30}-\u{fe6b}\u{ff01}-\u{ffee}\u{16fe0}-\u{1b2fb}\u{1d300}-\u{1d376}\u{1f200}\u{1f202}-\u{1f219}\u{1f21b}-\u{1f22e}\u{1f230}-\u{1f231}\u{1f237}\u{1f23b}-\u{1f248}\u{1f260}-\u{1f265}\u{20000}-\u{3fffd}]/u;
const GENERAL_USE_SELECTOR_PATTERN = /[\ufe00-\ufe0e]/;
const IDEOGRAPHIC_SELECTOR_PATTERN = /[\u{e0100}-\u{e01ef}]/u;
const FULLWIDTH_QUOTE_PATTERN = /^[‘’“”]\ufe01$/;
const SPACE_SEPARATOR_PATTERN = /\p{Zs}/u;

/** The beginning and the end of the line count as whitespace (CommonMark 6.2). */
const LINE_EDGE = " ";

interface DelimiterRun {
  readonly canOpen: boolean;
  readonly canClose: boolean;
  readonly length: number;
}

function characterBefore(text: string, position: number): string {
  if (position === 0) return LINE_EDGE;
  const code = text.codePointAt(position - 2);
  return code !== undefined && code > 0xffff ? String.fromCodePoint(code) : text.charAt(position - 1);
}

function characterAt(text: string, position: number): string {
  return String.fromCodePoint(text.codePointAt(position) ?? LINE_EDGE.charCodeAt(0));
}

function isPunctuation(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return isMdAsciiPunct(code) || isPunctCharCode(code);
}

function isSpace(character: string): boolean {
  return isWhiteSpace(character.codePointAt(0) ?? 0);
}

/** Tells whether the text before a delimiter run ends with a CJK character, with its variation selector if any. */
function isCjkBefore(previous: string, twoPrevious: string | null): boolean {
  if (twoPrevious !== null) {
    return CJK_PATTERN.test(twoPrevious) || FULLWIDTH_QUOTE_PATTERN.test(twoPrevious + previous);
  }
  return CJK_PATTERN.test(previous) || IDEOGRAPHIC_SELECTOR_PATTERN.test(previous);
}

/**
 * Scans the run of markers at a position and tells whether it can open or close.
 *
 * CommonMark does not let `**` close when it follows punctuation and precedes a letter, so `**「掴んだ」**という`
 * keeps its asterisks (Issue #263, #169). Here a run may also open or close when a CJK character is next to it, by
 * the "CommonMark CJK-friendly Amendments". Any other run is judged as CommonMark judges it.
 *
 * Ported from markdown-it-cjk-friendly 3.0.0 (https://github.com/tats-u/markdown-cjk-friendly, MIT License,
 * Copyright (c) 2024 Tatsunori Uchino).
 *
 * @param canSplitWord Whether the marker is allowed inside a word, as `*` is and `_` is not
 */
function scanDelimiters(state: StateInline, start: number, canSplitWord: boolean): DelimiterRun {
  const { src, posMax } = state;
  const marker = src.charAt(start);

  const previous = characterBefore(src, start);
  const twoPrevious = GENERAL_USE_SELECTOR_PATTERN.test(previous) ? characterBefore(src, start - 1) : null;
  const before = twoPrevious === null || SPACE_SEPARATOR_PATTERN.test(twoPrevious) ? previous : twoPrevious;

  let end = start;
  while (end < posMax && src.charAt(end) === marker) end++;
  const length = end - start;
  const after = end < posMax ? characterAt(src, end) : LINE_EDGE;

  const followsSpace = isSpace(before);
  const precedesSpace = isSpace(after);
  if (followsSpace || precedesSpace) return { canOpen: !precedesSpace, canClose: !followsSpace, length };

  const followsPunctuation = isPunctuation(before);
  const precedesPunctuation = isPunctuation(after);
  if (!canSplitWord) return { canOpen: followsPunctuation, canClose: precedesPunctuation, length };

  const isNextToCjk = CJK_PATTERN.test(after) || isCjkBefore(previous, twoPrevious);
  return {
    canOpen: followsPunctuation || isNextToCjk || !precedesPunctuation,
    canClose: precedesPunctuation || isNextToCjk || !followsPunctuation,
    length,
  };
}

function pushDelimiter(state: StateInline, content: string, run: DelimiterRun, length: number): void {
  state.push("text", "", 0).content = content;
  state.delimiters.push({
    marker: content.charCodeAt(0),
    length,
    token: state.tokens.length - 1,
    end: -1,
    open: run.canOpen,
    close: run.canClose,
  });
}

/** Reads a run of `*` or `_` as emphasis delimiters. */
export function readEmphasis(state: StateInline, silent: boolean): boolean {
  const marker = state.src.charAt(state.pos);
  if (silent || (marker !== "*" && marker !== "_")) return false;
  const run = scanDelimiters(state, state.pos, marker === "*");
  for (let count = 0; count < run.length; count++) pushDelimiter(state, marker, run, run.length);
  state.pos += run.length;
  return true;
}

/** Reads a run of `~~` as strikethrough delimiters, judged as `**` is (Issue #420). */
export function readStrikethrough(state: StateInline, silent: boolean): boolean {
  if (silent || state.src.charAt(state.pos) !== "~") return false;
  const run = scanDelimiters(state, state.pos, true);
  if (run.length < 2) return false;
  if (run.length % 2 === 1) state.push("text", "", 0).content = "~";
  for (let count = 1; count < run.length; count += 2) pushDelimiter(state, "~~", run, 0);
  state.pos += run.length;
  return true;
}
