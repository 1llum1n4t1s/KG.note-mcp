import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { type ListArticlesOptions, listArticles } from "../../src/api/listing.ts";
import { ErrorCode } from "../../src/errors.ts";
import { type ArticleListResult, ArticleStatus } from "../../src/models.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { answerPages, LIST_CALL, type ListedNote, listedNote } from "../helpers/note_list.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const session = createSession();

function numbers(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

/** Follows `hasMore` from page 1, as the tool's output tells its caller to. */
async function walk(options: ListArticlesOptions): Promise<ArticleListResult[]> {
  const results: ArticleListResult[] = [];
  do {
    expect(results.length).toBeLessThan(50);
    results.push(await listArticles(session, { ...options, page: results.length + 1 }));
  } while (results.at(-1)?.hasMore);
  return results;
}

function idsOf(results: readonly ArticleListResult[]): number[] {
  return results.flatMap(({ articles }) => articles.map(({ id }) => Number(id)));
}

describe("listArticles", () => {
  test("lists every status without a filter", async () => {
    answerPages(fakeNoteCom(), [[listedNote(1, { status: "published" }), listedNote(2)]]);

    const result = await listArticles(session);

    expect(result).toMatchObject({
      articles: [
        { id: "1", title: "記事1", status: ArticleStatus.PUBLISHED },
        { id: "2", title: "記事2", status: ArticleStatus.DRAFT },
      ],
      total: 2,
      page: 1,
      hasMore: false,
    });
    expect(result.articles).toHaveLength(2);
  });

  test.each([
    [ArticleStatus.DRAFT, [1, 3]],
    [ArticleStatus.PUBLISHED, [2, 4]],
  ])("selects the status %s from a mixed list", async (status, expected) => {
    const edited = listedNote(4, { status: "published", noteDraft: { name: "変更後" } });
    answerPages(fakeNoteCom(), [[listedNote(1), listedNote(2, { status: "published" }), listedNote(3), edited]]);

    const result = await listArticles(session, { status });

    expect(idsOf([result])).toEqual(expected);
    expect(result.total).toBe(expected.length);
    expect(result.hasMore).toBe(false);
  });
});

describe("the pages of listArticles (Issue #465)", () => {
  test.each([1, 3, 10])("cuts one long page of note.com in pages of %i", async (limit) => {
    answerPages(fakeNoteCom(), [numbers(1, 12).map((number) => listedNote(number))]);

    const results = await walk({ limit });

    expect(idsOf(results)).toEqual(numbers(1, 12));
    expect(new Set(results.map(({ total }) => total))).toEqual(new Set([12]));
    expect(results).toHaveLength(Math.ceil(12 / limit));
  });

  test("gives every selected article once across several pages of note.com", async () => {
    const notes = numbers(1, 30).map((number) =>
      listedNote(number, { status: number % 3 === 0 ? "published" : "draft" }),
    );
    const noteCom = answerPages(fakeNoteCom(), [notes.slice(0, 7), notes.slice(7, 20), notes.slice(20)]);

    const results = await walk({ status: ArticleStatus.DRAFT, limit: 4 });

    expect(idsOf(results)).toEqual(numbers(1, 30).filter((number) => number % 3 !== 0));
    expect(new Set(results.map(({ total }) => total))).toEqual(new Set([20]));
    expect(results).toHaveLength(5);
    expect(noteCom.requests.slice(0, 3).map(({ url }) => url.search)).toEqual(["?page=1", "?page=2", "?page=3"]);
  });

  test("gives an article once that moved to the next page of note.com while the list was read", async () => {
    answerPages(fakeNoteCom(), [
      [listedNote(1), listedNote(2)],
      [listedNote(2), listedNote(3)],
    ]);

    const results = await walk({ limit: 2 });

    expect(idsOf(results)).toEqual([1, 2, 3]);
    expect(results.map(({ total }) => total)).toEqual([3, 3]);
  });

  test("a page after the last is empty", async () => {
    answerPages(fakeNoteCom(), [[listedNote(1)]]);

    expect(await listArticles(session, { page: 2 })).toEqual({ articles: [], total: 1, page: 2, hasMore: false });
  });
});

test.each([{ limit: 0 }, { limit: -1 }, { limit: 11 }, { page: 0 }, { page: -1 }])(
  "%j is refused before any request",
  async (options) => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => listArticles(session, options));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.details).toEqual(options);
    expect(noteCom.calls).toEqual([]);
  },
);

describe("a list that cannot be read to its end (Issue #307)", () => {
  test.each<[string, ListedNote[][], Record<string, number>, string, number]>([
    [
      "an empty page that is not marked last",
      [[listedNote(1)], [], [listedNote(2)]],
      { page: 2, listed_count: 1 },
      "記事の一覧の2ページ目が空なのに最後のページではないため、すべての記事を読めません。",
      2,
    ],
    [
      "more than the maximum of pages",
      numbers(1, 101).map((number) => [listedNote(number)]),
      { max_pages: 100, listed_count: 100 },
      "記事の一覧が100ページを超えたため、すべての記事を読めません。",
      100,
    ],
  ])("throws for %s", async (_id, pages, details, message, requestCount) => {
    const noteCom = answerPages(fakeNoteCom(), pages);

    const error = await noteApiError(() => listArticles(session));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details).toEqual(details);
    expect(error.message).toBe(message);
    expect(noteCom.requestsOf(LIST_CALL)).toHaveLength(requestCount);
  });
});
