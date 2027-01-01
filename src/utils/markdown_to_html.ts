import type { MarkdownIt, Renderer, StateCore, Token } from "markdown-it";
import { generateEmbedHtml, hasDedicatedPattern } from "../api/embed_urls.ts";
import { decodeReferences } from "./character_references.ts";
import { NAME_END, splitAtQuoteTags } from "./html_tags.ts";
import { createMarkdownParser, EMBED_TOKEN_TYPE, LINE_BREAK, replaceParagraphs } from "./markdown_parser.ts";
import { markdownUtils } from "./markdown_standard.ts";
import { escapeAll, NOTE_IMAGE_SIZE } from "./markdown_text.ts";
import { DROPPED_CLASS, stripSpace, trim, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const LINKED_IMAGE_TOKEN_TYPE = "linked_image";

/** Stands for a line break of the Markdown source until the citation is extracted, which may hold a `<br>`. */
const SOURCE_LINE_BREAK = "<br source-line>";
/** Starts a citation that is a paragraph of its own, until it is extracted. */
const CITATION_START = "<br citation>";
/** The tokens of the blocks that end without a blank line before the citation. */
const BLOCKS_BEFORE_CITATION: ReadonlySet<string> = new Set(["fence", "code_block", "heading_close", "hr"]);

const S = UNICODE_SPACE_CLASS;
/** The same characters, for a class that has others too. */
const SPACES = UNICODE_SPACE_CLASS.slice(1, -1);

/** The tags note.com identifies. It gives `<li>` and `<blockquote>` no name. */
const IDENTIFIED_TAG_PATTERN = new RegExp(`<(p|h[1-6]|ul|ol|code|hr|div|span|table-of-contents)(${S}[^>]*)?>`, "giu");
const CODE_BLOCK_PATTERN = /<pre[^>]*>(.*?)<\/pre>/gisu;
const LANGUAGE_CLASS_PATTERN = /<code[^>]*class="language-[^"]*"[^>]*>/g;
const IMAGE_PARAGRAPH_PATTERN = new RegExp(
  `<p>${S}*<img${S}+src="([^"]+)"${S}+alt="([^"]*)"(?:${S}+title="([^"]*)")?${S}*/?${S}*>${S}*</p>`,
  "giu",
);
/** The start of a list item up to its first block tag, unless it is a paragraph already (Issue #272, #296). */
const ITEM_CONTENT_PATTERN = new RegExp(
  `(<li[^>]*>)(?!${DROPPED_CLASS}*<p[${SPACES}>])` +
    `([^<]*(?:<(?!/?(?:ul|ol|li|p|pre|blockquote|figure|div|table|hr|h[1-6])${NAME_END})[^<]*)*)`,
  "giu",
);
const HEADING_TAG_PATTERN = new RegExp(`<(/?)h([1-6])${NAME_END}`, "giu");
/** note.com keeps only h2 and h3, and drops other headings with their text (Issue #296). */
const NOTE_HEADING_LEVELS: Readonly<Record<string, string>> = { 1: "2", 4: "3", 5: "3", 6: "3" };
const FIGURE_TAG_PATTERN = new RegExp(`<(/?)figure[${SPACES}>]`, "giu");

/** The last paragraph of a quote, also when it ends a list or quote inside the quote. */
const LAST_PARAGRAPH_PATTERN = new RegExp(
  `<p(?:${S}[^>]*)?>((?:(?!</?p[${SPACES}>]).)*)</p>(?:${S}*</[a-z]+>)*${S}*$`,
  "disu",
);
/** The last line of a quote when it starts with a dash and whitespace, the full-width space too (Issue #454). */
const CITATION_PATTERN = new RegExp(`(?:${SOURCE_LINE_BREAK}|${CITATION_START}|<br>)—${S}+?(.+)$`, "isu");
const CITATION_SOURCE_PATTERN = new RegExp(`(?:\\n|<br>)—${S}+?([^\\n]+)$`, "diu");
/** A citation with a URL, `text (URL)`. A full-width space before the separating space is part of the text. */
const CITATION_URL_PATTERN = new RegExp(
  `^([^\\n]+?)(?:${DROPPED_CLASS}+|(?:(?!${DROPPED_CLASS})${S})+)\\(([^${SPACES}]+)\\)(${S}*)$`,
  "d",
);

/** A paragraph that is a citation alone. */
const CITATION_ALONE_PATTERN = new RegExp(`^—${S}+?[^\\n]+$`);

/** A paragraph of a URL alone, except at the start of a tight list item. */
const URL_PARAGRAPH_PATTERN = new RegExp(
  `(?<!<li>)<p${S}+name="[^"]+"${S}+id="[^"]+">${S}*(https?://[^<${SPACES}]+)${S}*</p>`,
  "giu",
);
const NEWLINE_IN_TEXT_PATTERN = new RegExp(`(?<=[^>${SPACES}])\\n(?=[^<${SPACES}])`, "g");
/** A tag, whose quoted attribute values may hold ">". */
const WHOLE_TAG_PATTERN = /<\/?[a-zA-Z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/g;

function newId(): string {
  const id = crypto.randomUUID();
  return `name="${id}" id="${id}"`;
}

/** Tells whether the URL of a citation may be a link, by the check of Markdown links. */
function isLinkUrl(url: string): boolean {
  return !url.includes("<") && converter.validateLink(converter.normalizeLink(url));
}

/** Splits the citation from the HTML inside a quote; it is HTML too, empty if the quote has none. */
function extractCitation(quote: string): { quote: string; citation: string } {
  const paragraph = LAST_PARAGRAPH_PATTERN.exec(quote);
  const [contentStart, contentEnd] = paragraph?.indices?.[1] ?? [0, 0];
  const content = paragraph?.[1] ?? "";
  const lastLine = Math.max(content.lastIndexOf(SOURCE_LINE_BREAK), 0);
  const match = CITATION_PATTERN.exec(content.slice(lastLine));
  const text = trim(match?.[1] ?? "");
  if (match === null || text === "") return { quote, citation: "" };

  const isParagraph = content.startsWith(CITATION_START);
  const withoutCitation = isParagraph
    ? quote.slice(0, paragraph?.index) + quote.slice(contentEnd + "</p>".length)
    : quote.slice(0, contentStart + lastLine + match.index) + quote.slice(contentEnd);
  const [, name, url, after] = CITATION_URL_PATTERN.exec(text) ?? [];
  if (name === undefined || url === undefined || !isLinkUrl(decodeReferences(url))) {
    return { quote: withoutCitation, citation: text };
  }
  return { quote: withoutCitation, citation: `<a href="${url}">${trim(name)}</a>${after}` };
}

/** Puts the text at the start of list items into paragraphs, as note.com's editor does. */
function wrapItemContent(html: string): string {
  return html.replace(ITEM_CONTENT_PATTERN, (match, opening: string, content: string) => {
    const text = trim(content);
    return text === "" ? match : `${opening}<p>${text}</p>`;
  });
}

function mapHeadingLevels(html: string): string {
  return html.replace(
    HEADING_TAG_PATTERN,
    (_, slash: string, level: string) => `<${slash}h${NOTE_HEADING_LEVELS[level] ?? level}`,
  );
}

function wrapInFigure(content: string): string {
  const id = newId();
  const { quote, citation } = extractCitation(content);
  return `<figure ${id}><blockquote>${quote}</blockquote><figcaption>${citation}</figcaption></figure>`;
}

/**
 * Puts each outermost quote into a `<figure>` with its citation, without which note.com drops the `<br>` of a quote.
 *
 * A nested quote stays as it is (Issue #409), and so does a quote inside a `<figure>` written as HTML, which would get
 * another one each time the article is saved (Issue #475).
 */
function wrapQuotes(html: string): string {
  const parts: string[] = [];
  let quoteParts: string[] = [];
  let depth = 0;
  let figureDepth = 0;
  for (const { text, kind } of splitAtQuoteTags(html)) {
    if (kind === "closing" && depth > 0) {
      depth--;
      if (depth === 0) {
        parts.push(figureDepth > 0 ? quoteParts.join("") + text : wrapInFigure(quoteParts.slice(1).join("")));
        quoteParts = [];
        continue;
      }
    } else if (kind === "opening") {
      depth++;
    } else if (kind === "content" && depth === 0) {
      for (const [, slash] of text.matchAll(FIGURE_TAG_PATTERN)) {
        figureDepth = slash === "" ? figureDepth + 1 : Math.max(figureDepth - 1, 0);
      }
    }
    (depth > 0 ? quoteParts : parts).push(text);
  }
  return parts.concat(quoteParts).join("");
}

function addIds(html: string): string {
  return html.replace(IDENTIFIED_TAG_PATTERN, (match, name: string, attributes = "") =>
    attributes.includes('name="') ? match : `<${name} ${newId()}${attributes}>`,
  );
}

interface ImageHtml {
  readonly src: string;
  readonly alt: string;
  readonly caption: string;
  readonly href?: string;
}

/** Builds the `<figure>` of an image from HTML text, a link around it if it has an `href` (Issue #460). */
function imageFigure({ src, alt, caption, href }: ImageHtml): string {
  const { width, height } = NOTE_IMAGE_SIZE;
  const image =
    `<img src="${src}" alt="${alt}" width="${width}" height="${height}" ` +
    'contenteditable="false" draggable="false">';
  const content = href === undefined ? image : `<a href="${href}" target="_blank" rel="noopener">${image}</a>`;
  return `<figure ${newId()}>${content}<figcaption>${caption}</figcaption></figure>`;
}

function convertImages(html: string): string {
  return html.replace(IMAGE_PARAGRAPH_PATTERN, (_, src: string, alt: string, caption = "") =>
    imageFigure({ src, alt, caption }),
  );
}

/**
 * Embeds the URLs of the dedicated services that are still paragraphs: those in list items and HTML blocks.
 *
 * Not in a quote, where note.com removes an embed when it shows the article (Issue #336).
 */
function embedRemainingUrls(html: string): string {
  let depth = 0;
  return splitAtQuoteTags(html)
    .map(({ text, kind }) => {
      if (kind !== "content") depth += kind === "opening" ? 1 : -1;
      if (kind !== "content" || depth !== 0) return text;
      return text.replace(URL_PARAGRAPH_PATTERN, (match, urlHtml: string) => {
        const url = decodeReferences(urlHtml);
        return hasDedicatedPattern(url) ? generateEmbedHtml(url) : match;
      });
    })
    .join("");
}

/** Removes the newlines outside code blocks; one between two words or two attributes is a space (Issue #475). */
function removeNewlines(html: string): string {
  return html
    .replace(WHOLE_TAG_PATTERN, (tag) => tag.replaceAll("\n", " "))
    .replace(NEWLINE_IN_TEXT_PATTERN, " ")
    .replaceAll("\n", "");
}

function convertCodeBlocks(html: string): string {
  const parts: string[] = [];
  let position = 0;
  for (const { 0: match, 1: content = "", index } of html.matchAll(CODE_BLOCK_PATTERN)) {
    const code = content.replace(LANGUAGE_CLASS_PATTERN, "<code>");
    parts.push(removeNewlines(html.slice(position, index)), `<pre ${newId()} class="codeBlock">${code}</pre>`);
    position = index + match.length;
  }
  return parts.join("") + removeNewlines(html.slice(position));
}

/** Turns a paragraph of a linked image alone into an image that is a link (Issue #460). */
function replaceLinkedImages(state: StateCore): void {
  state.tokens = replaceParagraphs(state.tokens, ({ opening, children }) => {
    const content = children.filter((child) => child.type !== "text" || stripSpace(child.content) !== "");
    if (content.map((child) => child.type).join(" ") !== "link_open image link_close") return null;
    const token = new state.Token(LINKED_IMAGE_TOKEN_TYPE, "figure", 0);
    token.children = content.slice(0, 2);
    token.map = opening.map;
    token.block = true;
    return token;
  });
}

function attribute(token: Token | undefined, name: string): string {
  return markdownUtils.escapeHtml(String(token?.attrGet(name) ?? ""));
}

/** Returns the position of the inline token of the last paragraph of the quote that ends at a position, -1 without one. */
function lastInlineOfQuote(tokens: readonly Token[], quoteEnd: number): number {
  let position = quoteEnd;
  while (tokens[position]?.nesting === -1 && tokens[position]?.type !== "paragraph_close") position--;
  return tokens[position]?.type === "paragraph_close" ? position - 1 : -1;
}

/** Tells whether a paragraph is right after a code block, heading or rule, without a blank line. */
function followsBlock(tokens: readonly Token[], inline: number): boolean {
  const block = tokens[inline - 2];
  const map = block?.type === "heading_close" ? tokens[inline - 4]?.map : block?.map;
  return BLOCKS_BEFORE_CITATION.has(block?.type ?? "") && map?.[1] === tokens[inline]?.map?.[0];
}

/**
 * Escapes the URL of a citation, so that `_` and `*` in it are not read as formatting (Issue #475).
 *
 * A URL in angle brackets is a link already.
 */
function escapeCitationUrl(inline: Token): void {
  const lastLine = Math.max(inline.content.lastIndexOf("\n"), 0);
  const citation = CITATION_SOURCE_PATTERN.exec(inline.content.slice(lastLine));
  const target = CITATION_URL_PATTERN.exec(citation?.[1] ?? "");
  const written = target?.[2];
  if (written === undefined || written.startsWith("<")) return;
  const url = markdownUtils.unescapeAll(written);
  if (!isLinkUrl(url)) return;
  const textStart = lastLine + (citation?.indices?.[1]?.[0] ?? 0);
  const [start, end] = target?.indices?.[2] ?? [0, 0];
  inline.content = inline.content.slice(0, textStart + start) + escapeAll(url) + inline.content.slice(textStart + end);
}

/**
 * Prepares the citations of the outermost quotes, also those in list items, before their text is read.
 *
 * One right after a code block, heading or rule is a paragraph of its own. It gets the line break before it that a
 * citation after text has; after a blank line it is text of the quote.
 */
function prepareCitations(state: StateCore): void {
  let depth = 0;
  for (const [position, token] of state.tokens.entries()) {
    if (token.type === "blockquote_open") depth++;
    if (token.type !== "blockquote_close" || --depth > 0) continue;
    const index = lastInlineOfQuote(state.tokens, position);
    const inline = state.tokens[index];
    if (inline === undefined) continue;
    if (CITATION_ALONE_PATTERN.test(inline.content) && followsBlock(state.tokens, index)) {
      inline.content = `\n${inline.content}`;
    }
    escapeCitationUrl(inline);
  }
}

function createConverter(): MarkdownIt {
  const parser = createMarkdownParser();
  parser.core.ruler.after("embed_paragraphs", "linked_image_paragraphs", replaceLinkedImages);
  parser.core.ruler.before("inline", "citations", prepareCitations);
  const { rules } = parser.renderer;
  rules.softbreak = (_, index) => (index === 0 ? CITATION_START : SOURCE_LINE_BREAK);
  rules.hardbreak = () => SOURCE_LINE_BREAK;
  rules[EMBED_TOKEN_TYPE] = (tokens, index) => generateEmbedHtml(String(tokens[index]?.attrGet("data-src") ?? ""));
  rules[LINKED_IMAGE_TOKEN_TYPE] = (tokens, index, options, env, renderer: Renderer) => {
    const [link, image] = tokens[index]?.children ?? [];
    return imageFigure({
      src: attribute(image, "src"),
      alt: markdownUtils.escapeHtml(renderer.renderInlineAsText(image?.children ?? [], options, env)),
      caption: attribute(image, "title"),
      href: attribute(link, "href"),
    });
  };
  return parser;
}

const converter = createConverter();

/**
 * Converts Markdown to the HTML note.com's editor sends.
 *
 * @returns The HTML, empty for Markdown of spaces, tabs and newlines alone
 * @throws NoteAPIError CONVERSION_FAILED if lists or quotes are nested too deeply
 */
export function markdownToHtml(markdown: string): string {
  if (trim(markdown) === "") return "";
  let html = converter.render(markdown);
  html = convertImages(html);
  html = wrapItemContent(html);
  html = mapHeadingLevels(html);
  html = addIds(html);
  html = wrapQuotes(html).replaceAll(SOURCE_LINE_BREAK, LINE_BREAK).replaceAll(CITATION_START, "");
  html = embedRemainingUrls(html);
  return convertCodeBlocks(html);
}
