import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getArticleRawHtml } from "../../src/api/articles.ts";
import { insertImageViaApi } from "../../src/api/images.ts";
import type { Article, Session } from "../../src/models.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { createTestDraft } from "./helpers/drafts.ts";
import { createPng, ImageValidator } from "./helpers/images.ts";
import { openPreview } from "./helpers/preview_page.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { expectValid } from "./helpers/validation.ts";

setUpE2e();

/** Longer than the API needs, and shorter than the 10 to 15 seconds of an insertion with a browser. */
const API_ONLY_LIMIT_MS = 5000;

describe("insert_body_image: insertImageViaApi (Issue #114)", () => {
  let session: Session;
  let article: Article;
  let imagePath: string;

  beforeEach(async () => {
    session = await realSession();
    article = await createTestDraft();
    imagePath = join(makeTempDir(), "test_image.png");
    writeFileSync(imagePath, createPng({ width: 200, height: 150, color: [50, 100, 200] }));
  });

  test("inserts an image without a caption", async () => {
    const result = await insertImageViaApi(session, article.key, imagePath);
    expect(result).toMatchObject({ articleId: article.id, articleKey: article.key });
    expect(result.imageUrl).toStartWith("https://");
  });

  test("inserts an image with a caption", async () => {
    const caption = "API経由テスト画像のキャプション";
    const result = await insertImageViaApi(session, article.key, imagePath, caption);
    expect(result).toMatchObject({ articleId: article.id, caption });
  });

  test("the image is visible in the preview", async () => {
    await insertImageViaApi(session, article.key, imagePath);
    await Bun.sleep(2000);
    const { page } = await openPreview(session, article.key);
    expectValid(await new ImageValidator(page).validateImageExists());
  });

  test("the caption is in the saved body", async () => {
    const caption = "E2E検証用キャプション_API保存確認";
    await insertImageViaApi(session, article.key, imagePath, caption);
    expect((await getArticleRawHtml(session, article.key)).body).toContain(caption);
  });

  test("it is faster than with a browser", async () => {
    const start = performance.now();
    await insertImageViaApi(session, article.key, imagePath);
    expect(performance.now() - start).toBeLessThan(API_ONLY_LIMIT_MS);
  });
});
