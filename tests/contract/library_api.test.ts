import "../isolation.ts";
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateArticle } from "../../src/api/articles.ts";
import { getPreviewHtml } from "../../src/api/preview.ts";
import { SessionManager } from "../../src/auth/session.ts";
import type { ArticleInput } from "../../src/models.ts";
import { parseMarkdownFile } from "../../src/utils/file_parser.ts";
import { useFileSession } from "../helpers/capture.ts";
import { ARTICLE_ID, keepArticle } from "../helpers/note_article.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { ARTICLE_KEY, answerPreviewToken, PREVIEW_CALL } from "../helpers/preview_page.ts";

/**
 * note-writing, a repository of its own, updates articles with these five modules, so their names and signatures must
 * not change. It passes numeric IDs to `updateArticle`, and takes null from `load` as no login.
 */
test("the modules that note-writing imports save a file to an article and read its preview", async () => {
  const directory = await useFileSession();
  const path = join(directory, "a.md");
  writeFileSync(path, "---\ntitle: T\ntags: [x]\n---\n本文\n");
  const noteCom = fakeNoteCom();
  const kept = keepArticle(noteCom);
  answerPreviewToken(noteCom);
  noteCom.answerText(PREVIEW_CALL, "<html></html>");

  const session = await new SessionManager().load();
  if (session === null) throw new Error("No session was saved");
  const { title, body, tags } = parseMarkdownFile(path);
  const input: ArticleInput = { title, body, tags };
  await updateArticle(session, ARTICLE_ID, input);
  const html = await getPreviewHtml(session, ARTICLE_KEY);

  expect(tags).toEqual(["x"]);
  expect(kept).toMatchObject({ title: "T", body: expect.stringMatching(/^<p [^>]*>本文<\/p>$/) });
  expect(html).toBe("<html></html>");
});
