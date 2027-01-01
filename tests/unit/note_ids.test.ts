import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import {
  fetchDraftDetail,
  fetchNoteDetail,
  isNumericId,
  requireArticleKey,
  resolveNumericId,
} from "../../src/api/note_ids.ts";
import { ErrorCode } from "../../src/errors.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const KEY = "n65f7c5929080";
const ID = "194309928";
const READ = `GET /api/v3/notes/${KEY}`;
const session = createSession();

describe("requireArticleKey", () => {
  test("accepts an article key", () => {
    expect(() => requireArticleKey(KEY)).not.toThrow();
  });

  test("names the key format for a numeric ID (Issue #154)", async () => {
    const error = await noteApiError(() => requireArticleKey(ID));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toBe(
      `Numeric article ID '${ID}' is not supported. Please use the article key format (e.g., 'n1234567890ab'). ` +
        "You can get the article key from note_create_draft or note_list_articles.",
    );
    expect(error.details).toEqual({ article_id: ID });
  });

  test.each(["", "abc", "N65F7C5929080", "n65f7c59-29080", "n", `${KEY}\n`])("refuses %p", async (articleId) => {
    const error = await noteApiError(() => requireArticleKey(articleId));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
  });
});

describe("fetchNoteDetail", () => {
  test("returns the detail of the key", async () => {
    const noteCom = fakeNoteCom().answer(READ, loadNoteResponse("note_detail.json"));

    const detail = await fetchNoteDetail(session, KEY);

    expect(detail).toMatchObject({ key: KEY, status: "draft" });
    expect(noteCom.requestOf(READ).url.search).toBe("");
  });

  test("a deleted article is not found (Issue #209)", async () => {
    const body = loadNoteResponse("note_detail.json");
    body.data.status = "deleted";
    fakeNoteCom().answer(READ, body);

    const error = await noteApiError(() => fetchNoteDetail(session, KEY));

    expect(error.code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
    expect(error.message).toBe("Article has been deleted (status='deleted')");
    expect(error.details).toEqual({ article_key: KEY });
  });

  test("a missing field is named", async () => {
    const body = loadNoteResponse("note_detail.json");
    delete body.data.id;
    fakeNoteCom().answer(READ, body);

    const error = await noteApiError(() => fetchNoteDetail(session, KEY));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toContain("data.id");
  });

  test("a numeric ID is refused before any request", async () => {
    const noteCom = fakeNoteCom();

    const error = await noteApiError(() => fetchNoteDetail(session, ID));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(noteCom.calls).toEqual([]);
  });
});

describe("fetchDraftDetail (Issue #457)", () => {
  test("reads the draft edits with their embeds", async () => {
    const body = loadNoteResponse("note_detail_draft_true_draft.json");
    const key = String(body.data.key);
    const noteCom = fakeNoteCom().answer(`GET /api/v3/notes/${key}`, body);

    const detail = await fetchDraftDetail(session, key);

    expect(detail.embedded_contents.length).toBeGreaterThan(0);
    expect(noteCom.requestOf(`GET /api/v3/notes/${key}`).url.search).toBe("?draft=true");
  });

  test("a deleted article is not found", async () => {
    const body = loadNoteResponse("note_detail_draft_true_deleted.json");
    const key = String(body.data.key);
    fakeNoteCom().answer(`GET /api/v3/notes/${key}`, body);

    expect((await noteApiError(() => fetchDraftDetail(session, key))).code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
  });
});

describe("resolveNumericId", () => {
  test("returns a numeric ID without a request", async () => {
    const noteCom = fakeNoteCom();

    expect(await resolveNumericId(session, ID)).toBe(ID);
    expect(noteCom.calls).toEqual([]);
  });

  test("reads the ID of an article key", async () => {
    fakeNoteCom().answer(READ, loadNoteResponse("note_detail.json"));

    expect(await resolveNumericId(session, KEY)).toBe(ID);
  });

  test.each(["not-an-id", "１２３", "12²"])("refuses %p (Issue #474)", async (articleId) => {
    expect(isNumericId(articleId)).toBe(false);
    const error = await noteApiError(() => resolveNumericId(session, articleId));

    expect(error.code).toBe(ErrorCode.INVALID_INPUT);
    expect(error.message).toStartWith("Invalid article ID format");
  });
});
