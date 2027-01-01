import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ZodError } from "zod";
import { createDraft, getArticle } from "../../src/api/articles.ts";
import { deleteAllDrafts } from "../../src/api/deletion.ts";
import { uploadBodyImage } from "../../src/api/images.ts";
import { publishNewArticle } from "../../src/api/publishing.ts";
import { parseResponse, presignedPostResponse } from "../../src/api/responses.ts";
import { handleApiError, requireSession } from "../../src/decorators.ts";
import type { Session } from "../../src/models.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { keepArticle, POST_PRESIGNED, POST_SAVE, PRESIGNED_POST, presignedResponse } from "../helpers/note_article.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { answerPages, listedNote, noteKey } from "../helpers/note_list.ts";
import { noteApiError, toolError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const BODY = '{"title":"BODYSECRET"}';
const REASON = "この操作はできません";
const ARTICLE = loadNoteResponse("note_detail.json");
const KEY = String(ARTICLE.data.key);
const READ = `GET /api/v3/notes/${KEY}`;

/** Runs an operation as a tool does, and returns the message the user gets. */
function messageOf(operation: (session: Session) => Promise<unknown>): Promise<string> {
  const loadSession = (): Session => createSession({ cookies: { _note_session_v5: "COOKIESECRET" } });
  const run = async (session: Session): Promise<string> => JSON.stringify(await operation(session));
  return toolError(handleApiError("a_tool", requireSession(loadSession, run)));
}

/** Makes the fake note.com create and save the article. */
function answerArticle(): NoteCom {
  const noteCom = fakeNoteCom();
  keepArticle(noteCom);
  return noteCom;
}

const readArticle = (session: Session): Promise<unknown> => getArticle(session, KEY);

describe("a refused request", () => {
  test("its answer is shown to the user only", async () => {
    fakeNoteCom().answerText(READ, BODY, 422);
    const logs = captureLogs();

    expect(await messageOf(readArticle)).toBe(
      `エラー [api_error]: API request failed with status 422. Response: ${BODY}`,
    );
    expect(logs.text).toContain("status 422");
    expect(logs.text).not.toContain("SECRET");
  });

  test("the reason of note.com is logged", async () => {
    fakeNoteCom().answer(READ, { error: { message: REASON }, title: "BODYSECRET" }, 422);
    const logs = captureLogs();

    const message = await messageOf(readArticle);

    expect(message).toContain("BODYSECRET");
    expect(message).toEndWith(`(note.com: ${REASON})`);
    expect(logs.text).toContain(`(note.com: ${REASON})`);
    expect(logs.text).not.toContain("SECRET");
  });

  test("its answer stays in the error that tells of the draft", async () => {
    answerArticle().answerText(POST_SAVE, BODY, 422);
    const logs = captureLogs();

    const message = await messageOf((session) => createDraft(session, { title: "題名", body: "本文" }));

    expect(message).toContain(`Response: ${BODY} `);
    expect(message).toContain(KEY);
    expect(logs.text).toContain(KEY);
    expect(logs.text).not.toContain("SECRET");
  });

  test("its answer stays in the error of publishing a new article", async () => {
    answerArticle().answerText(READ, BODY, 422);
    const logs = captureLogs();

    const message = await messageOf((session) => publishNewArticle(session, { title: "題名", body: "本文" }));

    expect(message).toContain(`Response: ${BODY}`);
    expect(message).toContain(KEY);
    expect(logs.text).not.toContain("SECRET");
  });

  test("its answer stays in the error of an interrupted deletion of all drafts", async () => {
    answerPages(fakeNoteCom(), [[listedNote(1), listedNote(2)]])
      .answerText(`DELETE /api/v1/notes/n/${noteKey(1)}`, BODY, 422)
      .fail(`DELETE /api/v1/notes/n/${noteKey(2)}`, "TimeoutError");
    const logs = captureLogs();

    const message = await messageOf(deleteAllDrafts);

    expect(message).toContain(`API request failed with status 422. Response: ${BODY}`);
    expect(logs.text).toContain("API request failed with status 422");
    expect(logs.text).not.toContain("SECRET");
  });
});

describe("an answer of another shape", () => {
  test("is neither shown nor logged", async () => {
    fakeNoteCom().answer(READ, { data: { ...ARTICLE.data, body: ["BODYSECRET"] } });
    const logs = captureLogs();

    const message = await messageOf(readArticle);

    expect(message).toContain("data.body");
    expect(message).not.toContain("BODYSECRET");
    expect(logs.text).toContain("ZodError");
    expect(logs.text).not.toContain("SECRET");
  });

  test("the signature of an image upload is neither shown nor logged", async () => {
    fakeNoteCom().answer(
      POST_PRESIGNED,
      presignedResponse({ ...PRESIGNED_POST, policy: "POLICYSECRET", "x-amz-signature": "" }),
    );
    const path = join(makeTempDir(), "a.png");
    writeFileSync(path, "\x89PNG content");
    const logs = captureLogs();

    const message = await messageOf((session) => uploadBodyImage(session, path));

    expect(message).toContain("x-amz-signature");
    expect(message).not.toContain("POLICYSECRET");
    expect(logs.text).toContain("ZodError");
    expect(logs.text).not.toContain("SECRET");
  });

  test("is not logged if it is not JSON", async () => {
    fakeNoteCom().answerText(READ, "<html>BODYSECRET</html>");
    const logs = captureLogs();

    expect(await messageOf(readArticle)).toContain("JSON ではありません");
    expect(logs.text).not.toContain("SECRET");
  });

  test("is not quoted by the cause", async () => {
    const body = { data: { action: "a", post: "POLICYSECRET" } };

    const error = await noteApiError(() => parseResponse(presignedPostResponse, body, "操作"));

    expect(error.cause).toBeInstanceOf(ZodError);
    expect(String(error.cause)).not.toContain("POLICYSECRET");
  });
});
