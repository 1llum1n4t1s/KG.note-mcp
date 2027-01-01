import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import type { ZodType } from "zod";
import {
  accessTokenResponse,
  actionResultResponse,
  articleFromCreated,
  articleFromDetail,
  articleFromListItem,
  attachmentUploadResponse,
  createNoteResponse,
  currentUserResponse,
  draftBody,
  draftDetailResponse,
  draftTitle,
  externalEmbedResponse,
  extractNoteError,
  eyecatchUploadResponse,
  isPaid,
  type NoteDetail,
  noteDetailResponse,
  noteEmbedResponse,
  noteListResponse,
  parseResponse,
  presignedPostResponse,
  publishUpdateResponse,
  REQUIRED_PRESIGNED_FIELDS,
  raiseForNoteError,
  requireResultTrue,
} from "../../src/api/responses.ts";
import { ErrorCode } from "../../src/errors.ts";
import type { Article } from "../../src/models.ts";
import { changed, itemOf, loadNoteBody } from "../helpers/fixtures.ts";
import { noteApiError } from "../helpers/rejection.ts";

const OPERATION = "テスト用の操作";

describe("extractNoteError", () => {
  test.each([
    ["message", { error: { code: "not_found", message: "ユーザーが見つかりません" } }, "ユーザーが見つかりません"],
    ["code without a message", { error: { code: "invalid_param" } }, "invalid_param"],
    ["code with an empty message", { error: { code: "invalid_param", message: "" } }, "invalid_param"],
    ["string", { error: "filter is missing" }, "filter is missing"],
  ])("returns the %s", (_id, body, expected) => {
    expect(extractNoteError(body)).toBe(expected);
  });

  test.each([
    [{ data: { id: 1 } }],
    [{ error: {} }],
    [{ error: { code: "" } }],
    [{ error: { code: 1 } }],
    [{ error: { message: "" } }],
    [{ error: { message: 1 } }],
    [{ error: "" }],
    [{ error: null }],
    ["not a dict"],
    [null],
    [[{ error: { message: "in a list" } }]],
  ])("returns null for %j", (body) => {
    expect(extractNoteError(body)).toBeNull();
  });
});

describe("parseResponse", () => {
  test("an error body is an error with its message and the operation", async () => {
    const body = loadNoteBody("current_user_unauthenticated.json");

    const error = await noteApiError(() => parseResponse(currentUserResponse, body, OPERATION));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(`${OPERATION}に失敗しました: ユーザーが見つかりません`);
  });

  test("a missing field is named with the operation and its path", async () => {
    const body = changed(loadNoteBody("note_detail.json"), ["data", "id"]);

    const error = await noteApiError(() => parseResponse(noteDetailResponse, body, OPERATION));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toStartWith(
      `${OPERATION}の応答が想定と違います（note.com の仕様が変わった可能性があります）: data.id: `,
    );
    expect(error.details).toEqual({ operation: OPERATION, fields: ["data.id"], response: body });
  });

  test("a missing data wrapper is reported", async () => {
    const error = await noteApiError(() => parseResponse(actionResultResponse, {}, OPERATION));

    expect(error.details.fields).toEqual(["data"]);
  });

  test("an empty required string is refused", async () => {
    const body = changed(loadNoteBody("note_detail.json"), ["data", "key"], "");

    expect((await noteApiError(() => parseResponse(noteDetailResponse, body, OPERATION))).message).toContain(
      "data.key",
    );
  });

  test("unknown fields are ignored", () => {
    const body = changed(loadNoteBody("draft_save.json"), ["data", "field_added_by_note_com"], { a: 1 });

    expect(parseResponse(actionResultResponse, body, OPERATION).data).toEqual({ result: true });
  });

  test("a body that is no object is refused", async () => {
    const error = await noteApiError(() => parseResponse(actionResultResponse, ["unexpected"], OPERATION));

    expect(error.message).toContain(`${OPERATION}の応答が想定と違います`);
    expect(error.message).toContain(": (本文): ");
  });
});

describe("raiseForNoteError", () => {
  test("lets a recorded body pass", () => {
    expect(() => raiseForNoteError(loadNoteBody("create_note.json"), OPERATION)).not.toThrow();
  });

  test("lets an error string in data pass: it may be a field of the result (Issue #500)", () => {
    expect(() => raiseForNoteError({ data: { error: "a" } }, OPERATION)).not.toThrow();
  });

  test("throws for an error body", async () => {
    const error = await noteApiError(() => raiseForNoteError({ error: { message: "削除できません" } }, OPERATION));

    expect(error.message).toBe(`${OPERATION}に失敗しました: 削除できません`);
  });
});

describe("requireResultTrue", () => {
  test("passes for true only", async () => {
    expect(() => requireResultTrue({ data: { result: true } }, OPERATION)).not.toThrow();
    const error = await noteApiError(() => requireResultTrue({ data: { result: false } }, OPERATION));
    expect(error.message).toBe(`${OPERATION}に失敗しました。note.com の応答の result が false です。`);
  });

  test.each(["true", 1, null])("%p is not read as true", async (result) => {
    const error = await noteApiError(() => requireResultTrue({ data: { result } }, OPERATION));

    expect(error.details.fields).toEqual(["data.result"]);
  });
});

const REQUIRED_ITEMS: readonly [name: string, schema: ZodType, fixture: string, path: string][] = [
  ["noteDetail", noteDetailResponse, "note_detail.json", "data.id"],
  ["noteDetail", noteDetailResponse, "note_detail.json", "data.key"],
  ["noteDetail", noteDetailResponse, "note_detail.json", "data.status"],
  ["noteDetail", noteDetailResponse, "note_detail.json", "data.hashtag_notes"],
  ["draftDetail", draftDetailResponse, "note_detail_draft_true_draft.json", "data.embedded_contents"],
  ["draftDetail", draftDetailResponse, "note_detail_draft_true_draft.json", "data.embedded_contents.0.key"],
  ["createNote", createNoteResponse, "create_note.json", "data.id"],
  ["createNote", createNoteResponse, "create_note.json", "data.key"],
  ["actionResult", actionResultResponse, "draft_save.json", "data.result"],
  ["actionResult", actionResultResponse, "delete_note.json", "data.result"],
  ["noteList", noteListResponse, "note_list.json", "data.notes"],
  ["noteList", noteListResponse, "note_list.json", "data.totalCount"],
  ["noteList", noteListResponse, "note_list.json", "data.isLastPage"],
  ["noteList", noteListResponse, "note_list.json", "data.notes.0.id"],
  ["noteList", noteListResponse, "note_list.json", "data.notes.0.key"],
  ["noteList", noteListResponse, "note_list.json", "data.notes.0.status"],
  ["accessToken", accessTokenResponse, "access_token.json", "data.preview_access_token"],
  ["eyecatchUpload", eyecatchUploadResponse, "eyecatch_upload.json", "data.url"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.attachment_key"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.size"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.filename"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.embedded_content_key"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.html_for_embed"],
  ["attachmentUpload", attachmentUploadResponse, "attachment_upload.json", "data.type"],
  ["presignedPost", presignedPostResponse, "presigned_post.json", "data.action"],
  ["presignedPost", presignedPostResponse, "presigned_post.json", "data.url"],
  ["presignedPost", presignedPostResponse, "presigned_post.json", "data.post"],
  ["noteEmbed", noteEmbedResponse, "note_embed.json", "data.embedded_content.key"],
  ["noteEmbed", noteEmbedResponse, "note_embed.json", "data.embedded_content.html_for_embed"],
  ["externalEmbed", externalEmbedResponse, "external_embed.json", "data.key"],
  ["externalEmbed", externalEmbedResponse, "external_embed.json", "data.html_for_embed"],
  ["currentUser", currentUserResponse, "current_user.json", "data.id"],
  ["currentUser", currentUserResponse, "current_user.json", "data.urlname"],
];

describe("recorded responses", () => {
  const checkedForValidityOnly = ["published", "published_edits", "deleted"].map(
    (kind) => ["draftDetail", draftDetailResponse, `note_detail_draft_true_${kind}.json`] as const,
  );
  const recorded = new Map(
    [...REQUIRED_ITEMS, ...checkedForValidityOnly].map(
      ([name, schema, fixture]) => [`${name} ${fixture}`, { schema, fixture }] as const,
    ),
  );

  test.each([...recorded])("%s is valid", (_id, { schema, fixture }) => {
    expect(() => parseResponse(schema, loadNoteBody(fixture), OPERATION)).not.toThrow();
  });

  test.each(REQUIRED_ITEMS)("%s: %p of %s needs %s", async (_name, schema, fixture, path) => {
    const body = changed(loadNoteBody(fixture), path.split("."));

    const error = await noteApiError(() => parseResponse(schema, body, OPERATION));

    expect(error.message).toContain(OPERATION);
    expect(error.details.fields).toEqual([path]);
    expect(error.message).toContain(`${path}: `);
  });
});

describe("a created note", () => {
  const created = (body: unknown): Article =>
    articleFromCreated(parseResponse(createNoteResponse, body, OPERATION).data);

  test.each(["", null, "draft"])("the status %p means a draft", (status) => {
    expect(created(changed(loadNoteBody("create_note.json"), ["data", "status"], status)).status).toBe("draft");
  });

  test("no status means a draft", () => {
    expect(created(changed(loadNoteBody("create_note.json"), ["data", "status"])).status).toBe("draft");
  });

  test("the recorded status is empty", () => {
    expect(itemOf(loadNoteBody("create_note.json"), "data", "status")).toBe("");
  });

  test("another status is refused", async () => {
    const body = changed(loadNoteBody("create_note.json"), ["data", "status"], "published");

    expect((await noteApiError(() => created(body))).message).toContain("data.status");
  });

  test("the article has the IDs of the response and no body", () => {
    const body = loadNoteBody("create_note.json");

    expect(created(body)).toMatchObject({
      id: String(itemOf(body, "data", "id")),
      key: itemOf(body, "data", "key"),
      title: itemOf(body, "data", "name"),
      body: "",
    });
  });

  test("the response has no tags, even when tags were sent (Issue #321)", () => {
    expect(created(loadNoteBody("create_note_with_tags.json")).tags).toEqual([]);
  });
});

describe("a presigned post", () => {
  test("its fields keep their order, unknown ones too (Issue #267)", () => {
    const body = loadNoteBody("presigned_post.json");

    const { post } = parseResponse(presignedPostResponse, body, OPERATION).data;

    expect(Object.entries(post)).toEqual(Object.entries(Object(itemOf(body, "data", "post"))));
    expect(post).toHaveProperty("x-amz-security-token");
  });

  test.each([...REQUIRED_PRESIGNED_FIELDS])("a missing %s is named", async (field) => {
    const body = changed(loadNoteBody("presigned_post.json"), ["data", "post", field]);

    const error = await noteApiError(() => parseResponse(presignedPostResponse, body, OPERATION));

    expect(error.message).toEndWith(`data.post: missing S3 field(s): ${field}`);
  });
});

describe("a published update (Issue #322)", () => {
  test("the recorded response is read", () => {
    const { data } = parseResponse(publishUpdateResponse, loadNoteBody("publish_text_note.json"), OPERATION);

    expect(data).toEqual({ key: "nd564208e9422", status: "published" });
  });

  test.each(["key", "status"])("a missing %s fails", async (field) => {
    const body = changed(loadNoteBody("publish_text_note.json"), ["data", field]);

    const error = await noteApiError(() => parseResponse(publishUpdateResponse, body, OPERATION));

    expect(error.message).toContain(`data.${field}`);
  });
});

function detailWith(data: Record<string, unknown>): NoteDetail {
  const base = { id: 123, key: "n123abc", status: "draft", hashtag_notes: [] };
  return parseResponse(noteDetailResponse, { data: { ...base, ...data } }, OPERATION).data;
}

function recordedArticle(fixture: string): Article {
  return articleFromDetail(parseResponse(noteDetailResponse, loadNoteBody(fixture), OPERATION).data);
}

describe("the article of a detail", () => {
  test("has the fields of the recorded detail", () => {
    const body = loadNoteBody("note_detail.json");

    expect(recordedArticle("note_detail.json")).toMatchObject({
      id: String(itemOf(body, "data", "id")),
      key: itemOf(body, "data", "key"),
      status: "draft",
      title: itemOf(body, "data", "name"),
      url: itemOf(body, "data", "note_url"),
      tags: [],
    });
  });

  test.each(["note_detail_published.json", "note_detail_published_draft_edits.json"])(
    "has the tags of hashtag_notes (Issue #321): %s",
    (fixture) => {
      expect(recordedArticle(fixture).tags).toEqual(["e2etest318"]);
    },
  );

  test("its tags keep their order and lose the mark", () => {
    const detail = detailWith({
      hashtag_notes: [{ hashtag: { name: "#python" } }, { hashtag: { name: "programming" } }],
    });

    expect(articleFromDetail(detail).tags).toEqual(["python", "programming"]);
  });

  test.each([{}, { hashtag: null }, { hashtag: {} }, { hashtag: { name: null } }, { hashtag: { name: "" } }])(
    "a tag without a name is refused: %j",
    async (entry) => {
      const error = await noteApiError(() => detailWith({ hashtag_notes: [entry] }));

      expect(error.message).toContain("data.hashtag_notes.0");
    },
  );

  test("may have an empty body", () => {
    expect(articleFromDetail(detailWith({ body: "" })).body).toBe("");
  });

  test("may be deleted (Issue #209, #321)", () => {
    expect(articleFromDetail(detailWith({ status: "deleted" })).status).toBe("deleted");
    expect(recordedArticle("note_detail_deleted.json").status).toBe("deleted");
  });

  test("an unknown status is refused", async () => {
    expect((await noteApiError(() => detailWith({ status: "archived" }))).message).toContain("data.status");
  });

  test("has the draft edits of a published article (Issue #318)", () => {
    const body = loadNoteBody("note_detail_published_draft_edits.json");

    expect(recordedArticle("note_detail_published_draft_edits.json")).toMatchObject({
      title: itemOf(body, "data", "note_draft", "name"),
      body: itemOf(body, "data", "note_draft", "body"),
      status: "published",
    });
  });

  test("has the published title and body without draft edits (Issue #318)", () => {
    const body = loadNoteBody("note_detail_published.json");

    expect(recordedArticle("note_detail_published.json")).toMatchObject({
      title: itemOf(body, "data", "name"),
      body: itemOf(body, "data", "body"),
    });
  });
});

describe("the title and body of the draft edits (Issue #261)", () => {
  test("come before those of the article", () => {
    const detail = detailWith({
      name: "Old",
      body: "<p>sanitized</p>",
      note_draft: { name: "New", body: "<h2>full</h2>" },
    });

    expect(draftTitle(detail)).toBe("New");
    expect(draftBody(detail)).toBe("<h2>full</h2>");
    expect(articleFromDetail(detail).title).toBe("New");
  });

  test("are those of the article without draft edits", () => {
    const detail = detailWith({ name: "Title", body: "<p>b</p>" });

    expect(draftTitle(detail)).toBe("Title");
    expect(draftBody(detail)).toBe("<p>b</p>");
  });

  test("an emptied body of the draft edits stays empty", () => {
    const detail = detailWith({ body: "<p>published</p>", note_draft: { body: "" } });

    expect(draftBody(detail)).toBe("");
    expect(articleFromDetail(detail).body).toBe("");
  });

  test.each([{ note_draft: { body: null } }, { note_draft: {} }, { note_draft: null }])(
    "the article's body is used with %j",
    (draft) => {
      expect(draftBody(detailWith({ body: "<p>b</p>", ...draft }))).toBe("<p>b</p>");
    },
  );

  test.each([null, ""])("the draft name %p leaves the article's title", (name) => {
    expect(draftTitle(detailWith({ name: "Title", note_draft: { name, body: "<p>x</p>" } }))).toBe("Title");
  });

  test("the title is empty without any", () => {
    expect(draftTitle(detailWith({ name: "", note_draft: { name: null } }))).toBe("");
  });
});

test.each([
  [{}, false],
  [{ price: 0, separator: null, note_draft: { separator: null } }, false],
  [{ price: 100 }, true],
  [{ separator: "a" }, true],
  [{ note_draft: { separator: "a" } }, true],
])("isPaid of %j is %p", (data, expected) => {
  expect(isPaid(detailWith(data))).toBe(expected);
});

describe("the article of a list", () => {
  const articlesOf = (body: unknown): readonly Article[] =>
    parseResponse(noteListResponse, body, OPERATION).data.notes.map(articleFromListItem);

  const listOf = (note: Record<string, unknown>): unknown => ({
    data: { notes: [{ id: 1, key: "n1", status: "draft", ...note }], totalCount: 1, isLastPage: true },
  });

  test("has the fields of the recorded list", () => {
    const body = loadNoteBody("note_list.json");

    const { data } = parseResponse(noteListResponse, body, OPERATION);

    expect(data.totalCount).toBe(Number(itemOf(body, "data", "totalCount")));
    expect(data.isLastPage).toBe(Boolean(itemOf(body, "data", "isLastPage")));
    expect(articlesOf(body)[0]).toMatchObject({
      id: String(itemOf(body, "data", "notes", 0, "id")),
      key: itemOf(body, "data", "notes", 0, "key"),
    });
  });

  test("has the title of the draft edits (Issue #319)", () => {
    const body = loadNoteBody("note_list.json");
    const index = articlesOf(body).findIndex(({ key }) => key === "n65f7c5929080");
    const draftName = itemOf(body, "data", "notes", index, "noteDraft", "name");

    expect(itemOf(body, "data", "notes", index, "name")).not.toBe(draftName);
    expect(articlesOf(body)[index]?.title).toBe(String(draftName));
  });

  test("has the title of the draft edits when its name is empty", () => {
    expect(articlesOf(listOf({ name: "", noteDraft: { name: "Draft" } }))[0]?.title).toBe("Draft");
  });

  test.each([null, { name: null }, { name: "" }])("has its own title with the draft %j", (noteDraft) => {
    expect(articlesOf(listOf({ name: "Title", noteDraft }))[0]?.title).toBe("Title");
  });

  test("has no tags (Issue #321)", () => {
    expect(articlesOf(loadNoteBody("note_list_with_tags.json"))[0]?.tags).toEqual([]);
  });
});
