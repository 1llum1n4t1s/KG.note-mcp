import { decodeReferences } from "./character_references.ts";
import { hasContent, LINE_BREAK_TAG } from "./html_structure.ts";
import { type FormattingTag, type InlineElement, type InlineNode, parseInlineHtml } from "./inline_html.ts";
import { createMarkdownParser, isNotationLine, LINE_BREAK } from "./markdown_parser.ts";
import { escapeAll, MATH_PATTERN, mathText } from "./markdown_text.ts";
import { DROPPED_CLASS, trim, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const D = DROPPED_CLASS;
const S = UNICODE_SPACE_CLASS;

const LINE_BREAK_PATTERN = new RegExp(`(?:(?<!${D})${D}+)?${LINE_BREAK_TAG}${D}*`, "i");
/**
 * A line of one tag and whitespace, the full-width space too, is read as an HTML block, so the first space is written
 * as a character reference (Issue #454). Control characters have no reference.
 */
const LONE_LINE_BREAK_PATTERN = new RegExp(`^(${LINE_BREAK})((?!\\p{Cc})${S})(?=${S}*$)`, "u");
const DELIMITERS: Readonly<Record<FormattingTag, string>> = { strong: "**", em: "*", s: "~~" };
/** `***a***` is read as bold inside italic, so italic that is all of a bold text needs the other delimiter. */
const EM_IN_STRONG_DELIMITER = "_";
const BLOCK_INDENT_PATTERN = new RegExp(`^${D}+`);
const ASCII_PUNCTUATION_PATTERN = /^[!-/:-@[-`{-~]$/;
const TEXT_PIECE_PATTERN = /[A-Za-z0-9]+|./gsu;
const FORMULA_PATTERN = new RegExp(MATH_PATTERN, "gs");
/** A citation that is a link and nothing else. */
const CITATION_LINK_PATTERN = new RegExp(`^<a${S}+href="([^"]+)"[^>]*>([^<]+)</a>$`, "i");
const CITATION_DASH = "— ";
/** A quote line starting so, after a line break, is read as the citation. */
const CITATION_LINE_PATTERN = new RegExp(`^—${S}`);
/** `markdownToHtml` looks for the citation after `<br>` only. */
const LINE_BREAK_BEFORE_DASH = "<br />";
/**
 * Above this number of choices a block is divided and the parts are decided first; deciding each symbol by reading the
 * whole block takes time that grows with the square of its length.
 */
const MAX_CHOICES_AT_ONCE = 32;

/** Matches a Markdown line that is a thematic break. */
export const THEMATIC_BREAK_PATTERN = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})\n?$/;
/**
 * Starts of a Markdown line that CommonMark reads as a block; a line of text starting so gets a backslash before its
 * first character (Issue #415). `<-` is the left alignment notation, no HTML block.
 */
const BLOCK_START_PATTERNS: readonly RegExp[] = [
  /^[-+*](?:[ \t]|\n?$)/,
  /^>/,
  /^#{1,6}(?:[ \t]|\n?$)/,
  THEMATIC_BREAK_PATTERN,
  /^(?:=+|-+)[ \t]*\n?$/,
  /^(?:`{3,}|~{3,})/,
  /^<[/!?a-zA-Z]/,
  /^\[[^\]]+\]:/,
];
/** An ordered list marker; escaped by a backslash before its delimiter. */
const ORDERED_MARKER_PATTERN = /^\p{Nd}{1,9}(?=[.)](?:[ \t]|\n?$))/u;
/** `\h` is no escape, so a URL gets its backslash before the colon. */
const URL_SCHEME_PATTERN = /^https?(?=:\/\/)/;

/**
 * Where inline content stands in the Markdown.
 *
 * To see how the parser reads the content there, the block is written as prefix + content + suffix. A later line has the
 * prefix too, unless the block is one line: a line break in its text is then read as the end of the block.
 */
export interface InlineContext {
  readonly prefix: string;
  readonly suffix?: string;
  /** The block is one line, so a line break stays `<br>`. */
  readonly isSingleLine?: boolean;
  /** A line starting with a dash may be read as the citation. */
  readonly inQuote?: boolean;
}

/** The only context whose lines start at column 0, where `markdownToHtml` reads its line notations. */
export const PARAGRAPH: InlineContext = { prefix: "" };
/** A list item's content is read as a quote's is: no line notations. */
export const LIST_ITEM: InlineContext = { prefix: "> " };
export const QUOTE: InlineContext = { prefix: "> ", inQuote: true };
export const HEADING: InlineContext = { prefix: "## ", isSingleLine: true };
export const CENTERED: InlineContext = { prefix: "->", suffix: "<-", isSingleLine: true };
export const RIGHT_ALIGNED: InlineContext = { prefix: "->", isSingleLine: true };
export const LEFT_ALIGNED: InlineContext = { prefix: "<-", isSingleLine: true };
/** A citation with no paragraph of the quote before it. */
const CITATION_ONLY: InlineContext = { prefix: "> q\n> ", isSingleLine: true };
const IMAGE: InlineContext = { prefix: "", isSingleLine: true };

const parser = createMarkdownParser();

/**
 * Escapes a line of text whose Markdown would be read as a block (Issue #415).
 *
 * The line notations of `markdownToHtml` are escaped only at column 0: in a list item or quote they are no notations,
 * and a backslash there would only make the Markdown harder to read and edit.
 */
function escapeBlockStart(line: string, atColumnZero: boolean): string {
  if (ORDERED_MARKER_PATTERN.test(line)) return line.replace(ORDERED_MARKER_PATTERN, "$&\\");
  const isNotation = atColumnZero && isNotationLine(line);
  if (isNotation && URL_SCHEME_PATTERN.test(line)) return line.replace(URL_SCHEME_PATTERN, "$&\\");
  return isNotation || BLOCK_START_PATTERNS.some((pattern) => pattern.test(line)) ? `\\${line}` : line;
}

/** Returns the code span holding a text, with a fence longer than any backticks in it. */
function codeSpan(text: string): string {
  const runs = new Set(text.match(/`+/g)?.map((run) => run.length));
  let length = 1;
  while (runs.has(length)) length++;
  const fence = "`".repeat(length);
  // One space on each side is dropped again when the text is read
  const isPadded = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" "));
  const padding = isPadded ? " " : "";
  return fence + padding + text + padding + fence;
}

/** What a choice between a plain and a safe form is about, in the order they are decided. */
const CHOICE_KINDS = ["lineBreak", "element", "symbol"] as const;

type ChoiceKind = (typeof CHOICE_KINDS)[number];

/** A piece of the Markdown, which has one form only if it has no choice. */
interface Part {
  readonly plain: string;
  readonly safe: string;
  readonly choice: number | null;
  readonly isText: boolean;
}

/** A choice shared by the parts from first to last: the two delimiters of an element. */
interface Choice {
  readonly kind: ChoiceKind;
  readonly first: number;
  last: number;
}

/** The numbers of the choices written plainly. */
type PlainChoices = ReadonlySet<number>;

/**
 * The Markdown of one block, each symbol and element of which is written plainly or safely.
 *
 * Whether a symbol is read as formatting depends on the whole block, so the rules are not copied here: every candidate
 * is read by the parser of `markdownToHtml`. The safe forms (a backslash before every ASCII punctuation character,
 * formatting as HTML tags) tell how the block has to be read, and each part is written plainly where the block is still
 * read that way.
 */
class Block {
  readonly #context: InlineContext;
  readonly #parts: Part[] = [];
  readonly #choices: Choice[] = [];
  #isInCitation = false;

  constructor(context: InlineContext) {
    this.#context = context;
  }

  #newChoice(kind: ChoiceKind): number {
    this.#choices.push({ kind, first: this.#parts.length, last: this.#parts.length });
    return this.#choices.length - 1;
  }

  #add(plain: string, safe: string, choice: number, isText = false): void {
    this.#parts.push({ plain, safe, choice, isText });
    const shared = this.#choices[choice];
    if (shared !== undefined) shared.last = this.#parts.length - 1;
  }

  /** Adds Markdown with one form only. */
  addFixed(markdown: string, isText = false): void {
    this.#parts.push({ plain: markdown, safe: markdown, choice: null, isText });
  }

  /**
   * Adds text. A formula that `markdownToHtml` would change is added symbol by symbol.
   *
   * The block does not start with whitespace, which would make it a code block.
   */
  addText(content: string): void {
    const text = this.#parts.length === 0 ? content.replace(BLOCK_INDENT_PATTERN, "") : content;
    let position = 0;
    for (const { 0: formula, index } of text.matchAll(FORMULA_PATTERN)) {
      if (mathText(formula) !== formula) continue;
      this.#addSymbols(text.slice(position, index));
      this.#add(formula, escapeAll(formula), this.#newChoice("element"), true);
      position = index + formula.length;
    }
    this.#addSymbols(text.slice(position));
  }

  #addSymbols(text: string): void {
    for (const piece of text.match(TEXT_PIECE_PATTERN) ?? []) {
      if (ASCII_PUNCTUATION_PATTERN.test(piece)) this.#add(piece, `\\${piece}`, this.#newChoice("symbol"), true);
      else this.addFixed(piece, true);
    }
  }

  /** Adds the URL of a link or image, as it is or in angle brackets. */
  addDestination(url: string): void {
    this.#add(url, `<${url.replace(/[\\<>&]/g, "\\$&")}>`, this.#newChoice("element"));
  }

  /** Adds an image; all values are plain text, and Markdown reads no formula in the title. */
  addImage(alt: string, url: string, title: string): void {
    this.addFixed("![");
    this.addText(alt);
    this.addFixed("](");
    this.addDestination(url);
    if (title !== "") {
      this.addFixed(' "');
      this.#addSymbols(title);
      this.addFixed('"');
    }
    this.addFixed(")");
  }

  /**
   * Adds the citation line, after what the block already holds.
   *
   * A citation that is a link is written as the "text (URL)" `markdownToHtml` turns into the link. It reads the URL as
   * text, so its symbols are escaped like the text's.
   */
  addCitation(figcaption: string): void {
    this.#isInCitation = true;
    if (this.#parts.length > 0) this.addFixed("\n");
    this.addFixed(CITATION_DASH);
    const [, url, text] = CITATION_LINK_PATTERN.exec(figcaption) ?? [];
    if (url === undefined || text === undefined) this.addNodes(parseInlineHtml(normalizeLineBreaks(figcaption)));
    else this.addText(`${decodeReferences(text)} (${decodeReferences(url)})`);
  }

  /** Adds text and elements in order. */
  addNodes(nodes: readonly InlineNode[], parent?: InlineElement): void {
    for (const [index, node] of nodes.entries()) {
      if (typeof node === "string") this.addText(node);
      else if (node.tag === "br") this.#addLineBreak(nodes[index + 1]);
      else if (node.tag === "img") this.addImage(node.alt, node.url, node.title);
      else if (node.tag === "a") this.#addLink(node);
      else if (node.tag === "code") this.#addCode(node);
      else this.#addFormatting(node, node.tag, parent);
    }
  }

  #addLineBreak(following: InlineNode | undefined): void {
    const isDashLine = typeof following === "string" && CITATION_LINE_PATTERN.test(following);
    if (this.#isInCitation || this.#context.isSingleLine) this.addFixed(LINE_BREAK);
    else if (this.#context.inQuote && isDashLine) this.addFixed(LINE_BREAK_BEFORE_DASH);
    else this.#add("\n", LINE_BREAK, this.#newChoice("lineBreak"));
  }

  #addLink(link: InlineElement): void {
    this.addFixed("[");
    this.addNodes(link.children, link);
    this.addFixed("](");
    this.addDestination(link.url);
    this.addFixed(")");
  }

  /** Adds code. `markdownToHtml` writes a code span as text, so its safe form is that text (Issue #489). */
  #addCode(code: InlineElement): void {
    const [text, ...others] = code.children;
    if (typeof text === "string" && others.length === 0) {
      const span = codeSpan(text);
      this.#add(span, escapeAll(span), this.#newChoice("element"));
      return;
    }
    this.addFixed("<code>");
    this.addNodes(code.children, code);
    this.addFixed("</code>");
  }

  #addFormatting(element: InlineElement, tag: FormattingTag, parent: InlineElement | undefined): void {
    if (element.children.length === 0) {
      this.addFixed(`<${tag}></${tag}>`);
      return;
    }
    const isAllOfStrong = tag === "em" && parent?.tag === "strong" && parent.children.length === 1;
    const delimiter = isAllOfStrong ? EM_IN_STRONG_DELIMITER : DELIMITERS[tag];
    const choice = this.#newChoice("element");
    this.#add(delimiter, `<${tag}>`, choice);
    this.addNodes(element.children, element);
    this.#add(delimiter, `</${tag}>`, choice);
  }

  /** Returns the Markdown of each part from start to end. */
  #formsOf(plain: PlainChoices, start = 0, end = this.#parts.length): string[] {
    return this.#parts
      .slice(start, end)
      .map((part) => (part.choice !== null && plain.has(part.choice) ? part.plain : part.safe));
  }

  /** Returns the Markdown of the whole block, with its lines of text that would be read as blocks escaped. */
  #writeBlock(plain: PlainChoices): string {
    const forms = this.#formsOf(plain);
    if (this.#context.isSingleLine) return forms.join("");
    // A line that starts with a tag standing for formatting, not for text, is not escaped
    let current = { text: "", startsWithTag: false };
    const lines = [current];
    for (const [index, form] of forms.entries()) {
      const isText = this.#parts[index]?.isText === true;
      if (form === "\n") {
        current = { text: "", startsWithTag: false };
        lines.push(current);
        continue;
      }
      if (current.text === "") current.startsWithTag = form.startsWith("<") && !isText;
      current.text += form;
    }
    return lines
      .map(({ text, startsWithTag }, index) => {
        // Later lines continue the paragraph, which such an HTML block cannot interrupt
        const line = index > 0 ? text : text.replace(LONE_LINE_BREAK_PATTERN, referToSpace);
        return startsWithTag ? line : escapeBlockStart(line, this.#context === PARAGRAPH);
      })
      .join("\n");
  }

  #renderBlock(markdown: string): string {
    const { prefix, suffix = "", isSingleLine = false } = this.#context;
    const lines = isSingleLine ? markdown : markdown.replaceAll("\n", `\n${prefix}`);
    return parser.render(prefix + lines + suffix);
  }

  /** Returns the Markdown of the block, which the parser reads as it reads the safe forms. */
  toMarkdown(): string {
    const plain = this.#choose(
      0,
      this.#parts.length,
      (choices) => this.#writeBlock(choices),
      (markdown) => this.#renderBlock(markdown),
    );
    if (this.#choices.length <= MAX_CHOICES_AT_ONCE) this.#addUnneeded(plain);
    return this.#writeBlock(plain);
  }

  /** Adds the choices that a choice decided after them made plain too. Not for a long block, for the time it takes. */
  #addUnneeded(plain: Set<number>): void {
    const expected = this.#renderBlock(this.#writeBlock(new Set()));
    let isChanged = true;
    while (isChanged) {
      isChanged = false;
      for (const choice of this.#choices.keys()) {
        if (plain.has(choice)) continue;
        plain.add(choice);
        if (this.#renderBlock(this.#writeBlock(plain)) === expected) isChanged = true;
        else plain.delete(choice);
      }
    }
  }

  /**
   * Returns the choices between start and end that can be plain without changing how the parts are read.
   *
   * A form is accepted only after the parser has read it, so the accepted set is right whatever the order is; the order
   * only decides which of two symbols stays plain. The later one does: `a\*b*c`.
   */
  #choose(
    start: number,
    end: number,
    write: (plain: PlainChoices) => string,
    read: (markdown: string) => string,
  ): Set<number> {
    const inside = [...this.#choices.entries()].flatMap(([number, { first, last }]) =>
      start <= first && last < end ? number : [],
    );
    if (inside.length === 0) return new Set();
    const expected = read(write(new Set()));
    if (read(write(new Set(inside))) === expected) return new Set(inside);

    const candidates = this.#candidates(start, end, inside);
    const accepted = new Set<number>();

    /** Accepts what can be of the group, and tells whether it was all of it. */
    function accept(group: readonly number[], isRejected = false): boolean {
      if (group.length === 0) return true;
      if (!isRejected && read(write(new Set([...accepted, ...group]))) === expected) {
        for (const number of group) accepted.add(number);
        return true;
      }
      if (group.length > 1) {
        const half = Math.floor(group.length / 2);
        // With the later half accepted, the earlier half is the rest of the rejected group and need not be read again
        const isLaterAccepted = accept(group.slice(half));
        accept(group.slice(0, half), isLaterAccepted);
      }
      return false;
    }

    for (const kind of CHOICE_KINDS) accept(candidates.filter((number) => this.#choices[number]?.kind === kind));
    return accepted;
  }

  /**
   * Returns the choices that may be plain. A part of a long block is read without its surroundings here, so what it
   * accepts is only a candidate for the whole.
   */
  #candidates(start: number, end: number, inside: readonly number[]): readonly number[] {
    if (inside.length <= MAX_CHOICES_AT_ONCE) return inside;
    const middle = this.#findDivision(start, end);
    const decided = this.#choosePart(start, middle).union(this.#choosePart(middle, end));
    return inside.filter((number) => {
      const choice = this.#choices[number];
      const isCrossing = choice !== undefined && choice.first < middle && middle <= choice.last;
      return isCrossing || decided.has(number);
    });
  }

  #choosePart(start: number, end: number): Set<number> {
    return this.#choose(
      start,
      end,
      (plain) => this.#formsOf(plain, start, end).join(""),
      // Inline parsing would accept the blank line of two line breaks, which ends the block
      (markdown) => (markdown.includes("\n\n") ? "" : parser.renderInline(markdown)),
    );
  }

  /**
   * Returns where to divide a long block: near its middle, and not next to a symbol or inside an ASCII word when there
   * is another place, as `_` in snake_case is read by the letters around it.
   */
  #findDivision(start: number, end: number): number {
    const center = Math.floor((start + end) / 2);
    // A quiet place near an end would not shorten the block
    const quarter = Math.floor((end - start) / 4);
    const isGood = (place: number): boolean =>
      start + quarter <= place && place < end - quarter && this.#isQuiet(place - 1) && this.#isQuiet(place);
    for (let distance = 0; distance <= end - start; distance++) {
      if (isGood(center - distance)) return center - distance;
      if (isGood(center + distance)) return center + distance;
    }
    return center;
  }

  #isQuiet(index: number): boolean {
    const part = this.#parts[index];
    return part?.isText === true && part.choice === null;
  }
}

function referToSpace(_: string, tag: string, space: string): string {
  return `${tag}&#${space.charCodeAt(0)};`;
}

/**
 * Trims each line, and drops line breaks that are all there is.
 *
 * note.com's editor writes an empty paragraph as `<p><br></p>`, which has no Markdown. Any other line break is kept
 * (Issue #450).
 */
function normalizeLineBreaks(html: string): string {
  const lines = html.split(LINE_BREAK_PATTERN).map(trim);
  return lines.length === 1 || lines.some(hasContent) ? lines.join(LINE_BREAK) : "";
}

/**
 * Converts the inline HTML of one block to Markdown that `markdownToHtml` converts back to the same HTML.
 *
 * @param html What is inside the block's tag
 * @returns The Markdown with character references decoded and without the context's prefix and suffix, empty for a
 *   block without content
 * @throws NoteAPIError CONVERSION_FAILED for formatting tags nested too deeply
 */
export function inlineToMarkdown(html: string, context: InlineContext): string {
  const block = new Block(context);
  block.addNodes(parseInlineHtml(normalizeLineBreaks(html)));
  return block.toMarkdown();
}

/**
 * Converts the last paragraph of a quote together with the citation line after it.
 *
 * They are one paragraph in the Markdown, so a symbol of one could pair with a symbol of the other if they were
 * converted apart.
 *
 * @param html What is inside the paragraph's tag, empty if the quote does not end with a paragraph
 * @param figcaption The HTML inside the quote's figcaption
 */
export function citedParagraphToMarkdown(html: string, figcaption: string): string {
  const nodes = parseInlineHtml(normalizeLineBreaks(html));
  const block = new Block(nodes.length > 0 ? QUOTE : CITATION_ONLY);
  block.addNodes(nodes);
  block.addCitation(figcaption);
  return block.toMarkdown();
}

/** Converts an image to Markdown, inside a link if its URL is given; all values are plain text. */
export function imageToMarkdown(alt: string, url: string, caption: string, link: string | null): string {
  const block = new Block(IMAGE);
  if (link !== null) block.addFixed("[");
  block.addImage(alt, url, caption);
  if (link !== null) {
    block.addFixed("](");
    block.addDestination(link);
    block.addFixed(")");
  }
  return block.toMarkdown();
}
