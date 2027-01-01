import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import * as articles from "../../src/api/articles.ts";
import { TimeoutError } from "../../src/errors.ts";
import type { Article } from "../../src/models.ts";
import { finishWrites, warnOfRunningWrites } from "../../src/tools/running_writes.ts";
import { closeAll, closeLimits } from "../../src/utils/cleanup.ts";
import { afterTest } from "../helpers/after_test.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";
import { connectClient, returnedDraft, useSavedSession } from "../helpers/tool_client.ts";

const CREATE = { name: "note_create_draft", arguments: { title: "t", body: "b" } };

/** Makes a function of the API answer when the returned function is called, at the latest when the test ends. */
function holdBack(name: "createDraft" | "getArticle") {
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Article>();
  const finish = (): void => answer.resolve(returnedDraft());
  spyOn(articles, name).mockImplementation(async () => {
    started.resolve();
    return await answer.promise;
  });
  afterTest(async () => {
    finish();
    await finishWrites();
  });
  return { started: started.promise, finish };
}

function limitSteps(stepTimeoutMs: number): void {
  const previous = closeLimits.stepTimeoutMs;
  afterTest(() => void Object.assign(closeLimits, { stepTimeoutMs: previous }));
  closeLimits.stepTimeoutMs = stepTimeoutMs;
}

describe("the end of the running writes", () => {
  test("is waited for, although the client has left", async () => {
    useSavedSession();
    const { started, finish } = holdBack("createDraft");
    const client = await connectClient();
    client.callTool(CREATE).catch(() => {});
    await started;
    await client.close();
    let isOver = false;

    const waiting = finishWrites().then(() => {
      isOver = true;
    });
    await Bun.sleep(20);
    expect(isOver).toBe(false);
    finish();

    await waiting;
  });

  test("is not waited for longer than the limit, and the tool whose result is unknown is named", async () => {
    useSavedSession();
    limitSteps(20);
    const { started } = holdBack("createDraft");
    (await connectClient()).callTool(CREATE).catch(() => {});
    await started;

    const error = await errorOf(TimeoutError, () => closeAll([["Finishing the writes", finishWrites]]));

    expect(error.message).toContain("note_create_draft did not finish within 0.02 seconds");
    expect(error.message).toContain("unknown");
  });

  test("is announced with the name of the tool, whose result the client does not get", async () => {
    useSavedSession();
    const logs = captureLogs();
    const { started } = holdBack("createDraft");
    (await connectClient()).callTool(CREATE).catch(() => {});
    await started;

    warnOfRunningWrites();

    expect(logs.text).toContain("note_create_draft");
    expect(logs.text).toContain("check it on note.com before trying again");
  });

  test("does not include a tool that only reads", async () => {
    useSavedSession();
    const logs = captureLogs();
    const { started } = holdBack("getArticle");
    const client = await connectClient();
    client.callTool({ name: "note_get_article", arguments: { article_id: "n1" } }).catch(() => {});
    await started;

    warnOfRunningWrites();
    await finishWrites();

    expect(logs.text).toBe("");
  });
});
