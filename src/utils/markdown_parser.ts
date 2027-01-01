import MarkdownIt, {
  type Env,
  type MarkdownIt as MarkdownParser,
  type StateBlock,
  type StateCore,
  type StateInline,
  type Token,
} from "markdown-it";
import { getEmbedService } from "../api/embed_urls.ts";
import { ErrorCode, NoteAPIError } from "../errors.ts";
import { readEmphasis, readStrikethrough } from "./cjk_emphasis.ts";
import { splitAtQuoteTags } from "./html_tags.ts";
import { markdownUtils, standardInlineRule } from "./markdown_standard.ts";
import { escapeAll, mathText } from "./markdown_text.ts";
import { stripSpace } from "./whitespace.ts";

const TOC_LINE = "[TOC]";
const TOC_TOKEN_TYPE = "table_of_contents";
const TOC_ELEMENT = "<table-of-contents></table-of-contents>\n";
/** A centered line also matches the pattern of a right-aligned one, so it comes first. */
const ALIGNED_LINE_PATTERNS = [
  [/^->([^\n]+)<-$/, "center"],
  [/^->([^\n]+)$/, "right"],
  [/^<-([^\n]+)$/, "left"],
] as const;
const JAPANESE_STOCK_PATTERN = /^\^(\p{Nd}{4,5})$/u;
const US_STOCK_PATTERN = /^\$([A-Z]+)$/;
const URL_START_PATTERN = /^https?:\/\//;

/** Type of the token that stands for an embed. Its attribute `data-src` is the URL. */
export const EMBED_TOKEN_TYPE = "embed";
/** The `<br>` note.com's editor sends for Enter and Shift+Enter alike (Issue #335). */
export const LINE_BREAK = "<br>";

/** The blocks that a notation or embed line ends, as a thematic break does. */
const TERMINATING = ["paragraph", "reference", "blockquote", "list"];

/**
 * The level at which nested content is refused; a list adds two levels, a quote one.
 *
 * markdown-it drops the content at its own limit without a word (Issue #475), so that limit is above this one.
 */
const MAX_NESTING_LEVEL = 100;
const ERROR_FRAGMENT_LENGTH = 50;

const envsWithToc = new WeakSet<Env>();

/** Returns a source line that starts at column 0, which is not indented nor in a list item or quote, else null. */
function columnZeroLine(state: StateBlock, line: number): string | null {
  const start = (state.bMarks[line] ?? 0) + (state.tShift[line] ?? 0);
  return start > 0 && state.src.charAt(start - 1) !== "\n" ? null : state.src.slice(start, state.eMarks[line]);
}

function pushParagraph(state: StateBlock, line: number, content: string, style?: string): void {
  state.line = line + 1;
  const opening = state.push("paragraph_open", "p", 1);
  opening.map = [line, state.line];
  if (style !== undefined) opening.attrSet("style", style);
  const inline = state.push("inline", "", 0);
  inline.content = content;
  inline.map = [line, state.line];
  inline.children = [];
  state.push("paragraph_close", "p", -1);
}

function alignedText(line: string): { content: string; alignment: string } | null {
  for (const [pattern, alignment] of ALIGNED_LINE_PATTERNS) {
    const content = pattern.exec(line)?.[1];
    if (content !== undefined) return { content, alignment };
  }
  return null;
}

/** Reads a `[TOC]` or aligned line (Issue #330, #40). Only the first `[TOC]` becomes a table of contents. */
function readNotation(state: StateBlock, startLine: number, _endLine: number, silent: boolean): boolean {
  const line = columnZeroLine(state, startLine);
  if (line === null) return false;
  if (line === TOC_LINE) {
    if (silent) return true;
    state.line = startLine + 1;
    if (!envsWithToc.has(state.env)) {
      envsWithToc.add(state.env);
      state.push(TOC_TOKEN_TYPE, "", 0).map = [startLine, state.line];
    }
    return true;
  }
  const aligned = alignedText(line);
  if (aligned === null) return false;
  if (!silent) pushParagraph(state, startLine, aligned.content, `text-align: ${aligned.alignment}`);
  return true;
}

/** Returns the URL to embed for a line of a stock code (`^5243`, `$GOOG`) or a URL, else null. */
function embedUrlOfLine(line: string): string | null {
  const japanese = JAPANESE_STOCK_PATTERN.exec(line);
  if (japanese) return `https://money.note.com/companies/${japanese[1]}`;
  const us = US_STOCK_PATTERN.exec(line);
  if (us) return `https://money.note.com/us-companies/${us[1]}`;
  if (!URL_START_PATTERN.test(line)) return null;
  const url = markdownUtils.unescapeAll(line);
  return getEmbedService(url) === null ? null : url;
}

/** Tells whether a line written at column 0 is read as a table of contents, an aligned line or an embed. */
export function isNotationLine(line: string): boolean {
  return line === TOC_LINE || alignedText(line) !== null || embedUrlOfLine(line) !== null;
}

/**
 * Reads a line of a stock code or URL as a paragraph of the URL alone, which `embedParagraphs` turns into an embed
 * (Issue #216, #333). The URL is escaped there, so that `__init__` in it is not read as bold.
 */
function readEmbedLine(state: StateBlock, startLine: number, _endLine: number, silent: boolean): boolean {
  const line = columnZeroLine(state, startLine);
  const url = line === null ? null : embedUrlOfLine(line);
  if (url === null) return false;
  if (!silent) pushParagraph(state, startLine, escapeAll(url));
  return true;
}

/** Matches nothing, and throws for a block nested too deeply instead of dropping it (Issue #475). */
function refuseDeepNesting(state: StateBlock, startLine: number): boolean {
  if (state.level < MAX_NESTING_LEVEL) return false;
  const line = Array.from(stripSpace(state.getLines(startLine, startLine + 1, 0, false)));
  throw new NoteAPIError({
    code: ErrorCode.CONVERSION_FAILED,
    message:
      "リストや引用の入れ子が深すぎるため変換できません" +
      `（リストだけなら ${Math.floor((MAX_NESTING_LEVEL - 1) / 2)} 階層、引用だけなら ${MAX_NESTING_LEVEL - 1} 階層まで）。` +
      `${startLine + 1} 行目: ${line.slice(-ERROR_FRAGMENT_LENGTH).join("")}`,
    details: { line: startLine + 1, max_nesting_level: MAX_NESTING_LEVEL },
  });
}

/** Reads a formula as text, with no escapes or formatting in it. */
function readMath(state: StateInline, silent: boolean): boolean {
  if (!state.src.startsWith("$${", state.pos)) return false;
  const end = state.src.indexOf("}$$", state.pos + 3) + 3;
  if (end < 3 || end > state.posMax) return false;
  if (!silent) state.pending += mathText(state.src.slice(state.pos, end));
  state.pos = end;
  return true;
}

const readStandardCodeSpan = standardInlineRule("backticks");

/**
 * Reads a code span as text with its backticks (Issue #489).
 *
 * note.com's editor has no inline code and keeps the backticks typed, while its stylesheet shows `<code>` as a block
 * of its own. Not a render rule, because the token no longer has the spaces next to the backticks.
 */
function readCodeSpan(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  if (!readStandardCodeSpan(state, silent)) return false;
  const token = state.tokens.at(-1);
  if (token?.type === "code_inline") {
    token.type = "text";
    token.tag = "";
    token.markup = "";
    token.content = state.src.slice(start, state.pos).replaceAll("\n", " ");
  }
  return true;
}

/** A paragraph of a list of tokens. */
export interface TopLevelParagraph {
  readonly opening: Token;
  readonly children: readonly Token[];
}

/**
 * Replaces paragraphs that are neither aligned nor in a list or quote.
 *
 * @param replacementOf Returns the token to put in place of a paragraph, null to leave it
 */
export function replaceParagraphs(
  tokens: Token[],
  replacementOf: (paragraph: TopLevelParagraph) => Token | null,
): Token[] {
  const replaced: Token[] = [];
  for (let position = 0; position < tokens.length; position++) {
    const token = tokens[position];
    if (token === undefined) break;
    const isCandidate = token.type === "paragraph_open" && token.level === 0 && !token.attrs?.length;
    const children = tokens[position + 1]?.children ?? [];
    const replacement = isCandidate ? replacementOf({ opening: token, children }) : null;
    replaced.push(replacement ?? token);
    if (replacement !== null) position += 2;
  }
  return replaced;
}

function tokensInRawQuotes(tokens: readonly Token[]): Set<Token> {
  const inside = new Set<Token>();
  let depth = 0;
  for (const token of tokens) {
    if (token.type === "html_block") {
      for (const { kind } of splitAtQuoteTags(token.content)) {
        if (kind !== "content") depth += kind === "opening" ? 1 : -1;
      }
    }
    if (depth !== 0) inside.add(token);
  }
  return inside;
}

function embedUrlOfParagraph(children: readonly Token[]): string | null {
  if (children.some((child) => child.type !== "text")) return null;
  const url = stripSpace(children.map((child) => child.content).join(""));
  return getEmbedService(url) === null ? null : url;
}

/**
 * Turns a paragraph of a URL alone into an embed, except between `<blockquote>` tags written as HTML (Issue #336).
 *
 * Decided on the tokens, because a list item and an HTML block cannot be told apart in the HTML (Issue #262).
 */
function embedParagraphs(state: StateCore): void {
  const inRawQuotes = tokensInRawQuotes(state.tokens);
  state.tokens = replaceParagraphs(state.tokens, ({ opening, children }) => {
    const url = inRawQuotes.has(opening) ? null : embedUrlOfParagraph(children);
    if (url === null) return null;
    const embed = new state.Token(EMBED_TOKEN_TYPE, "figure", 0);
    embed.attrSet("data-src", url);
    embed.map = opening.map;
    embed.block = true;
    return embed;
  });
}

/**
 * Creates the CommonMark parser with note.com's rules: strikethrough, line breaks as `<br>`, code spans and formulas as
 * text, `[TOC]` and alignment lines, and embeds.
 *
 * An embed is rendered without the random key of its figure, so that two renderings can be compared.
 */
export function createMarkdownParser(): MarkdownParser {
  const parser = new MarkdownIt("commonmark", { maxNesting: MAX_NESTING_LEVEL + 2 }).enable("strikethrough");

  const block = parser.block.ruler;
  block.before("code", "refuse_deep_nesting", refuseDeepNesting);
  block.before("lheading", "block_notation", readNotation, { alt: TERMINATING });
  block.before("lheading", "block_embed", readEmbedLine, { alt: TERMINATING });

  const inline = parser.inline.ruler;
  inline.at("backticks", readCodeSpan);
  inline.at("emphasis", readEmphasis);
  inline.at("strikethrough", readStrikethrough);
  inline.before("escape", "math", readMath);

  parser.core.ruler.after("text_join", "embed_paragraphs", embedParagraphs);
  parser.renderer.rules.softbreak = () => LINE_BREAK;
  parser.renderer.rules.hardbreak = () => LINE_BREAK;
  parser.renderer.rules[TOC_TOKEN_TYPE] = () => TOC_ELEMENT;
  return parser;
}
