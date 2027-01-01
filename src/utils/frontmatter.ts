import { isCollection, isMap, parseDocument, type ScalarTag, type Tags, visit } from "yaml";
import { errorMessage } from "../errors.ts";
import { MarkdownFileError } from "./markdown_file_error.ts";
import { stripSpace } from "./whitespace.ts";

/** From a first line of three hyphens up to the next one. */
const FRONTMATTER_PATTERN = /^---[ \t]*\n((?:[^\n]*\n)*?)---[ \t]*(?:\n|$)/;
/** The characters YAML 1.1 does not allow. */
const NOT_PRINTABLE_PATTERN = /[^\t\n\r\x20-\x7e\x85\xa0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d\d)-(\d\d)$|^(\d{4})-(\d\d?)-(\d\d?)(?:[Tt]|[ \t]+)(\d\d?):(\d\d):(\d\d)(?:\.\d*)?(?:[ \t]*(?:Z|[-+]\d\d?(?::\d\d)?))?$/;

/** An eyecatch written as off. */
const FALSE_PATTERN = /^(?:no|false|off)$/i;

const TAG_PREFIX = "tag:yaml.org,2002:";

/** A value YAML reads as something else than text, such as 1.10 and yes. */
class NotText {
  constructor(readonly written: string) {}
}

function notText(name: string, test: RegExp): ScalarTag {
  return { tag: TAG_PREFIX + name, default: true, test, resolve: (text) => new NotText(text) };
}

function isExistingDate(text: string): boolean {
  const written = TIMESTAMP_PATTERN.exec(text)
    ?.slice(1)
    .flatMap((part) => (part === undefined ? [] : Number(part)));
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = written ?? [];
  const read = new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
  const numbers = read.split(/\D/, 6).map(Number);
  return [year, month, day, hour, minute, second].every((number, index) => number === numbers[index]);
}

const TIMESTAMP_TAG: ScalarTag = {
  ...notText("timestamp", TIMESTAMP_PATTERN),
  resolve: (text, onError) => {
    if (!isExistingDate(text)) onError(`There is no such date: ${text}`);
    return new NotText(text);
  },
};

/** What YAML 1.1 reads as something else than text, by the narrow patterns common readers of it agree on. */
const NOT_TEXT_TAGS: readonly ScalarTag[] = [
  notText("bool", /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/),
  notText("int", /^[-+]?(?:0b[01_]+|0[0-7_]+|0|[1-9][\d_]*|0x[\da-fA-F_]+|[1-9][\d_]*(?::[0-5]?\d)+)$/),
  notText(
    "float",
    /^(?:[-+]?\d[\d_]*\.[\d_]*(?:[eE][-+]\d+)?|\.\d[\d_]*(?:[eE][-+]\d+)?|[-+]?\d[\d_]*(?::[0-5]?\d)+\.[\d_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/,
  ),
  TIMESTAMP_TAG,
];

function withNotTextTags(tags: Tags): Tags {
  const replaced = new Set(NOT_TEXT_TAGS.map(({ tag }) => tag));
  return [...tags.filter((tag) => typeof tag === "string" || !replaced.has(tag.tag)), ...NOT_TEXT_TAGS];
}

/** What an article's file says above its body. */
export interface Frontmatter {
  /** Empty if there is none. */
  readonly title: string;
  readonly tags: readonly string[];
  /** The path of the eyecatch image as written, empty if there is none. */
  readonly eyecatch: string;
}

function parseYaml(text: string): Readonly<Record<string, unknown>> {
  const character = NOT_PRINTABLE_PATTERN.exec(text);
  if (character !== null) throw new Error(`The character ${JSON.stringify(character[0])} is not allowed`);
  const document = parseDocument(text, {
    version: "1.1",
    uniqueKeys: false,
    logLevel: "error",
    customTags: withNotTextTags,
  });
  const [problem] = [...document.errors, ...document.warnings];
  if (problem !== undefined) throw problem;
  visit(document, {
    Pair: (_, { key }) => {
      if (isCollection(key)) throw new Error(`A key is a list or mapping: ${String(key)}`);
    },
  });
  const data: unknown = document.toJS();
  if (data === null) return {};
  if (isMap(document.contents) && typeof data === "object") return { ...data };
  throw new MarkdownFileError(
    "先頭のフロントマター（--- の行から次の --- の行まで）が「キー: 値」の形ではありません。" +
      "フロントマターではなく区切り線にするときは、先頭の --- を *** と書いてください",
  );
}

/** Returns the value of a scalar as written, null for a list, a mapping and no value. */
function scalarText(value: unknown): string | null {
  if (typeof value === "string") return value;
  return value instanceof NotText ? value.written : null;
}

/** Returns a value as written or as JSON; an alias in it to what it is in is shown as `[...]`. */
function shown(value: unknown): string {
  const ancestors: unknown[] = [];
  function replaceItem(this: unknown, _: string, item: unknown): unknown {
    const text = scalarText(item);
    if (text !== null || typeof item !== "object" || item === null) return text ?? item;
    while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop();
    if (ancestors.includes(item)) return "[...]";
    ancestors.push(item);
    return item;
  }
  return scalarText(value) ?? JSON.stringify(value, replaceItem);
}

/** Reads the title as written: YAML reads 1.10 as 1.1 and yes as true. */
function readTitle(value: unknown): string {
  const title = scalarText(value ?? "");
  if (title !== null) return stripSpace(title);
  throw new MarkdownFileError(
    `フロントマターの title に文字列でない値があります: ${shown(value)}。` +
      '記号で始まるタイトルは引用符で囲んで書いてください（例: title: "[告知] 新刊"）',
  );
}

function readTags(value: unknown): string[] {
  const values: readonly unknown[] = Array.isArray(value) ? value : [value];
  return values.flatMap((tag) => {
    if (typeof (tag ?? "") !== "string") {
      throw new MarkdownFileError(
        `フロントマターの tags に文字列でない値があります: ${shown(tag)}。` +
          'タグは引用符で囲んで書いてください（例: tags: ["2026", "Python"]）',
      );
    }
    return stripSpace(String(tag ?? "")) || [];
  });
}

function readEyecatch(value: unknown): string {
  if (value instanceof NotText && FALSE_PATTERN.test(value.written)) return "";
  return stripSpace(shown(value ?? ""));
}

/**
 * Splits a Markdown file into its YAML frontmatter and its body.
 *
 * @throws MarkdownFileError if the frontmatter is no YAML mapping, or its title or a tag is no text (Issue #475)
 */
export function splitFrontmatter(content: string): { frontmatter: Frontmatter; body: string } {
  const match = FRONTMATTER_PATTERN.exec(content);
  let data: Readonly<Record<string, unknown>>;
  try {
    data = parseYaml(match?.[1] ?? "");
  } catch (error) {
    if (error instanceof MarkdownFileError) throw error;
    throw new MarkdownFileError(`先頭のフロントマターを YAML として読めません: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  const frontmatter = {
    title: readTitle(data.title),
    tags: readTags(data.tags),
    eyecatch: readEyecatch(data.eyecatch),
  };
  return { frontmatter, body: content.slice(match?.[0].length ?? 0) };
}
