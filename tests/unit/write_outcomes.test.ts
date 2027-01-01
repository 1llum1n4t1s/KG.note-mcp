import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDraft, updateArticle } from "../../src/api/articles.ts";
import { insertAttachment } from "../../src/api/attachments.ts";
import { deleteAllDrafts, deleteDraft } from "../../src/api/deletion.ts";
import { insertImageViaApi, uploadBodyImage, uploadEyecatchImage } from "../../src/api/images.ts";
import { publishArticle, publishNewArticle } from "../../src/api/publishing.ts";
import { NoteAPIError } from "../../src/errors.ts";
import {
  ARTICLE_ID,
  ARTICLE_KEY,
  GET_EMBED,
  keepArticle,
  POST_ATTACHMENT,
  POST_CREATE,
  POST_PRESIGNED,
  POST_S3,
  POST_SAVE,
  PUT_PUBLISH,
  YOUTUBE_URL,
} from "../helpers/note_article.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { LIST_CALL, listedNote } from "../helpers/note_list.ts";
import { errorOf } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

/** What note.com, or the way to it, does with the request that changes something. */
const ANSWERS = {
  "not sent": (noteCom: NoteCom, call: string) => noteCom.fail(call, "ENOTFOUND"),
  "no answer": (noteCom: NoteCom, call: string) => noteCom.fail(call, "TimeoutError"),
  "HTTP 302": (noteCom: NoteCom, call: string) => noteCom.answerText(call, "x", 302),
  "HTTP 422": (noteCom: NoteCom, call: string) => noteCom.answerText(call, "x", 422),
  "HTTP 500 with a reason": (noteCom: NoteCom, call: string) =>
    noteCom.answer(call, { error: { code: "x", message: "理由" } }, 500),
  "HTTP 502": (noteCom: NoteCom, call: string) => noteCom.answerText(call, "<html>Bad Gateway</html>", 502),
  "HTTP 504": (noteCom: NoteCom, call: string) => noteCom.answerText(call, "", 504),
  "2xx, empty": (noteCom: NoteCom, call: string) => noteCom.answerText(call, ""),
  "2xx, not JSON": (noteCom: NoteCom, call: string) => noteCom.answerText(call, "<html></html>"),
  "2xx, not UTF-8": (noteCom: NoteCom, call: string) =>
    noteCom.answerWith(call, () => new Response(new Uint8Array([0x22, 0xff, 0x22]))),
  "2xx, another shape": (noteCom: NoteCom, call: string) => noteCom.answer(call, { data: {} }),
  "2xx with a reason": (noteCom: NoteCom, call: string) =>
    noteCom.answer(call, { error: { code: "x", message: "理由" } }),
  "result false": (noteCom: NoteCom, call: string) => noteCom.answer(call, { data: { result: false } }),
} as const;

type AnswerName = keyof typeof ANSWERS;
type Verdict = "failed" | "unknown" | "done";

const ANSWER_NAMES = Object.keys(ANSWERS) as AnswerName[];

/** note.com refused it, or was not asked: it is not done. Any other answer does not tell. */
const USUAL: Readonly<Record<AnswerName, Verdict>> = {
  "not sent": "failed",
  "no answer": "unknown",
  "HTTP 302": "unknown",
  "HTTP 422": "failed",
  "HTTP 500 with a reason": "failed",
  "HTTP 502": "unknown",
  "HTTP 504": "unknown",
  "2xx, empty": "unknown",
  "2xx, not JSON": "unknown",
  "2xx, not UTF-8": "unknown",
  "2xx, another shape": "unknown",
  "2xx with a reason": "failed",
  "result false": "failed",
};

/** The answer to this request has no `result`, so that one is another shape. */
const WITHOUT_RESULT = { ...USUAL, "result false": "unknown" } as const;

/** A wrong "failed" would make a second draft or call a published article unpublished (Issue #410, #470). */
const DOUBTS_EVERY_5XX = { ...WITHOUT_RESULT, "HTTP 500 with a reason": "unknown" } as const;

const session = createSession();
const INPUT = { title: "T", body: "本文" };
const DELETE = `DELETE /api/v1/notes/n/${ARTICLE_KEY}`;
const POST_EYECATCH = "POST /api/v1/image_upload/note_eyecatch";

let noteCom: NoteCom;
let image: string;

beforeEach(() => {
  noteCom = fakeNoteCom();
  keepArticle(noteCom);
  const draft = listedNote(Number(ARTICLE_ID), { key: ARTICLE_KEY, name: "T" });
  noteCom.answer(LIST_CALL, { data: { notes: [draft], totalCount: 1, isLastPage: true } });
  image = join(makeTempDir(), "a.png");
  writeFileSync(image, "x");
});

/** An operation whose error tells how to check, if it is not known whether the request took effect. */
const GUIDED: readonly {
  readonly name: string;
  readonly call: string;
  readonly run: () => Promise<unknown>;
  readonly verdicts: Readonly<Record<AnswerName, Verdict>>;
  /** What the error says if the result is unknown. */
  readonly doubt: string;
}[] = [
  {
    name: "creating a draft",
    call: POST_CREATE,
    run: () => createDraft(session, INPUT),
    verdicts: DOUBTS_EVERY_5XX,
    doubt: "下書きが作成されたか分かりません。note_list_articles(status='draft') で",
  },
  {
    name: "publishing an article",
    call: PUT_PUBLISH,
    run: () => publishArticle(session, ARTICLE_KEY),
    verdicts: DOUBTS_EVERY_5XX,
    doubt: `記事（${ARTICLE_KEY}）が公開されたか分かりません。note_get_article('${ARTICLE_KEY}') で`,
  },
  {
    name: "publishing a new article",
    call: PUT_PUBLISH,
    run: () => publishNewArticle(session, INPUT),
    verdicts: DOUBTS_EVERY_5XX,
    doubt: `記事（${ARTICLE_KEY}）が公開されたか分かりません。note_get_article('${ARTICLE_KEY}') で`,
  },
  {
    name: "deleting a draft",
    call: DELETE,
    run: () => deleteDraft(session, ARTICLE_KEY),
    verdicts: USUAL,
    doubt: `下書き（${ARTICLE_KEY}）が削除されたか分かりません。note_get_article(article_id='${ARTICLE_KEY}') で`,
  },
  {
    name: "uploading an attachment",
    call: POST_ATTACHMENT,
    run: () => insertAttachment(session, ARTICLE_KEY, image),
    verdicts: WITHOUT_RESULT,
    doubt: "ファイルは note.com に届いた可能性があり",
  },
];

describe.each(GUIDED)("$name", ({ call, run, verdicts, doubt }) => {
  test.each(ANSWER_NAMES)("%s", async (answer) => {
    ANSWERS[answer](noteCom, call);

    const { message } = await errorOf(Error, run);

    if (verdicts[answer] === "unknown") expect(message).toContain(doubt);
    else expect(message).not.toMatch(/分かりません|届いた可能性/);
    expect(noteCom.requestsOf(call)).toHaveLength(1);
  });
});

describe("deleting every draft", () => {
  test.each(ANSWER_NAMES)("%s", async (answer) => {
    ANSWERS[answer](noteCom, DELETE);
    const deletion = deleteAllDrafts(session);

    if (USUAL[answer] === "unknown") {
      const { message } = await errorOf(NoteAPIError, () => deletion);
      expect(message).toEndWith("の削除中に失敗したため中断しました。この下書きは削除されたか分かりません。");
    } else if (answer === "not sent") {
      const { message } = await errorOf(NoteAPIError, () => deletion);
      expect(message).toEndWith("の削除を送れなかったため中断しました。この下書きは削除していません。");
    } else {
      expect(await deletion).toMatchObject({ deletedCount: 0, failedCount: 1 });
    }
  });
});

/** Operations whose error has the same advice for every failure: what is saved already, and what may not be. */
describe.each([
  ["saving the body of a new draft", () => createDraft(session, INPUT), "本文は保存されていない可能性があります。"],
  ["saving an attachment", () => insertAttachment(session, ARTICLE_KEY, image), "保存できていない可能性があります。"],
  ["saving an image", () => insertImageViaApi(session, ARTICLE_KEY, image), "保存できていない可能性があります。"],
] as const)("%s", (_name, run, doubt) => {
  test.each(ANSWER_NAMES)("%s", async (answer) => {
    ANSWERS[answer](noteCom, POST_SAVE);

    expect((await errorOf(NoteAPIError, run)).message).toContain(doubt);
  });
});

/**
 * Operations that can be done again without harm, since they replace what is there or leave an image that no article
 * uses. Their error is the one of the request, and does not say that nothing was changed.
 */
describe.each([
  ["updating an article", POST_SAVE, () => updateArticle(session, ARTICLE_KEY, INPUT), USUAL],
  ["uploading an eyecatch", POST_EYECATCH, () => uploadEyecatchImage(session, image, ARTICLE_KEY), WITHOUT_RESULT],
  ["asking where to upload an image", POST_PRESIGNED, () => uploadBodyImage(session, image), WITHOUT_RESULT],
  [
    "uploading an image to S3",
    POST_S3,
    () => uploadBodyImage(session, image),
    // S3 tells the result by the status alone
    Object.fromEntries(
      Object.entries(USUAL).map(([name, verdict]) => [name, /^(?:2xx|result)/.test(name) ? "done" : verdict]),
    ),
  ],
] as const)("%s", (_name, call, run, verdicts) => {
  test.each(ANSWER_NAMES)("%s", async (answer) => {
    ANSWERS[answer](noteCom, call);

    if ((verdicts as Readonly<Record<string, Verdict>>)[answer] === "done") {
      await run();
      return;
    }
    const error = await errorOf(Error, run);
    expect(error.message).not.toMatch(/していません|されていません|変えていません/);
    expect(error.cause).not.toBeInstanceOf(NoteAPIError);
  });
});

/** Registering it again with the next save does no harm, so any answer without a key only leaves the embed out. */
describe("registering an embed", () => {
  const create = () => createDraft(session, { title: "T", body: YOUTUBE_URL });

  test.each(ANSWER_NAMES)("%s", async (answer) => {
    ANSWERS[answer](noteCom, GET_EMBED);

    if (answer === "not sent" || answer === "no answer") {
      expect((await errorOf(NoteAPIError, create)).message).toContain("本文は保存されていない可能性があります。");
    } else {
      expect((await create()).failedEmbedUrls).toEqual([YOUTUBE_URL]);
    }
  });
});
