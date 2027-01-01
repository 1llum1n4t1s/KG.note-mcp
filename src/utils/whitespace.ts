const DROPPED = " \\t\\r\\n";

/**
 * Regex character class of the whitespace the Markdown and HTML conversions may drop around text (Issue #454).
 *
 * Space, tab and newline only: `\s` and `String.trim` also match the full-width space that indents a Japanese
 * paragraph, the no-break space and others, which are part of the text.
 */
export const DROPPED_CLASS = `[${DROPPED}]`;

/** Regex character class of every Unicode whitespace character, which unlike JavaScript's `\s` leaves out U+FEFF. */
export const UNICODE_SPACE_CLASS =
  "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";

const DROPPED_START = new RegExp(`^${DROPPED_CLASS}+`);
const SPACE_START = new RegExp(`^${UNICODE_SPACE_CLASS}+`);

function withoutEnd(text: string, space: RegExp): string {
  let end = text.length;
  while (end > 0 && space.test(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

const ONE_DROPPED = new RegExp(DROPPED_CLASS);
const ONE_SPACE = new RegExp(UNICODE_SPACE_CLASS);

/** Drops spaces, tabs and newlines from both ends. */
export function trim(text: string): string {
  return trimEnd(text.replace(DROPPED_START, ""));
}

/** Drops spaces, tabs and newlines from the end. */
export function trimEnd(text: string): string {
  return withoutEnd(text, ONE_DROPPED);
}

/** Drops every Unicode whitespace character from both ends. */
export function stripSpace(text: string): string {
  return stripSpaceEnd(text.replace(SPACE_START, ""));
}

/** Drops every Unicode whitespace character from the end. */
export function stripSpaceEnd(text: string): string {
  return withoutEnd(text, ONE_SPACE);
}
