import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { createUpdatedDraft } from "./helpers/drafts.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { PreviewValidator } from "./helpers/preview_validator.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { expectValid } from "./helpers/validation.ts";

setUpE2e();

describe("blockquote_structure: what follows a blockquote with a citation is outside it (Issue #83)", () => {
  test("a heading", async () => {
    const heading = "引用後の見出し";
    const quote = "これは引用テキストです";
    const { key } = await createUpdatedDraft(`> ${quote}\n> — テストドキュメント\n\n## ${heading}`);
    const { page } = await openPreview(await realSession(), key);

    const validator = new PreviewValidator(page);
    expectValid(await validator.validateBlockquote(quote));
    expectValid(await validator.validateHeading(2, heading));
    expect(await page.locator("blockquote h2").filter({ hasText: heading }).count()).toBe(0);
  });

  test("a paragraph", async () => {
    const paragraph = "これは引用後の段落です";
    const quote = "引用テキスト";
    const { key } = await createUpdatedDraft(`> ${quote}\n> — 出典\n\n${paragraph}`);
    const { page } = await openPreview(await realSession(), key);

    expectValid(await new PreviewValidator(page).validateBlockquote(quote));
    expect(await page.locator("p").filter({ hasText: paragraph }).count()).toBeGreaterThanOrEqual(1);
    expect(await page.locator("blockquote p").filter({ hasText: paragraph }).count()).toBe(0);
  });
});
