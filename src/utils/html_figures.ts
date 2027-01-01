import { decodeReferences, escapeText } from "./character_references.ts";
import type { ConvertedBlocks } from "./converted_blocks.ts";
import { joinSourceLines } from "./html_line_breaks.ts";
import { conversionError } from "./html_lists.ts";
import {
  ATTRIBUTES,
  findElements,
  hasContent,
  IMAGE_TAG,
  joinBlocks,
  MEDIA_TAG_START,
  replaceTags,
  separateBlocks,
  splitPieces,
  textInOneLine,
} from "./html_structure.ts";
import { attributesOf } from "./html_tags.ts";
import { keepInnerBlocks, replaceHeadings, replaceParagraphElements, withoutUuids } from "./html_text_blocks.ts";
import { citedParagraphToMarkdown, imageToMarkdown, inlineToMarkdown, QUOTE } from "./inline_markdown.ts";
import { markdownUtils } from "./markdown_standard.ts";
import { NOTE_IMAGE_SIZE, toOneLine } from "./markdown_text.ts";
import { trim, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const S = UNICODE_SPACE_CLASS;

/** An opening tag has attributes, "" when it has none; a closing tag has undefined. */
const FIGURE_TAG_PATTERN = new RegExp(`<figure(?=${S}|>)(${ATTRIBUTES})>|</figure${S}*>`, "gi");
const FIGCAPTION_TAG_PATTERN = new RegExp(`<(/?)figcaption(?=${S}|>)${ATTRIBUTES}>`, "gi");
/** What the figures of a quote and of an image end with. */
const FIGCAPTION = `(?:<figcaption(?=${S}|>)${ATTRIBUTES}>(?<caption>.*?)</figcaption>${S}*)?`;
const QUOTE_CONTENT_PATTERN = new RegExp(
  `^${S}*<blockquote(?=${S}|>)${ATTRIBUTES}>(?<body>.*)</blockquote>${S}*${FIGCAPTION}$`,
  "is",
);
const IMAGE_CONTENT_PATTERN = new RegExp(
  `^${S}*(?:(?<link><a(?=${S}|>)${ATTRIBUTES}>)${S}*(?<linked>${IMAGE_TAG})${S}*</a>|(?<image>${IMAGE_TAG}))${S}*${FIGCAPTION}$`,
  "is",
);
const IMAGE_TAGS_PATTERN = new RegExp(IMAGE_TAG, "gi");
const MEDIA_PATTERN = new RegExp(MEDIA_TAG_START, "i");
const EMBED_ATTRIBUTES = ["data-src", "embedded-service", "embedded-content-key"] as const;
const ATTACHMENT_LINK_PATTERN = new RegExp(
  `<a(?=${ATTRIBUTES}${S}href="(?<href>[^"]+)")${ATTRIBUTES}>(?<content>.*?)</a>`,
  "is",
);
/** The line breaks of Python's `splitlines`, one at the end of the text being no line of its own. */
const TEXT_LINE_BREAKS = "\\n-\\r\\x1c-\\x1e\\x85\\u2028\\u2029";
const TEXT_LINE_BREAK_PATTERN = new RegExp(`\\r\\n|[${TEXT_LINE_BREAKS}]`);

/** Stock notation is stored as an embed of these URLs. */
const STOCK_JP_URL_PATTERN = /^https:\/\/money\.note\.com\/companies\/(\p{Nd}{4,5})$/u;
const STOCK_US_URL_PATTERN = /^https:\/\/money\.note\.com\/us-companies\/([A-Z]+)$/;

const LINK_PATTERN = new RegExp(`<a${S}+href="([^"]+)"[^>]*>(.*?)</a>`, "gis");
const STRONG = `<strong(?:${S}[^>]*)?>(.*?)</strong>`;
const STRONG_PATTERN = new RegExp(STRONG, "is");
/** The Markdown delimiter of each inline element in a caption, in the order they are written. */
const CAPTION_FORMATS: readonly (readonly [element: RegExp, delimiter: string])[] = [
  [new RegExp(STRONG, "gis"), "**"],
  [new RegExp(`<em(?:${S}[^>]*)?>(.*?)</em>`, "gis"), "*"],
  // note.com's editor uses <s>; <del> and <strike> also mean strikethrough (Issue #420)
  [
    new RegExp(`<(?:s(?:${S}[^>]*)?>(.*?)</s|del(?:${S}[^>]*)?>(.*?)</del|strike(?:${S}[^>]*)?>(.*?)</strike)>`, "gis"),
    "~~",
  ],
  [new RegExp(`<code(?:${S}[^>]*)?>(.*?)</code>`, "gis"), "`"],
];

type Attributes = ReadonlyMap<string, string>;

/** Returns the URL line of an embed, or the stock notation of a stock embed. */
function convertEmbed(source: string): string {
  const url = decodeReferences(source);
  const [, code] = STOCK_JP_URL_PATTERN.exec(url) ?? [];
  if (code !== undefined) return `^${code}`;
  const [, symbol] = STOCK_US_URL_PATTERN.exec(url) ?? [];
  if (symbol !== undefined) return `$${symbol}`;
  // markdownToHtml decodes a character reference in the line (Issue #262), but not "&copy=" without a semicolon
  return markdownUtils.unescapeAll(url) === url ? url : url.replaceAll("&", "&amp;");
}

/**
 * Returns the figure of an attached file (Issue #462) as one line of HTML, which `markdownToHtml` keeps as it is.
 *
 * Markdown has no notation for an attachment. note.com shows the card for the key alone (dev account, 2026-12-02); the
 * link tells the reader of the Markdown which file it is.
 */
function convertAttachment(key: string, html: string): string {
  const { href, content } = ATTACHMENT_LINK_PATTERN.exec(html)?.groups ?? {};
  let link = "";
  if (href !== undefined && content !== undefined) {
    // note.com's own HTML has the name in <strong>, followed by the size and other text
    const [, name = content] = STRONG_PATTERN.exec(content) ?? [];
    const lines = textInOneLine(name).split(TEXT_LINE_BREAK_PATTERN);
    if (lines.at(-1) === "") lines.pop();
    link = `<a href="${href}">${escapeText(lines.join(" "))}</a>`;
  }
  return `<figure embedded-service="attachment" embedded-content-key="${key}">${link}</figure>`;
}

/** Puts the quote marker before each line; "" stays empty. Spaces at the end of a line may be part of code. */
function quoteLines(markdown: string): string {
  if (markdown === "") return "";
  return markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

/** Converts a paragraph or placeholder of a quote, followed by the citation line if there is one. */
function convertQuotePiece(piece: string, figcaption: string, blocks: ConvertedBlocks): string {
  const block = blocks.markdownOf(piece);
  if (figcaption === "") return block ?? inlineToMarkdown(piece, QUOTE);
  if (block === null) return citedParagraphToMarkdown(piece, figcaption);
  return `${block}\n${citedParagraphToMarkdown("", figcaption)}`;
}

function convertQuoteBody(body: string, figcaption: string, blocks: ConvertedBlocks): string {
  const pieces: { readonly html: string; readonly isNested: boolean }[] = [];
  let position = 0;
  for (const { content, start, end } of findElements(body, "blockquote")) {
    pieces.push(...splitPieces(body.slice(position, start)).map((html) => ({ html, isNested: false })));
    pieces.push({ html: content, isNested: true });
    position = end;
  }
  pieces.push(...splitPieces(body.slice(position)).map((html) => ({ html, isNested: false })));
  // Pieces without content are left out, so the citation follows the last one with content
  const filled = pieces.filter(({ html }) => hasContent(html));
  if (filled.length === 0) return figcaption === "" ? "" : citedParagraphToMarkdown("", figcaption);
  return (
    filled
      .map(({ html, isNested }, index) => {
        const citation = index === filled.length - 1 ? figcaption : "";
        return isNested
          ? quoteLines(convertQuoteBody(html, citation, blocks))
          : convertQuotePiece(html, citation, blocks);
      })
      // An empty quote line separates the paragraphs (Issue #409)
      .join("\n\n")
  );
}

/** Converts a quote with its citation, its code blocks and figures taken from the converted blocks. */
function convertQuote(body: string, caption: string, blocks: ConvertedBlocks): string {
  const separated = replaceHeadings(separateBlocks(body, blocks), (heading, content) =>
    hasContent(content) ? heading : "<p></p>",
  );
  const figcaption = hasContent(caption) ? trim(joinBlocks(caption)) : "";
  return quoteLines(convertQuoteBody(keepInnerBlocks(separated, blocks), figcaption, blocks));
}

/**
 * Returns the text of an image's caption, for the image's title.
 *
 * A title is text only: formatting in the caption is written with its Markdown delimiters and stays as text.
 */
function captionText(caption: string): string {
  let text = joinBlocks(caption).replace(
    LINK_PATTERN,
    (_, url: string, content: string) => `[${trim(content)}](${url})`,
  );
  for (const [element, delimiter] of CAPTION_FORMATS) {
    text = text.replace(element, (...match: unknown[]) => {
      const content = match.slice(1, -2).find((group) => group !== undefined);
      return `${delimiter}${content}${delimiter}`;
    });
  }
  return textInOneLine(text);
}

/**
 * Returns the Markdown of an image's figure, or the figure on one line of HTML when Markdown would enlarge the image.
 *
 * note.com shows the image in the width of its attribute, whatever the height is (dev account, 2026-12-03, Issue #475),
 * and `markdownToHtml` writes the editor's width for every image.
 *
 * @param href The URL of the link around the image as HTML text, null without one
 * @param caption The HTML inside the figcaption
 */
function convertImage(image: Attributes, src: string, href: string | null, caption: string): string {
  const width = image.get("width") ?? "";
  if (/^[0-9]+$/.test(width) && Number(width) >= NOTE_IMAGE_SIZE.width) {
    const link = href === null ? null : decodeReferences(href);
    return imageToMarkdown(decodeReferences(image.get("alt") ?? ""), decodeReferences(src), captionText(caption), link);
  }
  const attributes = ["src", "alt", "width", "height"].flatMap((name) => {
    const value = image.get(name);
    return value === undefined ? [] : `${name}="${value}"`;
  });
  const tag = `<img ${attributes.join(" ")}>`;
  const content = href === null ? tag : `<a href="${href}" target="_blank" rel="noopener">${tag}</a>`;
  return `<figure>${content}<figcaption>${trim(caption)}</figcaption></figure>`;
}

/**
 * Returns the HTML of a caption or link text, which is one line, with its blocks back in it. A figure in it has no HTML
 * any more and becomes the text of its Markdown.
 */
function restoreInLine(html: string, blocks: ConvertedBlocks): string {
  return blocks.replacePlaceholders(html, (source, markdown) => {
    const block = source ?? Bun.escapeHTML(markdown);
    return hasContent(block) ? ` ${joinSourceLines(block)} ` : " ";
  });
}

/** Returns the Markdown of a figure, null when it is not a form that has one. */
function convertFigure(figure: Attributes, content: string, blocks: ConvertedBlocks): string | null {
  const service = figure.get("embedded-service");
  const key = figure.get("embedded-content-key") ?? "";
  if (service === "attachment" && key !== "") return convertAttachment(key, restoreInLine(content, blocks));
  const source = figure.get("data-src") ?? "";
  // What an embed's figure holds is made by note.com from the URL
  if (source !== "" && (service !== undefined || trim(content) === "")) return convertEmbed(source);
  const quote = QUOTE_CONTENT_PATTERN.exec(content)?.groups;
  if (quote !== undefined) return convertQuote(quote.body ?? "", restoreInLine(quote.caption ?? "", blocks), blocks);
  const image = IMAGE_CONTENT_PATTERN.exec(content)?.groups;
  const attributes = attributesOf(image?.linked ?? image?.image ?? "");
  const src = attributes.get("src") ?? "";
  if (src === "") return null;
  const href = attributesOf(image?.link ?? "").get("href") ?? null;
  return convertImage(attributes, src, href, restoreInLine(image?.caption ?? "", blocks));
}

/**
 * Returns a figure as one line of HTML, without the generated IDs, which `markdownToHtml` keeps as it is.
 *
 * The line breaks of code are character references, because a space would change
 * the code.
 */
function figureLine(html: string, blocks: ConvertedBlocks): string {
  const restored = blocks.replacePlaceholders(html, (source) =>
    replaceTags(source ?? "", toOneLine).replace(/\r\n?|\n/g, "&#10;"),
  );
  return replaceTags(restored, withoutUuids);
}

/** A figure whose closing tag is still to come, with its content converted so far. */
interface OpenFigure {
  readonly start: number;
  readonly attributes: string;
  content: string;
}

/**
 * Replaces every figure by the placeholder of its Markdown, the inner ones first.
 *
 * A figure of text only is replaced by its text. Any other figure without Markdown, a slide for example, stays a line of
 * HTML, so that saving the article again keeps it (Issue #475).
 *
 * @param html HTML with the placeholders of the code blocks
 * @throws NoteAPIError CONVERSION_FAILED for a figure that is not closed
 */
export function convertFigures(html: string, blocks: ConvertedBlocks): string {
  function convert({ start, attributes, content }: OpenFigure, end: number): string {
    const figure = attributesOf(attributes);
    const markdown = convertFigure(figure, content, blocks);
    if (markdown !== null) return blocks.add(markdown);
    // An image in a paragraph is converted with the paragraph
    const outside = replaceParagraphElements(content, (paragraph) => paragraph.replace(IMAGE_TAGS_PATTERN, ""));
    if (EMBED_ATTRIBUTES.some((name) => figure.has(name)) || MEDIA_PATTERN.test(outside)) {
      return blocks.add(figureLine(html.slice(start, end), blocks));
    }
    return content.replace(FIGCAPTION_TAG_PATTERN, "<$1p>");
  }

  const article: OpenFigure = { start: 0, attributes: "", content: "" };
  const opened: OpenFigure[] = [];
  let position = 0;
  for (const match of html.matchAll(FIGURE_TAG_PATTERN)) {
    const [tag, attributes] = match;
    (opened.at(-1) ?? article).content += html.slice(position, match.index);
    position = match.index + tag.length;
    if (attributes !== undefined) {
      opened.push({ start: match.index, attributes, content: "" });
      continue;
    }
    const figure = opened.pop();
    if (figure !== undefined) (opened.at(-1) ?? article).content += convert(figure, position);
  }
  const unclosed = opened.at(-1);
  if (unclosed !== undefined) {
    throw conversionError("閉じていない figure を Markdown に変換できません", html, unclosed.start);
  }
  return article.content + html.slice(position);
}
