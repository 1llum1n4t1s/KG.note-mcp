import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { lockedArticleCount, withArticleLock } from "../../src/api/article_lock.ts";
import {
  deleteAllDrafts,
  deleteDraft,
  previewAllDraftsDeletion,
  previewDraftDeletion,
} from "../../src/api/deletion.ts";
import { NOTE_LIST_MAX_PAGES } from "../../src/api/listing.ts";
import { ErrorCode, TransportError } from "../../src/errors.ts";
import { ArticleStatus } from "../../src/models.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { type FetchFailure, fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { answerPages, LIST_CALL, type ListedNote, listedNote, noteKey, readOf } from "../helpers/note_list.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const KEY = "n1234567890ab";
const READ = readOf(KEY);
const session = createSession({ cookies: { note_gql_auth_token: "test_token", "XSRF-TOKEN": "test_xsrf" } });

const deletionOf = (key: string): string => `DELETE /api/v1/notes/n/${key}`;
const DELETE = deletionOf(KEY);
const DELETED = loadNoteResponse("delete_note.json");

const SINGLE = [
  ["the preview", previewDraftDeletion],
  ["the deletion", deleteDraft],
] as const;
const BULK = [
  ["the preview", previewAllDraftsDeletion],
  ["the deletion", deleteAllDrafts],
] as const;

function answerRead(noteCom: NoteCom, fields: Record<string, unknown> = {}): NoteCom {
  return noteCom.answer(READ, { data: articleFields(fields) });
}

function articleFields(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "12345678",
    key: KEY,
    name: "テスト記事",
    body: "<p>Test content</p>",
    status: "draft",
    hashtag_notes: [],
    ...fields,
  };
}

function noteComWithArticle(fields: Record<string, unknown> = {}): NoteCom {
  return answerRead(fakeNoteCom(), fields).answer(DELETE, DELETED);
}

/** Lists the articles on one page, and answers the deletion of each with success. */
function noteComWithList(...notes: ListedNote[]): NoteCom {
  return answerDeletions(answerPages(fakeNoteCom(), [notes]), notes);
}

function answerDeletions(noteCom: NoteCom, notes: readonly ListedNote[]): NoteCom {
  for (const { key } of notes) noteCom.answer(deletionOf(String(key)), DELETED);
  return noteCom;
}

const deletionsIn = (noteCom: NoteCom): string[] => noteCom.calls.filter((call) => call.startsWith("DELETE"));

describe("previewDraftDeletion", () => {
  test("returns what would be deleted and deletes nothing", async () => {
    const noteCom = noteComWithArticle({ name: "重要な下書き" });

    expect(await previewDraftDeletion(session, KEY)).toEqual({
      articleId: "12345678",
      articleKey: KEY,
      articleTitle: "重要な下書き",
      status: ArticleStatus.DRAFT,
      message: "下書き記事「重要な下書き」を削除しますか？confirm=True を指定して再度呼び出してください。",
    });
    expect(noteCom.calls).toEqual([READ]);
  });
});

describe("deleteDraft", () => {
  test("reads the article again right before it deletes it", async () => {
    const noteCom = noteComWithArticle();

    expect(await deleteDraft(session, KEY)).toEqual({
      success: true,
      articleId: "12345678",
      articleKey: KEY,
      articleTitle: "テスト記事",
      message: `下書き記事「テスト記事」(${KEY})を削除しました。`,
    });
    expect(noteCom.calls).toEqual([READ, READ, DELETE]);
  });

  test("waits for what is done with the article, and deletes nothing that was published meanwhile", async () => {
    const noteCom = noteComWithArticle();
    const publishing = Promise.withResolvers<void>();
    const published = withArticleLock("12345678", async () => {
      await publishing.promise;
      answerRead(noteCom, { status: "published" });
    });
    const deletion = noteApiError(() => deleteDraft(session, KEY));
    await Bun.sleep(20);
    expect(noteCom.calls).toEqual([READ]);

    publishing.resolve();
    await published;

    expect(await deletion).toMatchObject({
      code: ErrorCode.API_ERROR,
      message: "公開済み記事は削除できません。下書きのみ削除可能です。",
      details: { article_key: KEY, status: "published" },
    });
    expect(noteCom.calls).toEqual([READ, READ]);
    expect(lockedArticleCount()).toBe(0);
  });

  test.each<[string, (noteCom: NoteCom) => NoteCom]>([
    ["no answer", (noteCom) => noteCom.fail(READ, "TimeoutError")],
    ["HTTP 500", (noteCom) => noteCom.answerText(READ, "x", 500)],
  ])("deletes nothing if the second reading fails: %s", async (_name, failReading) => {
    const noteCom = noteComWithArticle();
    noteCom.answerWith(READ, () => {
      failReading(noteCom);
      return Response.json({ data: articleFields() });
    });

    const error = await errorOf(Error, () => deleteDraft(session, KEY));

    expect(error.message).not.toContain("削除されたか分かりません");
    expect(noteCom.calls).toEqual([READ, READ]);
  });

  test.each<[FetchFailure, string]>([
    ["TimeoutError", "ReadTimeout"],
    ["ECONNRESET", "ReadError"],
    ["EPROTO", "ReadError"],
    ["Malformed_HTTP_Response", "RemoteProtocolError"],
  ])("tells how to check after a failure in transfer: %s", async (failure, causeType) => {
    noteComWithArticle().fail(DELETE, failure);

    const error = await noteApiError(() => deleteDraft(session, KEY));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.cause).toBeInstanceOf(TransportError);
    expect(error.message).toStartWith(`${causeType}: `);
    expect(error.message).toEndWith(
      `下書き（${KEY}）が削除されたか分かりません。` +
        `note_get_article(article_id='${KEY}') で確かめ、残っていれば削除し直してください。`,
    );
    expect(error.details).toEqual({ article_key: KEY, cause_type: causeType });
  });

  test("tells how to check after an answer that does not tell the result", async () => {
    noteComWithArticle().answerText(DELETE, "<html>Bad Gateway</html>", 502);

    const error = await noteApiError(() => deleteDraft(session, KEY));

    expect(error.message).toBe(
      `Server error. Please try again later. 下書き（${KEY}）が削除されたか分かりません。` +
        `note_get_article(article_id='${KEY}') で確かめ、残っていれば削除し直してください。`,
    );
    expect(error.details).toMatchObject({ article_key: KEY, status_code: 502 });
  });

  test.each<FetchFailure>(["ECONNREFUSED", "ENOTFOUND"])("throws what was not sent as it is: %s", async (failure) => {
    noteComWithArticle().fail(DELETE, failure);

    expect((await errorOf(TransportError, () => deleteDraft(session, KEY))).name).toBe("ConnectError");
  });

  test.each([
    [401, ErrorCode.NOT_AUTHENTICATED],
    [403, ErrorCode.API_ERROR],
    [404, ErrorCode.ARTICLE_NOT_FOUND],
  ])("deletes nothing if reading is refused with HTTP %i", async (status, code) => {
    const noteCom = noteComWithArticle().answer(READ, {}, status);

    expect((await noteApiError(() => deleteDraft(session, KEY))).code).toBe(code);
    expect(noteCom.calls).toEqual([READ]);
  });

  test.each([
    ["false", { result: false }, "result が false"],
    ["no result", {}, "data.result"],
    ["not a boolean", { result: "true" }, "data.result"],
  ])("throws unless note.com answers result true (Issue #470): %s", async (_id, data, expected) => {
    noteComWithArticle().answer(DELETE, { data });

    const error = await noteApiError(() => deleteDraft(session, KEY));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("下書きの削除");
    expect(error.message).toContain(expected);
  });
});

describe.each(SINGLE)("%s of an article that is no draft", (_id, run) => {
  test.each([
    [
      "published",
      ErrorCode.API_ERROR,
      "公開済み記事は削除できません。下書きのみ削除可能です。",
      { article_key: KEY, status: "published" },
    ],
    [
      "private",
      ErrorCode.API_ERROR,
      "下書き以外の記事は削除できません（ステータス: private）。",
      { article_key: KEY, status: "private" },
    ],
    ["deleted", ErrorCode.ARTICLE_NOT_FOUND, "Article has been deleted (status='deleted')", { article_key: KEY }],
  ])("is refused: %s", async (status, code, message, details) => {
    const noteCom = noteComWithArticle({ status });

    const error = await noteApiError(() => run(session, KEY));

    expect(error).toMatchObject({ code, message });
    expect(error.details).toEqual(details);
    expect(noteCom.calls).toEqual([READ]);
  });

  test("is refused: published with draft edits (Issue #465)", async () => {
    const recorded = loadNoteResponse("note_detail_published_draft_edits.json");
    const key = String(recorded.data.key);
    const noteCom = fakeNoteCom().answer(`GET /api/v3/notes/${key}`, recorded);

    await noteApiError(() => run(session, key));

    expect(deletionsIn(noteCom)).toEqual([]);
  });
});

describe("previewAllDraftsDeletion", () => {
  test("returns what would be deleted and deletes nothing", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3));

    expect(await previewAllDraftsDeletion(session)).toEqual({
      totalCount: 3,
      articles: [1, 2, 3].map((number) => ({
        articleId: String(number),
        articleKey: noteKey(number),
        title: `記事${number}`,
      })),
      message:
        "3件の下書き記事を削除しますか？公開済みの記事は対象外です。confirm=True を指定して再度呼び出してください。",
    });
    expect(noteCom.calls).toEqual([LIST_CALL]);
  });

  test("names at most ten drafts", async () => {
    noteComWithList(...Array.from({ length: 11 }, (_, index) => listedNote(index + 1)));

    const { totalCount, articles } = await previewAllDraftsDeletion(session);

    expect([totalCount, articles.length]).toEqual([11, 10]);
  });

  test("accepts an article without a title", async () => {
    noteComWithList(listedNote(1), listedNote(2, { name: undefined }));

    const { articles } = await previewAllDraftsDeletion(session);

    expect(articles.map(({ title }) => title)).toEqual(["記事1", ""]);
  });
});

describe("deleteAllDrafts", () => {
  test("deletes every draft", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2));

    const result = await deleteAllDrafts(session);

    expect(result).toMatchObject({
      success: true,
      totalCount: 2,
      deletedCount: 2,
      failedCount: 0,
      failedArticles: [],
      message: "2件の下書き記事を削除しました。",
    });
    expect(result.deletedArticles.map(({ articleKey }) => articleKey)).toEqual([noteKey(1), noteKey(2)]);
    expect(noteCom.calls).toEqual([
      LIST_CALL,
      readOf(noteKey(1)),
      deletionOf(noteKey(1)),
      readOf(noteKey(2)),
      deletionOf(noteKey(2)),
    ]);
    expect(lockedArticleCount()).toBe(0);
  });

  test("keeps what is no draft any more", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3), listedNote(4));
    noteCom.answer(readOf(noteKey(1)), { data: articleFields({ id: 1, key: noteKey(1), status: "published" }) });
    noteCom.answer(readOf(noteKey(3)), { data: articleFields({ id: 3, key: noteKey(3), status: "private" }) });
    noteCom.answer(deletionOf(noteKey(4)), {}, 403);

    const result = await deleteAllDrafts(session);

    expect(result).toMatchObject({ success: false, totalCount: 4, deletedCount: 1, failedCount: 1 });
    expect(result.keptArticles).toEqual([
      { articleId: "1", articleKey: noteKey(1), title: "記事1", status: ArticleStatus.PUBLISHED },
      { articleId: "3", articleKey: noteKey(3), title: "記事3", status: ArticleStatus.PRIVATE },
    ]);
    expect(result.message).toBe(
      "4件中1件の下書き記事を削除しました。1件の削除に失敗しました。" +
        "2件は下書きではなくなっていたため、削除せずに残しました。",
    );
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(2)), deletionOf(noteKey(4))]);
  });

  test("keeping an article is no failure", async () => {
    const noteCom = noteComWithList(listedNote(1));
    noteCom.answer(readOf(noteKey(1)), { data: articleFields({ id: 1, key: noteKey(1), status: "published" }) });

    expect(await deleteAllDrafts(session)).toMatchObject({
      success: true,
      deletedCount: 0,
      failedCount: 0,
      message: "1件中0件の下書き記事を削除しました。1件は下書きではなくなっていたため、削除せずに残しました。",
    });
    expect(deletionsIn(noteCom)).toEqual([]);
  });

  test("keeps an article that is published while the others are deleted", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2));
    const first = noteCom.hold(deletionOf(noteKey(1)));
    const deletion = deleteAllDrafts(session);
    await first.arrived;
    const publishing = Promise.withResolvers<void>();
    const published = withArticleLock("2", async () => {
      await publishing.promise;
      noteCom.answer(readOf(noteKey(2)), { data: articleFields({ id: 2, key: noteKey(2), status: "published" }) });
    });
    first.release();
    await Bun.sleep(20);
    expect(noteCom.calls).not.toContain(readOf(noteKey(2)));
    publishing.resolve();
    await published;

    expect((await deletion).keptArticles.map(({ articleKey }) => articleKey)).toEqual([noteKey(2)]);
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(1))]);
  });

  test("a draft that note.com refuses to show is left, and the deletion goes on", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2)).answer(readOf(noteKey(1)), {}, 403);

    const result = await deleteAllDrafts(session);

    expect(result.failedArticles).toEqual([
      { articleId: "1", articleKey: noteKey(1), title: "記事1", error: "Access denied." },
    ]);
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(2))]);
  });

  test("goes on after a draft that note.com refuses to delete", async () => {
    noteComWithList(listedNote(1), listedNote(2), listedNote(3)).answer(
      deletionOf(noteKey(2)),
      { error: { code: "x", message: "削除に失敗しました" } },
      500,
    );

    const result = await deleteAllDrafts(session);

    expect(result).toMatchObject({
      success: false,
      totalCount: 3,
      deletedCount: 2,
      failedCount: 1,
      message: "3件中2件の下書き記事を削除しました。1件の削除に失敗しました。",
    });
    expect(result.deletedArticles.map(({ articleKey }) => articleKey)).toEqual([noteKey(1), noteKey(3)]);
    expect(result.failedArticles).toEqual([
      {
        articleId: "2",
        articleKey: noteKey(2),
        title: "記事2",
        error: "Server error. Please try again later. (note.com: 削除に失敗しました)",
      },
    ]);
  });

  test("reports that every deletion failed", async () => {
    const refusal = { error: { code: "x", message: "削除に失敗しました" } };
    noteComWithList(listedNote(1), listedNote(2))
      .answer(deletionOf(noteKey(1)), refusal, 500)
      .answer(deletionOf(noteKey(2)), refusal, 500);

    const result = await deleteAllDrafts(session);

    expect(result).toMatchObject({ success: false, totalCount: 2, deletedCount: 0, failedCount: 2 });
    expect([result.deletedArticles.length, result.failedArticles.length]).toEqual([0, 2]);
  });

  test("a result that is not true is a failure of that draft only (Issue #470)", async () => {
    noteComWithList(listedNote(1), listedNote(2)).answer(deletionOf(noteKey(1)), { data: { result: false } });

    const result = await deleteAllDrafts(session);

    expect(result.success).toBe(false);
    expect(result.failedArticles.map(({ articleKey }) => articleKey)).toEqual([noteKey(1)]);
    expect(result.deletedArticles.map(({ articleKey }) => articleKey)).toEqual([noteKey(2)]);
  });
});

describe.each(BULK)("%s of all drafts", (_id, run) => {
  const deletes = run === deleteAllDrafts;

  test.each([
    ["no article", []],
    ["published articles only (Issue #465)", [listedNote(1, { status: "published" })]],
  ])("has nothing to delete with %s", async (_case, notes) => {
    const noteCom = noteComWithList(...notes);

    expect(await run(session)).toMatchObject({ totalCount: 0, message: "削除対象の下書きがありません。" });
    expect(noteCom.calls).toEqual([LIST_CALL]);
  });

  test("has an empty result with no article", async () => {
    noteComWithList();

    expect(await run(session)).toEqual({
      totalCount: 0,
      message: "削除対象の下書きがありません。",
      ...(deletes
        ? { success: true, deletedCount: 0, failedCount: 0, deletedArticles: [], failedArticles: [], keptArticles: [] }
        : { articles: [] }),
    });
  });

  test.each(["id", "key"])("stops at an article without its %s", async (missing) => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2, { [missing]: undefined }));

    const error = await noteApiError(() => run(session));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain(`data.notes.1.${missing}`);
    expect(deletionsIn(noteCom)).toEqual([]);
  });

  test("stops at an unknown status before any deletion (Issue #465)", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2, { status: "reserved" }));

    expect((await noteApiError(() => run(session))).message).toContain("data.notes.1.status");
    expect(deletionsIn(noteCom)).toEqual([]);
  });

  test("counts a draft once that is on two pages", async () => {
    const noteCom = answerPages(fakeNoteCom(), [
      [listedNote(1), listedNote(2)],
      [listedNote(2), listedNote(3)],
    ]);
    answerDeletions(noteCom, [listedNote(1), listedNote(2), listedNote(3)]);

    expect((await run(session)).totalCount).toBe(3);
    expect(deletionsIn(noteCom)).toEqual(deletes ? [1, 2, 3].map((number) => deletionOf(noteKey(number))) : []);
  });

  test("reads the pages up to the one marked last (Issue #307)", async () => {
    const pages = [[listedNote(1)], [listedNote(2)]];
    const noteCom = answerDeletions(answerPages(fakeNoteCom(), pages), pages.flat());

    expect((await run(session)).totalCount).toBe(2);
    expect(noteCom.requestsOf(LIST_CALL).map(({ url }) => url.searchParams.get("page"))).toEqual(["1", "2"]);
    expect(deletionsIn(noteCom)).toEqual(deletes ? [deletionOf(noteKey(1)), deletionOf(noteKey(2))] : []);
  });

  test.each([
    [
      "more pages than the maximum",
      Array.from({ length: NOTE_LIST_MAX_PAGES }, (_, index) => [listedNote(index + 1)]),
      `記事の一覧が${NOTE_LIST_MAX_PAGES}ページを超えたため`,
      { max_pages: NOTE_LIST_MAX_PAGES, listed_count: NOTE_LIST_MAX_PAGES },
    ],
    [
      "an empty page that is not marked last",
      [[listedNote(1)], []],
      "記事の一覧の2ページ目が空なのに最後のページではないため",
      { page: 2, listed_count: 1 },
    ],
  ])("deletes nothing with %s (Issue #307)", async (_case, pages, reason, details) => {
    const noteCom = answerPages(fakeNoteCom(), pages, false);

    const error = await noteApiError(() => run(session));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(
      `${reason}、すべての記事を読めません。削除は行っていません。note_delete_draft で個別に削除してください。`,
    );
    expect(error.details).toEqual(details);
    expect(noteCom.calls).toEqual(pages.map(() => LIST_CALL));
  });
});

describe("drafts in a mixed list (Issue #465)", () => {
  const pages = [
    [
      listedNote(1, { status: "published", noteDraft: null }),
      listedNote(2, { noteDraft: { name: "変更後2" } }),
      listedNote(3, { status: "published", noteDraft: { name: "変更後3" } }),
    ],
    [listedNote(4, { status: "private" }), listedNote(5, { status: "deleted" }), listedNote(6)],
  ];

  test("only they are deleted", async () => {
    const noteCom = answerDeletions(answerPages(fakeNoteCom(), pages), pages.flat());

    expect(await deleteAllDrafts(session)).toMatchObject({ totalCount: 2, deletedCount: 2, failedCount: 0 });
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(2)), deletionOf(noteKey(6))]);
  });

  test("the preview names them by the title of the draft edits (Issue #319)", async () => {
    answerPages(fakeNoteCom(), pages);

    const { totalCount, articles } = await previewAllDraftsDeletion(session);

    expect(totalCount).toBe(2);
    expect(articles.map(({ articleKey, title }) => [articleKey, title])).toEqual([
      [noteKey(2), "変更後2"],
      [noteKey(6), "記事6"],
    ]);
  });
});

describe("a bulk deletion that is cancelled", () => {
  const STOPPED = "呼び出しの取り消しかサーバーの終了のため、";

  test("waits for the deletion that was sent, and reports what was done and what is left", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3), listedNote(4), listedNote(5));
    noteCom.answer(readOf(noteKey(1)), { data: articleFields({ id: 1, key: noteKey(1), status: "published" }) });
    noteCom.answer(deletionOf(noteKey(2)), {}, 403);
    const sent = noteCom.hold(deletionOf(noteKey(3)));
    const cancel = new AbortController();
    const deletion = noteApiError(() => deleteAllDrafts(session, cancel.signal));
    await sent.arrived;

    cancel.abort();
    sent.release();

    const error = await deletion;
    expect(error.message).toBe(
      `${STOPPED}下書き5件の削除を中断しました。2件は削除していません。\n\n` +
        `削除成功:\n  - 記事3 (キー: ${noteKey(3)})\n\n` +
        `下書きではなくなっていたため残した記事:\n  - 記事1 (キー: ${noteKey(1)})\n\n` +
        "削除失敗:\n  - 記事2: Access denied.",
    );
    expect(error.details).toEqual({
      cause_type: "AbortError",
      total_count: 5,
      deleted_article_keys: [noteKey(3)],
      failed_articles: [{ article_key: noteKey(2), title: "記事2", error: "Access denied." }],
      kept_articles: [{ article_key: noteKey(1), title: "記事1", status: "published" }],
      remaining_count: 2,
    });
    expect(noteCom.calls).not.toContain(readOf(noteKey(4)));
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(2)), deletionOf(noteKey(3))]);
  });

  test("does not wait for the reading of a draft, and does not delete it", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2));
    const reading = noteCom.hold(readOf(noteKey(1)));
    const cancel = new AbortController();
    const deletion = noteApiError(() => deleteAllDrafts(session, cancel.signal));
    await reading.arrived;

    cancel.abort();

    expect((await deletion).message).toBe(`${STOPPED}下書き2件の削除を中断しました。2件は削除していません。`);
    reading.release();
    await Bun.sleep(20);
    expect(deletionsIn(noteCom)).toEqual([]);
    expect(lockedArticleCount()).toBe(0);
  });

  test("does not delete a draft whose lock it waited for", async () => {
    const noteCom = noteComWithList(listedNote(1));
    const saving = Promise.withResolvers<void>();
    const save = withArticleLock("1", () => saving.promise);
    const cancel = new AbortController();
    const deletion = noteApiError(() => deleteAllDrafts(session, cancel.signal));
    await Bun.sleep(20);

    cancel.abort();
    saving.resolve();
    await save;

    expect((await deletion).details).toMatchObject({ deleted_article_keys: [], remaining_count: 1 });
    expect(noteCom.calls).toEqual([LIST_CALL]);
  });

  test("reads no further page of the list", async () => {
    const noteCom = answerPages(fakeNoteCom(), [[listedNote(1)], [listedNote(2)]]);
    const reading = noteCom.hold(LIST_CALL);
    const cancel = new AbortController();
    const deletion = errorOf(Error, () => deleteAllDrafts(session, cancel.signal));
    await reading.arrived;

    cancel.abort();

    expect((await deletion).name).toBe("AbortError");
    reading.release();
    await Bun.sleep(20);
    expect(noteCom.calls).toEqual([LIST_CALL]);
  });

  test("does not hide that the result of the last deletion is unknown", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2)).fail(deletionOf(noteKey(1)), "TimeoutError");
    const sent = noteCom.hold(deletionOf(noteKey(1)));
    const cancel = new AbortController();
    const deletion = noteApiError(() => deleteAllDrafts(session, cancel.signal));
    await sent.arrived;

    cancel.abort();
    sent.release();

    const error = await deletion;
    expect(error.message).toContain("この下書きは削除されたか分かりません。1件は削除していません。");
    expect(error.details).toMatchObject({ interrupted_article_key: noteKey(1), remaining_count: 1 });
  });

  test("returns the result if nothing is left, and logs it: the client does not get it", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3));
    noteCom.answer(readOf(noteKey(1)), { data: articleFields({ id: 1, key: noteKey(1), status: "published" }) });
    noteCom.answer(deletionOf(noteKey(2)), { reason: "秘密" }, 422);
    const sent = noteCom.hold(deletionOf(noteKey(3)));
    const logs = captureLogs();
    const cancel = new AbortController();
    const deletion = deleteAllDrafts(session, cancel.signal);
    await sent.arrived;

    cancel.abort();
    sent.release();

    expect(await deletion).toMatchObject({ deletedCount: 1, failedCount: 1 });
    expect(logs.text).toContain(
      "3件中1件の下書き記事を削除しました。1件の削除に失敗しました。1件は下書きではなくなっていたため、削除せずに残しました。\n\n" +
        `削除成功:\n  - 記事3 (キー: ${noteKey(3)})\n\n` +
        `下書きではなくなっていたため残した記事:\n  - 記事1 (キー: ${noteKey(1)})\n\n` +
        "削除失敗:\n  - 記事2: API request failed with status 422.",
    );
    expect(logs.text).not.toContain("秘密");
  });

  test("logs nothing if it is not cancelled", async () => {
    noteComWithList(listedNote(1));
    const logs = captureLogs();

    await deleteAllDrafts(session, new AbortController().signal);

    expect(logs.text).toBe("");
  });
});

describe("a bulk deletion stopped by a failure in transfer (Issue #374)", () => {
  const TIMED_OUT = "ReadTimeout: The request timed out";

  test("reports what was deleted and what is left", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3)).fail(
      deletionOf(noteKey(2)),
      "TimeoutError",
    );

    const error = await noteApiError(() => deleteAllDrafts(session));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.cause).toBeInstanceOf(TransportError);
    expect(error.details).toEqual({
      cause_type: "ReadTimeout",
      total_count: 3,
      interrupted_article_key: noteKey(2),
      deleted_article_keys: [noteKey(1)],
      failed_articles: [],
      kept_articles: [],
      remaining_count: 1,
    });
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(1)), deletionOf(noteKey(2))]);
    expect(error.message).toBe(
      `${TIMED_OUT}。下書き3件のうち「記事2」(${noteKey(2)})の削除中に失敗したため中断しました。` +
        "この下書きは削除されたか分かりません。1件は削除していません。\n\n" +
        `削除成功:\n  - 記事1 (キー: ${noteKey(1)})`,
    );
  });

  test("stops at an answer that does not tell whether the draft was deleted", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3));
    noteCom.answerText(deletionOf(noteKey(2)), "<title>秘密</title>", 302);

    const error = await noteApiError(() => deleteAllDrafts(session));

    const stopped =
      ` 下書き3件のうち「記事2」(${noteKey(2)})の削除中に失敗したため中断しました。` +
      "この下書きは削除されたか分かりません。1件は削除していません。\n\n" +
      `削除成功:\n  - 記事1 (キー: ${noteKey(1)})`;
    expect(error.message).toBe(`API request failed with status 302.${stopped}`);
    expect(error.userMessage).toBe(`API request failed with status 302. Response: <title>秘密</title>${stopped}`);
    expect(error.details).toMatchObject({
      status_code: 302,
      interrupted_article_key: noteKey(2),
      deleted_article_keys: [noteKey(1)],
      failed_articles: [],
      remaining_count: 1,
    });
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(1)), deletionOf(noteKey(2))]);
  });

  test("a draft whose state is not known is not deleted", async () => {
    const noteCom = noteComWithList(listedNote(1), listedNote(2), listedNote(3), listedNote(4));
    noteCom.answer(readOf(noteKey(1)), { data: articleFields({ id: 1, key: noteKey(1), status: "published" }) });
    noteCom.fail(readOf(noteKey(3)), "TimeoutError");

    const error = await noteApiError(() => deleteAllDrafts(session));

    expect(error.message).toBe(
      `${TIMED_OUT}。下書き4件のうち「記事3」(${noteKey(3)})の状態を確かめられなかったため中断しました。` +
        "この下書きは削除していません。1件は削除していません。\n\n" +
        `削除成功:\n  - 記事2 (キー: ${noteKey(2)})\n\n` +
        `下書きではなくなっていたため残した記事:\n  - 記事1 (キー: ${noteKey(1)})`,
    );
    expect(error.details).toMatchObject({
      interrupted_article_key: noteKey(3),
      deleted_article_keys: [noteKey(2)],
      kept_articles: [{ article_key: noteKey(1), title: "記事1", status: "published" }],
      remaining_count: 1,
    });
    expect(deletionsIn(noteCom)).toEqual([deletionOf(noteKey(2))]);
  });

  test("reports the drafts that note.com refused to delete before", async () => {
    noteComWithList(listedNote(1), listedNote(2), listedNote(3), listedNote(4))
      .answer(deletionOf(noteKey(1)), { reason: "秘密" }, 422)
      .fail(deletionOf(noteKey(3)), "ECONNREFUSED");

    const error = await noteApiError(() => deleteAllDrafts(session));

    const refusal = "API request failed with status 422.";
    const quotingBody = `${refusal} Response: {"reason":"秘密"}`;
    expect(error.message).toStartWith(
      "ConnectError: Unable to connect. Is the computer able to access the url?。" +
        `下書き4件のうち「記事3」(${noteKey(3)})の削除を送れなかったため中断しました。この下書きは削除していません。` +
        "1件は削除していません。\n\n",
    );
    expect(error.details).toMatchObject({
      deleted_article_keys: [noteKey(2)],
      failed_articles: [{ article_key: noteKey(1), title: "記事1", error: quotingBody }],
      interrupted_article_key: noteKey(3),
      remaining_count: 1,
    });
    const lists = `削除成功:\n  - 記事2 (キー: ${noteKey(2)})\n\n削除失敗:\n  - 記事1: `;
    expect(error.message).toEndWith(lists + refusal);
    expect(error.userMessage).toEndWith(lists + quotingBody);
  });

  test("lists no deletion if the first one failed", async () => {
    noteComWithList(listedNote(1), listedNote(2)).fail(deletionOf(noteKey(1)), "TimeoutError");

    const error = await noteApiError(() => deleteAllDrafts(session));

    expect(error.details).toMatchObject({ deleted_article_keys: [], remaining_count: 1 });
    expect(error.message).toBe(
      `${TIMED_OUT}。下書き2件のうち「記事1」(${noteKey(1)})の削除中に失敗したため中断しました。` +
        "この下書きは削除されたか分かりません。1件は削除していません。",
    );
  });
});
