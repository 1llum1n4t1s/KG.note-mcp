import { createDraft, getArticleRawHtml, updateArticle } from "../../../src/api/articles.ts";
import type { Article, Session } from "../../../src/models.ts";
import { afterTest } from "../../helpers/after_test.ts";
import { extractArticleKey } from "./article_helpers.ts";
import { deleteDraftWithRetry } from "./cleanup.ts";
import { withRetry } from "./retry.ts";
import { realSession } from "./setup.ts";
import { e2eTitle } from "./titles.ts";
import { callTool } from "./tools.ts";

/** Deletes a draft when the current test ends, whether it passes or not (Issue #210). */
export function deleteAfterTest(session: Session, articleKey: string): void {
  afterTest(() => deleteDraftWithRetry(session, articleKey));
}

/** Creates a draft for the current test. */
export async function createTestDraft(): Promise<Article> {
  const session = await realSession();
  const input = {
    title: e2eTitle("Draft Fixture"),
    body: "# Test Article\n\nThis is a test article created by E2E tests.",
  };
  // note.com refuses many requests in a row (Issue #166)
  const article = await withRetry(() => createDraft(session, input), { backoffSeconds: 2 });
  deleteAfterTest(session, article.key);
  return article;
}

/** Creates a draft for the current test, and saves another body in it. */
export async function createUpdatedDraft(body: string): Promise<Article> {
  const article = await createTestDraft();
  await updateArticle(await realSession(), article.id, { title: article.title, body });
  return article;
}

/** What a tool that created a draft returned, and the key of the draft. */
export interface CreatedDraft {
  readonly text: string;
  readonly key: string;
}

/** Calls a tool that creates a draft, and deletes the draft when the current test ends. */
export async function createWithTool(name: string, args: Readonly<Record<string, unknown>>): Promise<CreatedDraft> {
  const session = await realSession();
  const text = await callTool(name, args);
  const key = extractArticleKey(text);
  deleteAfterTest(session, key);
  return { text, key };
}

/**
 * Returns the saved body of an article as note.com holds it, with the attributes that the Markdown leaves out.
 *
 * @throws If it is empty
 */
export async function getArticleHtml(articleKey: string): Promise<string> {
  const { body, title, status } = await getArticleRawHtml(await realSession(), articleKey);
  if (body === "") throw new Error(`Article '${articleKey}' has no body. Title: '${title}', status: '${status}'.`);
  return body;
}
