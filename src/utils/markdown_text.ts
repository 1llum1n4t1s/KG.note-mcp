import { DROPPED_CLASS } from "./whitespace.ts";

const D = DROPPED_CLASS;

/** Matches a formula of note.com, `$${` to `}$$`, over line breaks too. */
export const MATH_PATTERN = /\$\$\{.*?\}\$\$/s;

/** The size note.com's editor gives an image at first. */
export const NOTE_IMAGE_SIZE = { width: 620, height: 457 } as const;

const LINE_BREAK_IN_MATH_PATTERN = /(?:(?<![ \t])[ \t]+)?\n[ \t]*/g;

const LINE_BREAKS_PATTERN = new RegExp(`(?<!${D})${D}*[\\r\\n]${D}*`, "g");

/** Returns a text for a place of one line: line breaks, with the spaces around them, are one space. */
export function toOneLine(text: string): string {
  return text.replace(LINE_BREAKS_PATTERN, " ");
}

/** Puts a backslash before every ASCII punctuation character, so that Markdown reads the text as it is. */
export function escapeAll(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

/**
 * Returns the text that is sent to note.com for a whole formula.
 *
 * Only `\*` loses its backslash: the documents told to write it where `*` was read as italic. A line break is a space,
 * as in a code span.
 */
export function mathText(notation: string): string {
  return notation
    .replace(/\\([\s\S])/g, (pair, character) => (character === "*" ? "*" : pair))
    .replace(LINE_BREAK_IN_MATH_PATTERN, " ");
}
