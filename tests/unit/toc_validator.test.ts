import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { PreviewValidator } from "../e2e/helpers/preview_validator.ts";

const SKIP_LINK = '<a href="#main">メインコンテンツへスキップ</a>';
const ARTICLE = '<h2 id="a">見出し1</h2><p>本文</p><h3 id="b">見出し 2</h3>';
const TOC = '<ol><li><a href="#a">見出し1</a></li><li><a href="#b"><span>見出し</span>\n 2</a></li></ol>';
const HEADINGS = ["見出し1", "見出し 2"];

/** Returns the validator of a page that shows each of the contents in turn, then the last one. */
function validatorOf(...contents: [string, ...string[]]): PreviewValidator {
  let shown = 0;
  const page = {
    locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
    waitForTimeout: async () => {},
    content: async () => contents[Math.min(shown++, contents.length - 1)],
  };
  return new PreviewValidator(page as unknown as Page);
}

describe("validateToc", () => {
  test("accepts links to every heading", async () => {
    const result = await validatorOf(SKIP_LINK + TOC + ARTICLE).validateToc(HEADINGS, 0);
    expect(result).toMatchObject({ success: true });
  });

  test("waits for a table of contents that is shown later", async () => {
    const validator = validatorOf(SKIP_LINK + ARTICLE, SKIP_LINK + TOC + ARTICLE);
    expect(await validator.validateToc(HEADINGS, 5000)).toMatchObject({ success: true });
  });

  test.each([
    ["nothing", ""],
    ["an empty element", "<table-of-contents></table-of-contents>"],
    ["a heading missing", '<a href="#a">見出し1</a>'],
    ["another order", '<a href="#b">見出し 2</a><a href="#a">見出し1</a>'],
    ["text without links", "<p>見出し1</p><p>見出し 2</p>"],
  ])("refuses %s", async (_id, toc) => {
    const result = await validatorOf(SKIP_LINK + toc + ARTICLE).validateToc(HEADINGS, 0);
    expect(result).toMatchObject({ success: false });
  });

  test("does not take the links inside the headings for the table of contents", async () => {
    const article = '<h2><a href="#a">見出し1</a></h2><h3><a href="#b">見出し 2</a></h3>';
    expect(await validatorOf(SKIP_LINK + article).validateToc(HEADINGS, 0)).toMatchObject({ success: false });
  });

  test("needs a heading, since a page without a table of contents would match none", async () => {
    await expect(validatorOf(SKIP_LINK).validateToc([], 0)).rejects.toThrow("headings");
  });
});
