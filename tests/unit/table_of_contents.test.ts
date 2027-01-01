import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { createDraft, updateArticle, updateArticleRawHtml } from "../../src/api/articles.ts";
import { publishArticle } from "../../src/api/publishing.ts";
import { hasTableOfContents } from "../../src/utils/table_of_contents.ts";
import { itemOf } from "../helpers/fixtures.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  articleDetail,
  GET_ARTICLE,
  keepArticle,
  POST_CREATE,
  POST_SAVE,
  PUT_PUBLISH,
} from "../helpers/note_article.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { createSession } from "../helpers/session.ts";

const HTML_BODIES: readonly (readonly [name: string, html: string, expected: boolean])[] = [
  ["no-attributes", "<table-of-contents></table-of-contents><h2>見出し</h2>", true],
  [
    "attributes",
    '<p>前</p><table-of-contents name="a" id="a" data-x="1 > 0" contenteditable="false"></table-of-contents>',
    true,
  ],
  ["not-empty", "<table-of-contents\nname='a'><ul><li>見出し</li></ul></table-of-contents>", true],
  ["no-toc", "<h2>見出し</h2><p>本文</p>", false],
  ["empty", "", false],
  ["code", "<pre><code>&lt;table-of-contents&gt;&lt;/table-of-contents&gt;</code></pre>", false],
  ["attribute-value", '<img alt="<table-of-contents></table-of-contents>" src="a.png">', false],
  ["comment", "<!-- <table-of-contents></table-of-contents> -->", false],
  ["other-element", "<table-of-contents-x></table-of-contents-x>", false],
];

test.each(HTML_BODIES)("%s", (_id, html, expected) => {
  expect(hasTableOfContents(html)).toBe(expected);
});

describe("the index sent to note.com, which shows the table of contents only if it is true (Issue #486)", () => {
  const session = createSession();
  let noteCom: NoteCom;

  beforeEach(() => {
    noteCom = fakeNoteCom();
    keepArticle(noteCom);
  });

  const indexOf = (call: string): unknown => itemOf(noteCom.requestOf(call).json(), "index");

  describe.each([
    ["toc", "[TOC]\n\n## 見出し\n\n本文", true],
    ["no-toc", "## 見出し\n\n本文", false],
    ["code-block", "```\n<table-of-contents></table-of-contents>\n[TOC]\n```\n\n## 見出し", false],
    ["inline-code", "`<table-of-contents>`\n\n## 見出し", false],
  ])("of Markdown: %s", (_id, body, expected) => {
    test("createDraft, whose first request has no body", async () => {
      await createDraft(session, { title: "題", body });

      expect(indexOf(POST_CREATE)).toBe(false);
      expect(indexOf(POST_SAVE)).toBe(expected);
    });

    test("updateArticle", async () => {
      await updateArticle(session, ARTICLE_ID, { title: "題", body });

      expect(indexOf(POST_SAVE)).toBe(expected);
    });
  });

  describe.each(HTML_BODIES.filter(([name]) => name === "attributes" || name === "no-toc"))(
    "of HTML: %s",
    (_id, html, expected) => {
      test("updateArticleRawHtml", async () => {
        await updateArticleRawHtml(session, ARTICLE_ID, "題", html);

        expect(indexOf(POST_SAVE)).toBe(expected);
      });

      test("publishArticle", async () => {
        noteCom.answer(GET_ARTICLE, articleDetail({ title: "題", body: html }, { body: html }));

        await publishArticle(session, ARTICLE_KEY);

        expect(itemOf(noteCom.requestOf(PUT_PUBLISH).json(), "free_body")).toBe(html);
        expect(indexOf(PUT_PUBLISH)).toBe(expected);
      });
    },
  );
});
