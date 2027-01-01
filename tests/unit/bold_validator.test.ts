import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { parseHtml } from "../e2e/helpers/html_elements.ts";
import { HtmlValidator } from "../e2e/helpers/html_validator.ts";
import { PreviewValidator } from "../e2e/helpers/preview_validator.ts";

const TEXT = "太字テキスト";

/** Returns the validator of a page that finds elements by their tag name. */
function previewValidator(html: string): PreviewValidator {
  const locator = (tag: string): unknown => ({
    filter: ({ hasText }: { hasText: string }) => {
      const texts = parseHtml(html)
        .all(tag)
        .map(({ text }) => text)
        .filter((text) => text.includes(hasText));
      return { count: async () => texts.length, first: () => ({ innerText: async () => texts[0] }) };
    },
  });
  return new PreviewValidator({ locator } as unknown as Page);
}

describe.each([
  ["HtmlValidator", (html: string) => new HtmlValidator(html)],
  ["PreviewValidator", previewValidator],
])("validateBold of %s", (_name, makeValidator) => {
  test("accepts strong", async () => {
    const result = await makeValidator(`<p>前 <strong>${TEXT}</strong> 後</p>`).validateBold(TEXT);
    expect(result).toMatchObject({ success: true, actual: TEXT });
  });

  test.each([
    ["b", `<p>前 <b>${TEXT}</b> 後</p>`],
    ["plain text", `<p>前 ${TEXT} 後</p>`],
    ["strong with another text", `<p><strong>別の太字</strong> <b>${TEXT}</b></p>`],
  ])("refuses %s", async (_id, body) => {
    const result = await makeValidator(body).validateBold(TEXT);
    expect(result).toMatchObject({ success: false, actual: null, expected: `<strong> containing '${TEXT}'` });
  });
});
