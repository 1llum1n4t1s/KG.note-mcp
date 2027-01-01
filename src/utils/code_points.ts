/** Returns the number of code points, which note.com counts as characters, not UTF-16 units. */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _ of text) length++;
  return length;
}

/** Returns the first code points of a text without splitting a surrogate pair. */
export function firstCodePoints(text: string, limit: number): string {
  let end = 0;
  let count = 0;
  for (const character of text) {
    if (count++ === limit) break;
    end += character.length;
  }
  return text.slice(0, end);
}
