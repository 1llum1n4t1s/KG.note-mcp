import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { detectLocalImages, replaceLocalImagePath } from "../../src/utils/file_parser.ts";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";

const CASES_DIRECTORY = join(import.meta.dir, "cases");

/** Converts with element IDs and embed keys numbered 1, 2, 3... instead of random. */
export function convertMarkdown(markdown: string): string {
  const { randomUUID } = crypto;
  let count = 0;
  crypto.randomUUID = () => {
    count++;
    const number = count.toString(16);
    return `${number.padStart(8, "0")}-0000-4000-8000-${number.padStart(12, "0")}`;
  };
  try {
    return markdownToHtml(markdown);
  } finally {
    crypto.randomUUID = randomUUID;
  }
}

/** Returns the local images found and the body after replacing each path, as JSON. */
function detectAndReplaceLocalImages(markdown: string): string {
  const images = detectLocalImages(markdown, "/article");
  const replaced = images.reduce(
    (body, { markdownPath }, index) => replaceLocalImagePath(body, markdownPath, `uploaded-${index + 1}.png`),
    markdown,
  );
  const result = {
    images: images.map(({ altText, markdownPath }) => ({ alt: altText, path: markdownPath })),
    replaced_body: replaced,
  };
  return `${JSON.stringify(result, null, 2)}\n`;
}

interface Conversion {
  readonly inputSuffix: string;
  readonly expectedSuffix: string;
  readonly convert: (input: string) => string;
}

const CONVERSIONS: ReadonlyMap<string, Conversion> = new Map([
  ["markdown_to_html", { inputSuffix: ".md", expectedSuffix: ".html", convert: convertMarkdown }],
  ["html_to_markdown", { inputSuffix: ".html", expectedSuffix: ".md", convert: htmlToMarkdown }],
  ["local_images", { inputSuffix: ".md", expectedSuffix: ".json", convert: detectAndReplaceLocalImages }],
]);

/** The names of the conversions, which are also those of the directories under tests/golden/cases. */
export const CONVERSION_NAMES: readonly string[] = [...CONVERSIONS.keys()];

/** An input, and the output recorded for it in a file. */
export interface GoldenCase {
  readonly name: string;
  readonly input: string;
  readonly expectedPath: string;
  /** Null if none is recorded yet. */
  readonly expected: string | null;
  readonly convert: (input: string) => string;
}

function readText(path: string): string {
  return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
}

/** Returns all cases of a conversion, sorted by name. */
export function goldenCases(conversionName: string): GoldenCase[] {
  const conversion = CONVERSIONS.get(conversionName);
  if (conversion === undefined) throw new Error(`No such conversion: ${conversionName}`);
  const { inputSuffix, expectedSuffix, convert } = conversion;
  const directory = join(CASES_DIRECTORY, conversionName);
  const names = readdirSync(directory).filter((file) => file.endsWith(inputSuffix));
  return names.sort().map((file) => {
    const name = file.slice(0, -inputSuffix.length);
    const expectedPath = join(directory, name + expectedSuffix);
    const expected = existsSync(expectedPath) ? readText(expectedPath) : null;
    return { name, input: readText(join(directory, file)), expectedPath, expected, convert };
  });
}
