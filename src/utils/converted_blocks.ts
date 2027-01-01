/**
 * Two of these on each side enclose the number of a converted block in its placeholder. It is a Unicode noncharacter,
 * which `decodeReferences` never makes from a character reference.
 */
const MARK = "\ufdd0";
/**
 * One mark of the input during the conversion: two in a row are then always followed by "x", never by a number, so no
 * text is read as a placeholder. It starts and ends with the mark too, because the character beside a symbol decides
 * how the symbol is read.
 */
const ESCAPED_MARK = `${MARK}x${MARK}`;

/** Regex source of a placeholder, its number in a group if `isCaptured`. */
export function placeholderSource(isCaptured = false): string {
  return `${MARK}{2}${isCaptured ? "([0-9]+)" : "[0-9]+"}${MARK}{2}`;
}

const PLACEHOLDER_PATTERN = new RegExp(placeholderSource());
const ONLY_PLACEHOLDER_PATTERN = new RegExp(`^${placeholderSource(true)}$`);
/** With the line breaks that `add` puts around it. */
const SEPARATED_PLACEHOLDER_PATTERN = new RegExp(`\n\n${placeholderSource(true)}\n\n`, "g");
const PLACEHOLDER_SPLIT_PATTERN = new RegExp(`(\n\n${placeholderSource()}\n\n)`);
/** With the indentation and list markers before it, if any: the block is indented to sit inside the list item. */
const PLACEHOLDER_IN_LINE_PATTERN = new RegExp(
  `(?:(?<![^\\n])( *(?:[-*] |\\p{Nd}+[.)] )*))?${placeholderSource(true)}`,
  "gu",
);

/** Writes the marks of an input so that they are not read as placeholders. */
export function escapeMarks(text: string): string {
  return text.replaceAll(MARK, ESCAPED_MARK);
}

/** Undoes `escapeMarks`. */
export function restoreMarks(text: string): string {
  return text.replaceAll(ESCAPED_MARK, MARK);
}

/** Replaces the HTML before, between and after the placeholders, which keep the line breaks around them. */
export function mapOutsidePlaceholders(html: string, map: (part: string) => string): string {
  return html
    .split(PLACEHOLDER_SPLIT_PATTERN)
    .map((part, index) => (index % 2 === 0 ? map(part) : part))
    .join("");
}

/** Tells whether a placeholder is anywhere in the text. */
export function hasPlaceholder(text: string): boolean {
  return PLACEHOLDER_PATTERN.test(text);
}

/** Tells whether the text is a placeholder and nothing else. */
export function isPlaceholder(text: string): boolean {
  return ONLY_PLACEHOLDER_PATTERN.test(text);
}

interface ConvertedBlock {
  markdown: string;
  /** The HTML of a code block or table of contents, null for other blocks. */
  readonly source: string | null;
}

/**
 * The blocks converted before the text around them, for which placeholders stand in the HTML.
 *
 * Their Markdown is put back at the very end, after tags are stripped and character references decoded, so `<` and `>`
 * in code survive (Issue #295) and a figure in a list item is not escaped as the item's text (Issue #449).
 */
export class ConvertedBlocks {
  readonly #blocks: ConvertedBlock[] = [];

  /** Keeps a block, and returns its placeholder between blank lines. */
  add(markdown: string, source: string | null = null): string {
    this.#blocks.push({ markdown, source });
    return `\n\n${MARK}${MARK}${this.#blocks.length - 1}${MARK}${MARK}\n\n`;
  }

  #at(index: string | undefined): ConvertedBlock {
    const block = this.#blocks[Number(index)];
    if (block === undefined) throw new Error(`No converted block has the number ${index}`);
    return block;
  }

  /** Returns the Markdown a placeholder stands for, null if the text is not a placeholder. */
  markdownOf(text: string): string | null {
    const match = ONLY_PLACEHOLDER_PATTERN.exec(text);
    return match === null ? null : this.#at(match[1]).markdown;
  }

  /** Changes the Markdown a placeholder stands for. */
  update(placeholder: string, markdown: string): void {
    const match = ONLY_PLACEHOLDER_PATTERN.exec(placeholder);
    if (match !== null) this.#at(match[1]).markdown = markdown;
  }

  /** Replaces each placeholder, together with the blank lines around it, by HTML. */
  replacePlaceholders(html: string, replace: (source: string | null, markdown: string) => string): string {
    return html.replace(SEPARATED_PLACEHOLDER_PATTERN, (_, index: string) => {
      const { source, markdown } = this.#at(index);
      return replace(source, markdown);
    });
  }

  /**
   * Puts the blocks back in place of their placeholders.
   *
   * A block that starts a list item is indented under the item's marker, so it stays inside the item. An image in a
   * heading or aligned paragraph stands in the middle of its line.
   */
  restore(markdown: string): string {
    return markdown.replace(PLACEHOLDER_IN_LINE_PATTERN, (_, prefix: string | undefined, index: string) => {
      const start = prefix ?? "";
      return start + this.#at(index).markdown.replaceAll("\n", `\n${" ".repeat(start.length)}`);
    });
  }
}
