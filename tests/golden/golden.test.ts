import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { withoutIdsAndKeys } from "../helpers/html.ts";
import { CONVERSION_NAMES, convertMarkdown, goldenCases } from "./golden.ts";

/** Boundary inputs behind the fixes of 2026-11-30, which must stay covered. */
const REQUIRED_CASES: readonly (readonly [string, readonly string[]])[] = [
  ["markdown_to_html", ["loose_list", "image_caption", "image_path_with_space", "list_item_code_block"]],
  ["html_to_markdown", ["list_then_embed"]],
  ["local_images", ["caption_and_space"]],
];

/** The HTML as `data.body` shows it: no IDs on `<code>`, no self-closing tags, no editing attributes on images. */
function displayed(html: string): string {
  return html
    .replace(/<code\s[^>]*>/g, "<code>")
    .replace(/\s(?:contenteditable|draggable)="false"(?=[^<]*><figcaption)/g, "")
    .replaceAll(" />", ">");
}

describe.each([...CONVERSION_NAMES])("%s", (conversion) => {
  const cases = goldenCases(conversion);

  test("has cases", () => {
    expect(cases).not.toBeEmpty();
  });

  test.each(cases)("$name is as recorded", ({ input, expected, expectedPath, convert }) => {
    if (expected === null) {
      throw new Error(
        `${expectedPath} がありません。\`bun tests/golden/record.ts ${conversion}\` で記録し、中身を確認してください`,
      );
    }
    expect(convert(input)).toBe(expected);
  });
});

test.each(REQUIRED_CASES)("%s covers the boundary inputs", (conversion, names) => {
  expect(goldenCases(conversion).map(({ name }) => name)).toEqual(expect.arrayContaining([...names]));
});

describe.each([
  ["as note_draft.body keeps it", (html: string) => html],
  ["as data.body shows it", displayed],
] as const)("an article got as Markdown and saved again has the same HTML, %s", (_, stored) => {
  test.each(goldenCases("markdown_to_html"))("$name", ({ expected }) => {
    const html = expected ?? "";
    expect(html).not.toBe("");
    expect(withoutIdsAndKeys(convertMarkdown(htmlToMarkdown(stored(html))))).toBe(withoutIdsAndKeys(html));
  });
});
