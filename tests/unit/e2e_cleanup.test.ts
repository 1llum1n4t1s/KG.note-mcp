import "../isolation.ts";
import { expect, spyOn, test } from "bun:test";
import * as deletion from "../../src/api/deletion.ts";
import { ErrorCode, NoteAPIError, TimeoutError } from "../../src/errors.ts";
import { deleteDraftWithRetry } from "../e2e/helpers/cleanup.ts";
import { captureLogs } from "../helpers/logs.ts";
import { createSession } from "../helpers/session.ts";

const KEY = "n0123456789ab";

function apiError(status: number): NoteAPIError {
  return new NoteAPIError({ code: ErrorCode.API_ERROR, message: "refused", details: { status_code: status } });
}

test.each([
  ["an article that is gone", apiError(404), "debug", `Article ${KEY} does not exist, nothing to delete`],
  ["a refusal", apiError(500), "warning", `Failed to delete article ${KEY} after 3 attempts: NoteAPIError: refused`],
  ["another error", new RangeError("x"), "warning", `Unexpected error deleting article ${KEY}: RangeError: x`],
] as const)("deleteDraftWithRetry only logs %s", async (_id, failure, level, message) => {
  const logs = captureLogs();
  const session = createSession();
  const deleteDraft = spyOn(deletion, "deleteDraft").mockRejectedValue(failure);
  await deleteDraftWithRetry(session, KEY);
  expect(deleteDraft.mock.calls).toEqual([[session, KEY]]);
  expect(logs.records.map((record) => [record.level, record.message])).toEqual([[level, message]]);
});

test("deleteDraftWithRetry tries again after an error that may pass", async () => {
  captureLogs();
  spyOn(Bun, "sleep").mockResolvedValue();
  const deleteDraft = spyOn(deletion, "deleteDraft").mockRejectedValue(new TimeoutError("timeout"));
  await deleteDraftWithRetry(createSession(), KEY);
  expect(deleteDraft).toHaveBeenCalledTimes(3);
});
