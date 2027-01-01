const SHORT_ESCAPES: Readonly<Record<string, string>> = { "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function escapeCharacter(character: string): string {
  const code = character.codePointAt(0) ?? 0;
  const digits = code.toString(16);
  if (code <= 0xff) return `\\x${digits.padStart(2, "0")}`;
  return code <= 0xffff ? `\\u${digits.padStart(4, "0")}` : `\\U${digits.padStart(8, "0")}`;
}

/**
 * Returns a text as a quoted literal, for a call shown in a message.
 *
 * Characters that are not visible are escaped, so that the reader sees what the text holds.
 */
export function quoted(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = text
    .replace(/(?! )[\\\p{C}\p{Z}]/gu, (character) => SHORT_ESCAPES[character] ?? escapeCharacter(character))
    .replaceAll(quote, `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}
