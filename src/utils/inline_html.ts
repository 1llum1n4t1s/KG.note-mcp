import { ErrorCode, NoteAPIError } from "../errors.ts";
import { decodeReferences } from "./character_references.ts";
import { attributesOf } from "./html_tags.ts";
import { UNICODE_SPACE_CLASS } from "./whitespace.ts";

const HREF_PATTERN = new RegExp(`${UNICODE_SPACE_CLASS}href="([^"]*)"`, "i");
const TAG_PATTERN = /<(\/?)([a-z][a-z0-9-]*)([^>]*)>/gi;
export type FormattingTag = "strong" | "em" | "s";
/**
 * The tag `markdownToHtml` writes for each formatting tag. note.com's editor uses `<s>`; `<del>` and `<strike>` also
 * mean strikethrough (Issue #420).
 */
const FORMATTING_TAGS: ReadonlyMap<string, FormattingTag> = new Map([
  ["strong", "strong"],
  ["em", "em"],
  ["s", "s"],
  ["del", "s"],
  ["strike", "s"],
]);
/** The conversion calls itself for each level of formatting tags. */
const MAX_FORMATTING_LEVEL = 200;

/** An image; all values are plain text. */
export interface InlineImage {
  readonly tag: "img";
  readonly url: string;
  readonly alt: string;
  readonly title: string;
}

/** An element with text or other elements in it. The URL is empty for all but a link. */
export interface InlineElement {
  readonly tag: FormattingTag | "code" | "a";
  readonly url: string;
  readonly children: InlineNode[];
}

/** A text with its character references decoded, or an element. */
export type InlineNode = string | { readonly tag: "br" } | InlineImage | InlineElement;

/** Returns the image of an `<img>` tag, null without a src: Markdown has nothing to write for it. */
function parseImage(attributes: string): InlineImage | null {
  const values = attributesOf(attributes);
  const url = values.get("src");
  if (url === undefined) return null;
  const [alt, title] = ["alt", "title"].map((name) => decodeReferences(values.get(name) ?? ""));
  return { tag: "img", url: decodeReferences(url), alt: alt ?? "", title: title ?? "" };
}

/** Returns the element an opening tag starts, null for a tag that is dropped. */
function openedElement(name: string, attributes: string): InlineElement | null {
  const tag = name === "code" ? name : FORMATTING_TAGS.get(name);
  if (tag !== undefined) return { tag, url: "", children: [] };
  const href = name === "a" ? HREF_PATTERN.exec(attributes)?.[1] : undefined;
  return href === undefined ? null : { tag: "a", url: decodeReferences(href), children: [] };
}

function addText(nodes: InlineNode[], html: string): void {
  const text = decodeReferences(html);
  const last = nodes.at(-1);
  if (typeof last === "string") nodes[nodes.length - 1] = last + text;
  else if (text !== "") nodes.push(text);
}

/**
 * Returns the text and inline elements of an HTML fragment; of other tags only the text is kept.
 *
 * `<` and `>` in an attribute have to be character references.
 *
 * @throws NoteAPIError CONVERSION_FAILED for elements nested too deeply (Issue #475)
 */
export function parseInlineHtml(html: string): InlineNode[] {
  const root: InlineNode[] = [];
  const opened: InlineElement[] = [];
  let position = 0;
  for (const match of html.matchAll(TAG_PATTERN)) {
    const [tag, close, writtenName = "", attributes = ""] = match;
    const nodes = opened.at(-1)?.children ?? root;
    addText(nodes, html.slice(position, match.index));
    position = match.index + tag.length;
    const name = writtenName.toLowerCase();
    if (close === "/") {
      const closed = FORMATTING_TAGS.get(name) ?? name;
      const index = opened.findLastIndex((element) => element.tag === closed);
      if (index >= 0) opened.splice(index);
      continue;
    }
    const node = name === "br" ? ({ tag: "br" } as const) : name === "img" ? parseImage(attributes) : null;
    const element = openedElement(name, attributes);
    if (node !== null) nodes.push(node);
    if (element === null) continue;
    nodes.push(element);
    opened.push(element);
    if (opened.length > MAX_FORMATTING_LEVEL) {
      throw new NoteAPIError({
        code: ErrorCode.CONVERSION_FAILED,
        message: `書式のタグの入れ子が深すぎるため変換できません（${MAX_FORMATTING_LEVEL} 階層まで）`,
        details: { max_formatting_level: MAX_FORMATTING_LEVEL },
      });
    }
  }
  addText(opened.at(-1)?.children ?? root, html.slice(position));
  return root;
}
