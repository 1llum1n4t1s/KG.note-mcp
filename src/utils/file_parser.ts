import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Env, StateBlock, StateInline, Token } from "markdown-it";
import { isMissing } from "./files.ts";
import { splitFrontmatter } from "./frontmatter.ts";
import { MarkdownFileError, MarkdownFileNotFoundError } from "./markdown_file_error.ts";
import { createMarkdownParser } from "./markdown_parser.ts";
import { markdownUtils, standardBlockRule, standardInlineRule } from "./markdown_standard.ts";
import { escapeAll } from "./markdown_text.ts";
import { DROPPED_CLASS, stripSpace, trimEnd, UNICODE_SPACE_CLASS } from "./whitespace.ts";

const S = UNICODE_SPACE_CLASS;

/** An image of a Markdown text that is a file on this computer. */
export interface LocalImage {
  /** The path as Markdown reads it: without angle brackets, backslash escapes undone, percent-encoding kept. */
  readonly markdownPath: string;
  readonly absolutePath: string;
  /** Empty if the image has none. */
  readonly altText: string;
}

/** An article read from a Markdown file. */
export interface ParsedArticle {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly localImages: readonly LocalImage[];
  readonly sourcePath: string;
  /** The absolute path of the eyecatch image, null if there is none. */
  readonly eyecatch: string | null;
  /** Paths of images, as written, that are not uploaded: on another computer, or a `file:` URL. */
  readonly unsupportedImages: readonly string[];
}

const IMAGE_TITLE = `(?:${S}+(?:"[^"]*"|'[^']*'|\\([^)]*\\)))?`;
/**
 * What follows the label of an image that Markdown reads as text, because its path has spaces or an unbalanced
 * parenthesis. The URL that replaces the path has none, so the image is one after the upload.
 */
const LOOSE_DESTINATION_PATTERNS: readonly RegExp[] = ["(?:[^()\\n]|\\([^()\\n]*\\))", "[^)\\n]"].map(
  (character) => new RegExp(`\\(${S}*(${character}+?)${IMAGE_TITLE}${S}*\\)`, "dy"),
);
const URL_PATTERN = /^(?:[a-z][a-z0-9+.-]+:\/\/|data:|file:)/i;
const FILE_URL_PATTERN = /^file:/i;
const NETWORK_PATH_PATTERN = /^[\\/]{2}/;
/** A heading whose marker is followed by another space than Markdown's, which reads it as text. */
const WIDE_SPACE_HEADING_PATTERN = new RegExp(`^(##?)(?:(?!\\n)${S})+([^\\n]+)$`);
const VERBATIM_TOKEN_TYPES: ReadonlySet<string> = new Set(["fence", "code_block", "html_block"]);
const REFERENCE_LABEL_PATTERN = /^[ \t]*\[((?:\\[\s\S]|[^[\]\\])*)\]:[ \t\n]*/;
const BLANK_LINES_AT_START_PATTERN = new RegExp(`^${DROPPED_CLASS}*\\n`);

/** An image of a Markdown text. Giving it a URL replaces the text from `start` to `end` by prefix + URL + suffix. */
interface MarkdownImage {
  readonly path: string;
  /** The path before its escapes were undone: in `..\_s\a.png` the backslashes separate directories on Windows. */
  readonly written: string;
  readonly alt: string;
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly suffix: string;
}

const imagesOfTokens = new WeakMap<Token, MarkdownImage>();
const writtenReferencePaths = new WeakMap<Env, Map<string, string>>();

/** Returns a link destination of the text without its angle brackets. */
function writtenDestination(text: string, start: number, end: number): string {
  const written = text.slice(start, end);
  return written.startsWith("<") ? written.slice(1, -1) : written;
}

const readStandardReference = standardBlockRule("reference");

/** Reads a link reference definition as markdown-it does, and keeps its path as it is written. */
function readReference(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (!readStandardReference(state, startLine, endLine, silent)) return false;
  const text = state.getLines(startLine, state.line, state.blkIndent, false);
  const definition = REFERENCE_LABEL_PATTERN.exec(text);
  if (definition === null) return true;
  const start = definition[0].length;
  const destination = state.md.helpers.parseLinkDestination(text, start, text.length);
  const label = markdownUtils.normalizeReference(definition[1] ?? "");
  const paths = writtenReferencePaths.get(state.env) ?? new Map<string, string>();
  writtenReferencePaths.set(state.env, paths);
  if (!paths.has(label)) paths.set(label, writtenDestination(text, start, destination.pos));
  return true;
}

/** Tells whether the image markdown-it has just read is `![label]` alone, although a parenthesis follows it. */
function isBeforeParenthesis({ src, pos }: StateInline, afterLabel: number): boolean {
  return pos === afterLabel && src.charAt(afterLabel) === "(";
}

/** Describes the image markdown-it has just read, whose label ends before `afterLabel`. */
function describeImage(state: StateInline, token: Token, alt: string, afterLabel: number): MarkdownImage {
  if (state.src.charAt(afterLabel) === "(" && !isBeforeParenthesis(state, afterLabel)) {
    const start = afterLabel + (/^\([ \t\n]*/.exec(state.src.slice(afterLabel))?.[0].length ?? 0);
    const destination = state.md.helpers.parseLinkDestination(state.src, start, state.posMax);
    const end = destination.ok ? destination.pos : start;
    const written = writtenDestination(state.src, start, end);
    return { path: destination.str, written, alt, start, end, prefix: "", suffix: "" };
  }
  const title = token.attrGet("title");
  const label = markdownUtils.normalizeReference(state.src.slice(afterLabel + 1, state.pos - 1) || alt);
  return {
    path: String(token.attrGet("src") ?? ""),
    written: writtenReferencePaths.get(state.env)?.get(label) ?? "",
    alt,
    start: afterLabel,
    end: state.pos,
    prefix: "(",
    suffix: title === null ? ")" : ` "${escapeAll(String(title))}")`,
  };
}

interface LooseDestination {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly imageEnd: number;
}

function matchLooseDestination({ src, posMax }: StateInline, afterLabel: number): LooseDestination | null {
  for (const pattern of LOOSE_DESTINATION_PATTERNS) {
    pattern.lastIndex = afterLabel;
    const match = pattern.exec(src.slice(0, posMax));
    if (match === null) continue;
    const [start, end] = match.indices?.[1] ?? [0, 0];
    return { path: match[1] ?? "", start, end, imageEnd: afterLabel + match[0].length };
  }
  return null;
}

const readStandardImage = standardInlineRule("image");

/** Reads an image as markdown-it does, or with a loose destination, and keeps where its path is. */
function readImage(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (!src.startsWith("![", pos)) return false;
  const labelEnd = state.md.helpers.parseLinkLabel(state, pos + 1, false);
  if (labelEnd < 0) return false;
  const alt = src.slice(pos + 2, labelEnd);
  const afterLabel = labelEnd + 1;

  const isStandard = readStandardImage(state, silent);
  const loose = !isStandard || isBeforeParenthesis(state, afterLabel) ? matchLooseDestination(state, afterLabel) : null;
  if (loose !== null) {
    if (!silent) {
      if (isStandard) state.tokens.pop();
      const { path, start, end } = loose;
      const image = { path, written: "", alt, start, end, prefix: "", suffix: "" };
      imagesOfTokens.set(state.push("image", "img", 0), image);
    }
    state.pos = loose.imageEnd;
    return true;
  }
  const token = state.tokens.at(-1);
  if (isStandard && !silent && token !== undefined) {
    imagesOfTokens.set(token, describeImage(state, token, alt, afterLabel));
  }
  return isStandard;
}

function createImageParser(): ReturnType<typeof createMarkdownParser> {
  const imageParser = createMarkdownParser();
  imageParser.inline.ruler.at("image", readImage);
  imageParser.block.ruler.at("reference", readReference);
  return imageParser;
}

const parser = createMarkdownParser();
const imageParser = createImageParser();

/** The lines of a Markdown text, by which a place in a paragraph is found in the text. */
class SourceLines {
  readonly #lines: readonly string[];
  readonly #starts: readonly number[];

  constructor(body: string) {
    this.#lines = body.replaceAll("\0", "\ufffd").split("\n");
    let position = 0;
    this.#starts = this.#lines.map((line) => {
      const start = position;
      position += line.length + 1;
      return start;
    });
  }

  /**
   * Returns the place in the text of a place in the content of a paragraph or heading.
   *
   * The content has no list or quote markers and its indentation may differ. A marker has no `![`, so the first
   * occurrence of a content line is the line itself.
   */
  placeOf(inline: Token, offset: number): number {
    const before = inline.content.slice(0, offset);
    const lineNumber = (inline.map?.[0] ?? Number.NaN) + before.split("\n").length - 1;
    const contentStart = before.lastIndexOf("\n") + 1;
    const [contentLine = ""] = inline.content.slice(contentStart).split("\n", 1);
    const text = contentLine.replace(/^[ \t]+/, "");
    const column = this.#lines[lineNumber]?.indexOf(text) ?? -1;
    if (column < 0) throw new MarkdownFileError(`画像の位置が分かりません: ${inline.content}`);
    const indentation = contentLine.length - text.length;
    return (this.#starts[lineNumber] ?? 0) + column + offset - contentStart - indentation;
  }
}

/**
 * Finds the images `markdownToHtml` makes of a text once their paths are URLs, with their places in the text.
 *
 * Read by its own parser, so that an image written in code is text (Issue #475).
 */
function findImages(body: string): MarkdownImage[] {
  const lines = new SourceLines(body);
  return imageParser.parse(body, {}).flatMap((token) =>
    (token.children ?? []).flatMap((child) => {
      const image = imagesOfTokens.get(child);
      if (image === undefined) return [];
      return { ...image, start: lines.placeOf(token, image.start), end: lines.placeOf(token, image.end) };
    }),
  );
}

/** Undoes the percent-encoding of a path; a percent sign that encodes nothing stays. */
function decodePath(path: string): string {
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) =>
    Buffer.from(encoded.replaceAll("%", ""), "hex").toString("utf8"),
  );
}

/**
 * Returns the paths of the files an image may stand for, the most likely one first.
 *
 * A file whose name has the percent signs as written comes before the decoded one.
 */
function fileNames({ path, written }: MarkdownImage): string[] {
  return [path, written].flatMap((name) => (name === "" ? [] : [name, decodePath(name)]));
}

function isNetworkPath(path: string): boolean {
  return process.platform === "win32" && NETWORK_PATH_PATTERN.test(path);
}

/** Tells whether the path is a `file:` URL or, on Windows, on another computer, which looking at it would contact. */
function isUnsupported(image: MarkdownImage): boolean {
  return FILE_URL_PATTERN.test(image.path) || fileNames(image).some(isNetworkPath);
}

/** Resolves a path with its symbolic links, also when only the directories at its start exist. */
function resolveLinks(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(resolveLinks(parent), basename(path));
  }
}

/** Returns the file an image stands for; the decoded path Markdown reads if there is none. */
function resolveImagePath(image: MarkdownImage, directory: string): string {
  const paths = fileNames(image).map((name) => resolveLinks(resolve(directory, name)));
  return paths.find((path) => !isMissing(path)) ?? resolveLinks(resolve(directory, decodePath(image.path)));
}

function localImagesOf(images: readonly MarkdownImage[], directory: string): LocalImage[] {
  const local = new Map<string, LocalImage>();
  for (const image of images) {
    const { path, alt } = image;
    if (path === "" || local.has(path) || URL_PATTERN.test(path) || isUnsupported(image)) continue;
    local.set(path, { markdownPath: path, absolutePath: resolveImagePath(image, directory), altText: alt });
  }
  return [...local.values()];
}

/**
 * Finds the images of a Markdown text that are local files: no URLs, nor paths on another computer.
 *
 * @param directory What relative paths start from
 * @returns One image for each path, because `replaceLocalImagePath` replaces a path everywhere
 */
export function detectLocalImages(body: string, directory: string): LocalImage[] {
  return localImagesOf(findImages(body), directory);
}

/**
 * Puts a URL in place of an image path, keeping the caption. The same text in code stays (Issue #475).
 *
 * @param markdownPath The path as Markdown reads it (`LocalImage.markdownPath`)
 */
export function replaceLocalImagePath(body: string, markdownPath: string, url: string): string {
  const parts: string[] = [];
  let position = 0;
  for (const { path, start, end, prefix, suffix } of findImages(body)) {
    if (path !== markdownPath) continue;
    parts.push(body.slice(position, start), prefix, url, suffix);
    position = end;
  }
  return parts.join("") + body.slice(position);
}

interface Heading {
  readonly level: number;
  readonly title: string;
  readonly firstLine: number;
  /** The line after the heading. */
  readonly endLine: number;
}

function findHeadings(body: string, lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  const readLines = new Set<number>();
  const tokens = parser.parse(body, {});
  for (const [position, { type, level, tag, markup, map }] of tokens.entries()) {
    const isHeading = type === "heading_open";
    if (map === null || !(isHeading || VERBATIM_TOKEN_TYPES.has(type))) continue;
    const [firstLine, endLine] = map;
    for (let line = firstLine; line < endLine; line++) readLines.add(line);
    if (!isHeading || level !== 0 || !["#", "=", "##"].includes(markup)) continue;
    const title = (tokens[position + 1]?.content ?? "").split("\n").map(stripSpace).join(" ");
    headings.push({ level: Number(tag.slice(1)), title, firstLine, endLine });
  }
  for (const [number, line] of lines.entries()) {
    const [, marker, title] = (readLines.has(number) ? null : WIDE_SPACE_HEADING_PATTERN.exec(line)) ?? [];
    if (marker === undefined || title === undefined) continue;
    headings.push({ level: marker.length, title: stripSpace(title), firstLine: number, endLine: number + 1 });
  }
  return headings;
}

function dropBlankLinesAtStart(text: string): string {
  return text.replace(BLANK_LINES_AT_START_PATTERN, "");
}

/**
 * Takes the title out of a text: its first H1, or its first H2 written with `##` if there is none.
 *
 * Only headings outside lists and quotes count, and lines with a full-width space after `#`, which Markdown reads as
 * text.
 *
 * @returns The title and the text without it and the blank lines after it, null if there is no such heading
 */
function takeTitle(body: string): { title: string; body: string } | null {
  const lines = body.split("\n");
  const [heading] = findHeadings(body, lines)
    .filter(({ title }) => title !== "")
    .sort((a, b) => a.level - b.level || a.firstLine - b.firstLine);
  if (heading === undefined) return null;
  const before = trimEnd(lines.slice(0, heading.firstLine).join("\n"));
  const after = dropBlankLinesAtStart(["", ...lines.slice(heading.endLine)].join("\n"));
  return { title: heading.title, body: before === "" ? after : `${before}\n\n${after}` };
}

function readText(path: string): string {
  const bytes = readFileSync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n");
  } catch (error) {
    throw new MarkdownFileError(`UTF-8 の文字ではないバイトがあります: ${path}`, { cause: error });
  }
}

/**
 * Reads an article from a Markdown file, with its title, tags and eyecatch image from the YAML frontmatter.
 *
 * Without a title there, it is the first H1 or H2, which is taken out of the body.
 *
 * @throws MarkdownFileNotFoundError if there is no such file
 * @throws MarkdownFileError if there is no title, or the file cannot be read as an article
 * @throws NoteAPIError CONVERSION_FAILED if lists or quotes are nested too deeply
 */
export function parseMarkdownFile(path: string): ParsedArticle {
  if (isMissing(path)) throw new MarkdownFileNotFoundError(`ファイルが見つかりません: ${path}`);
  const { frontmatter, body: text } = splitFrontmatter(readText(path));
  const article = frontmatter.title === "" ? takeTitle(text) : { title: frontmatter.title, body: text };
  if (article === null) throw new MarkdownFileError(`タイトルが見つかりません: ${path}`);

  const directory = dirname(path);
  const images = findImages(article.body);
  const unsupportedImages = images.filter(isUnsupported).map(({ written, path }) => written || path);
  const { eyecatch } = frontmatter;
  if (isNetworkPath(eyecatch)) unsupportedImages.push(eyecatch);
  return {
    title: article.title,
    body: dropBlankLinesAtStart(trimEnd(article.body)),
    tags: frontmatter.tags,
    localImages: localImagesOf(images, directory),
    sourcePath: path,
    eyecatch: eyecatch === "" || isNetworkPath(eyecatch) ? null : resolveLinks(resolve(directory, eyecatch)),
    unsupportedImages: [...new Set(unsupportedImages)],
  };
}
