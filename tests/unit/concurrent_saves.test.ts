import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockedArticleCount } from "../../src/api/article_lock.ts";
import { updateArticle } from "../../src/api/articles.ts";
import { insertAttachment } from "../../src/api/attachments.ts";
import { insertImageViaApi } from "../../src/api/images.ts";
import { publishArticle, publishNewArticle } from "../../src/api/publishing.ts";
import { ErrorCode } from "../../src/errors.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  articleDetail,
  GET_ARTICLE,
  type KeptArticle,
  keepArticle,
  POST_ATTACHMENT,
  POST_PRESIGNED,
  POST_SAVE,
  PUT_PUBLISH,
} from "../helpers/note_article.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

// draft_save and the publish request replace the whole body, so two of them that read the article before either saves
// would lose one of the changes.

const session = createSession();
const NEW = { title: "新しい題", body: "新しい本文" };
const IMAGE = "<img ";
const ATTACHMENT = 'embedded-service="attachment"';

const INSERTIONS = [
  { kind: "image", insert: insertImageViaApi, upload: POST_PRESIGNED, figure: IMAGE },
  { kind: "attachment", insert: insertAttachment, upload: POST_ATTACHMENT, figure: ATTACHMENT },
];

let noteCom: NoteCom;
let article: KeptArticle;
let file: string;

beforeEach(() => {
  noteCom = fakeNoteCom();
  article = keepArticle(noteCom, { title: "題", body: "<p>元の本文</p>" });
  file = join(makeTempDir(), "a.png");
  writeFileSync(file, "\x89PNG content");
});

const countOf = (text: string): number => article.body.split(text).length - 1;

/** Lets the other operations go as far as they can. */
const takeTurns = (): Promise<void> => Bun.sleep(20);

/** Runs operations at the same time, with the first save slower than the rest. */
async function runTogether(...operations: readonly (() => Promise<unknown>)[]): Promise<void> {
  const saving = noteCom.hold(POST_SAVE);
  const running = Promise.all(operations.map((operation) => operation()));
  await saving.arrived;
  await takeTurns();
  saving.release();
  await running;
}

describe.each(INSERTIONS)("inserting: $kind", ({ insert, upload, figure }) => {
  test("every file inserted at the same time stays in the body", async () => {
    const insertFile = (): Promise<unknown> => insert(session, ARTICLE_KEY, file);
    await runTogether(insertFile, insertFile, insertFile);

    expect(article.body).toStartWith("<p>元の本文</p>");
    expect(countOf(figure)).toBe(3);
    expect(noteCom.requestsOf(upload)).toHaveLength(3);
    expect(noteCom.requestsOf(POST_SAVE)).toHaveLength(3);
  });

  test("a deleted article gets no upload", async () => {
    article.status = "deleted";

    const error = await noteApiError(() => insert(session, ARTICLE_KEY, file));

    expect(error.code).toBe(ErrorCode.ARTICLE_NOT_FOUND);
    expect(noteCom.calls).toEqual([GET_ARTICLE]);
  });

  test("an update saved during the upload is kept", async () => {
    const uploading = noteCom.hold(upload);
    const insertion = insert(session, ARTICLE_KEY, file);
    await uploading.arrived;

    await updateArticle(session, ARTICLE_KEY, NEW);
    uploading.release();
    await insertion;

    expect(article.title).toBe("新しい題");
    expect(article.body).toContain("新しい本文");
    expect(countOf(figure)).toBe(1);
  });
});

/** note.com answers with JSON in UTF-8; the character here lost its last byte. */
function articleWithBrokenText(): Response {
  const [before = "", after = ""] = JSON.stringify(articleDetail({ title: "T", body: "@" })).split("@");
  return new Response(new Blob([before, new Uint8Array([0xe3, 0x81]), after]));
}

test.each(INSERTIONS)("$kind: a body that is not UTF-8 is not saved", async ({ insert, upload }) => {
  const before = { ...article };
  const uploading = noteCom.hold(upload);
  const insertion = noteApiError(() => insert(session, ARTICLE_KEY, file));
  await uploading.arrived;
  noteCom.answerWith(GET_ARTICLE, articleWithBrokenText);
  uploading.release();

  const error = await insertion;

  expect(error.message).toContain("note.com の応答が JSON ではありません");
  expect(noteCom.calls).not.toContain(POST_SAVE);
  expect(article).toEqual(before);
});

test("an image and an attachment inserted at the same time both stay", async () => {
  await runTogether(
    () => insertImageViaApi(session, ARTICLE_KEY, file),
    () => insertAttachment(session, ARTICLE_KEY, file),
  );

  expect(countOf(IMAGE)).toBe(1);
  expect(countOf(ATTACHMENT)).toBe(1);
});

test.each([
  ["key", ARTICLE_KEY],
  ["numeric ID", ARTICLE_ID],
])("an update with the %s waits for the save of an insertion", async (_name, articleId) => {
  const saving = noteCom.hold(POST_SAVE);
  const insertion = insertImageViaApi(session, ARTICLE_KEY, file);
  await saving.arrived;
  const update = updateArticle(session, articleId, NEW);
  await takeTurns();
  expect(noteCom.requestsOf(POST_SAVE)).toHaveLength(1);

  saving.release();
  await Promise.all([insertion, update]);

  expect(article.title).toBe("新しい題");
  expect(article.body).toContain("新しい本文");
});

describe("publishing", () => {
  test("an insertion during it is kept", async () => {
    const publishing = noteCom.hold(PUT_PUBLISH);
    const published = publishArticle(session, ARTICLE_KEY);
    await publishing.arrived;
    const insertion = insertImageViaApi(session, ARTICLE_KEY, file);
    await takeTurns();

    publishing.release();
    await Promise.all([published, insertion]);

    expect(article.status).toBe("published");
    expect(countOf(IMAGE)).toBe(1);
  });

  test("a new article is created and published", async () => {
    const published = await publishNewArticle(session, NEW);

    expect(published).toMatchObject({ key: ARTICLE_KEY, title: "新しい題", status: "published" });
    expect(article).toMatchObject({ title: "新しい題", status: "published" });
  });
});

describe("the lock", () => {
  test("is released by an insertion whose save fails", async () => {
    const saving = noteCom.hold(POST_SAVE);
    const failing = noteApiError(() => insertImageViaApi(session, ARTICLE_KEY, file));
    await saving.arrived;
    const waiting = insertImageViaApi(session, ARTICLE_KEY, file);
    await takeTurns();
    noteCom.fail(POST_SAVE, "TimeoutError");
    saving.release();
    await failing;
    keepArticle(noteCom, article);

    await waiting;

    expect(countOf(IMAGE)).toBe(1);
  });

  test("is not left after the last operation", async () => {
    await Promise.all([
      insertImageViaApi(session, ARTICLE_KEY, file),
      updateArticle(session, ARTICLE_ID, { title: "題", body: "本文" }),
      publishArticle(session, ARTICLE_KEY),
    ]);

    expect(lockedArticleCount()).toBe(0);
  });
});
