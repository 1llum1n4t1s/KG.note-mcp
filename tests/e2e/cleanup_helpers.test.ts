import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { createDraft, getArticle } from "../../src/api/articles.ts";
import { deleteDraft } from "../../src/api/deletion.ts";
import { ErrorCode } from "../../src/errors.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { deleteDraftWithRetry } from "./helpers/cleanup.ts";
import { createTestDraft } from "./helpers/drafts.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { e2eTitle } from "./helpers/titles.ts";

setUpE2e();

describe("cleanup_helpers", () => {
  test("deleteDraftWithRetry deletes a draft (Issue #200)", async () => {
    const session = await realSession();
    const { key } = await createDraft(session, {
      title: e2eTitle("Cleanup Test"),
      body: "# Test Article\n\nThis is a test article for cleanup testing.",
    });
    try {
      await deleteDraftWithRetry(session, key);
      const { code } = await noteApiError(() => getArticle(session, key));
      expect(code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
    } catch (error) {
      // Not deleteDraftWithRetry: it is what failed
      await deleteDraft(session, key);
      throw error;
    }
  });

  test("deleteDraftWithRetry does not throw for an article that does not exist", async () => {
    await deleteDraftWithRetry(await realSession(), "n_nonexistent_key");
  });

  test("openPreview keeps the article after it is closed", async () => {
    const session = await realSession();
    const { key } = await createTestDraft();
    const preview = await openPreview(session, key);
    await preview.close();
    expect((await getArticle(session, key)).key).toBe(key);
  });
});
