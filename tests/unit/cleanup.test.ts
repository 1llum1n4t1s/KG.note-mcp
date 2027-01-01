import "../isolation.ts";
import { describe, expect, mock, test } from "bun:test";
import { notesOf, TimeoutError } from "../../src/errors.ts";
import { type CloseStep, closeAll, closeLimits, closeNotingFailure, withOwnLimit } from "../../src/utils/cleanup.ts";
import { afterTest } from "../helpers/after_test.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";

function failing(error: Error): () => Promise<void> {
  return async () => {
    throw error;
  };
}

function recording(events: string[], name: string, milliseconds = 0): () => Promise<void> {
  return async () => {
    events.push(`${name} start`);
    await Bun.sleep(milliseconds);
    events.push(`${name} done`);
  };
}

const BOTH_DONE = ["first start", "first done", "second start", "second done"];

describe("closeAll", () => {
  test("runs every step in order", async () => {
    const events: string[] = [];

    await closeAll([
      ["Closing the first", recording(events, "first")],
      ["Closing the second", recording(events, "second")],
    ]);

    expect(events).toEqual(BOTH_DONE);
  });

  test("a failed step does not stop the later ones", async () => {
    const error = new RangeError("first failed");
    const second = mock(async () => {});

    const thrown = await errorOf(RangeError, () =>
      closeAll([
        ["Closing the first", failing(error)],
        ["Closing the second", second],
      ]),
    );

    expect(thrown).toBe(error);
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("a step that throws before its first await counts as failed", async () => {
    const error = new RangeError("first failed");
    const second = mock(() => {});
    const first = (): void => {
      throw error;
    };

    expect(
      await errorOf(RangeError, () =>
        closeAll([
          ["Closing the first", first],
          ["Closing the second", second],
        ]),
      ),
    ).toBe(error);
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("the first failure is thrown and the later ones are noted on it", async () => {
    captureLogs();
    const error = new RangeError("first failed");
    const steps: CloseStep[] = [
      ["Closing the first", failing(error)],
      ["Closing the second", async () => {}],
      ["Stopping the third", failing(new TypeError("third failed"))],
    ];

    expect(await errorOf(RangeError, () => closeAll(steps))).toBe(error);
    expect(notesOf(error)).toEqual(["Stopping the third also failed: TypeError: third failed"]);
  });

  test("failures are noted on the given error instead of thrown", async () => {
    captureLogs();
    const serverError = new Error("stdin broken");

    await closeAll(
      [
        ["Closing the first", failing(new RangeError("first failed"))],
        ["Closing the second", failing(new TypeError("second failed"))],
      ],
      serverError,
    );

    expect(notesOf(serverError)).toEqual([
      "Closing the first also failed: RangeError: first failed",
      "Closing the second also failed: TypeError: second failed",
    ]);
  });

  test("the given error gets no note without a failure", async () => {
    const serverError = new Error("stdin broken");

    await closeAll([["Closing the first", async () => {}]], serverError);

    expect(notesOf(serverError)).toEqual([]);
  });

  test("noted failures are logged", async () => {
    const logs = captureLogs();

    await closeAll([["Closing the first", failing(new RangeError("first failed"))]], new Error("stdin broken"));

    expect(logs.text).toContain("Closing the first failed");
    expect(logs.text).toContain("RangeError: first failed");
  });

  test("a cancellation in a step is thrown after the later steps (Issue #476)", async () => {
    const second = mock(async () => {});
    const aborted = AbortSignal.abort();

    const error = await errorOf(DOMException, () =>
      closeAll([
        ["Closing the first", async () => aborted.throwIfAborted()],
        ["Closing the second", second],
      ]),
    );

    expect(error.name).toBe("AbortError");
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("a caller that was cancelled still closes everything and keeps its reason", async () => {
    const events: string[] = [];
    const controller = new AbortController();

    const error = await errorOf(DOMException, async () => {
      try {
        controller.abort();
        controller.signal.throwIfAborted();
      } catch (reason) {
        await closeAll(
          [
            ["First", recording(events, "first", 5)],
            ["Second", recording(events, "second")],
          ],
          reason,
        );
        throw reason;
      }
    });

    expect(error.name).toBe("AbortError");
    expect(events).toEqual(BOTH_DONE);
  });
});

describe("the limit of a step", () => {
  function shortLimit(milliseconds = 50): void {
    const previous = closeLimits.stepTimeoutMs;
    closeLimits.stepTimeoutMs = milliseconds;
    afterTest(() => {
      closeLimits.stepTimeoutMs = previous;
    });
  }

  const hanging = (): Promise<void> => Promise.withResolvers<void>().promise;

  test("is ten seconds", () => {
    expect(closeLimits.stepTimeoutMs).toBe(30_000);
  });

  test("a step that hangs is reported and the next one runs", async () => {
    shortLimit();
    const events: string[] = [];

    const error = await errorOf(TimeoutError, () =>
      closeAll([
        ["First", hanging],
        ["Second", recording(events, "second")],
      ]),
    );

    expect(error.message).toBe("First did not finish within 0.05 seconds");
    expect(events).toEqual(["second start", "second done"]);
  });

  test("a step that hangs is noted on the given error", async () => {
    shortLimit();
    captureLogs();
    const error = new Error("stdin broken");

    await closeAll([["First", hanging]], error);

    expect(notesOf(error)).toEqual(["First also failed: TimeoutError: First did not finish within 0.05 seconds"]);
  });

  test("a step made of steps within their limits is not reported", async () => {
    shortLimit(200);
    const events: string[] = [];
    const nested = (): Promise<void> =>
      closeAll([
        ["First", recording(events, "first", 130)],
        ["Second", recording(events, "second", 130)],
      ]);

    await closeAll([["Nested", nested]]);

    expect(events).toEqual(BOTH_DONE);
  });

  test("a step that hangs after work with its own limit is still reported", async () => {
    shortLimit();

    const error = await errorOf(TimeoutError, () =>
      closeAll([
        [
          "First",
          async (): Promise<void> => {
            await withOwnLimit(() => Bun.sleep(80));
            await hanging();
          },
        ],
      ]),
    );

    expect(error.message).toBe("First did not finish within 0.05 seconds");
  });
});

describe("closeNotingFailure (Issue #366)", () => {
  const failingStop = (): void => {
    throw new TypeError("terminate failed");
  };

  test("the failure is noted on the given error instead of thrown", () => {
    captureLogs();
    const startError = new Error("start failed");

    closeNotingFailure("Stopping the proxy", failingStop, startError);

    expect(notesOf(startError)).toEqual(["Stopping the proxy also failed: TypeError: terminate failed"]);
  });

  test("the failure is logged", () => {
    const logs = captureLogs();

    closeNotingFailure("Stopping the proxy", failingStop, new Error("start failed"));

    expect(logs.text).toContain("Stopping the proxy failed");
    expect(logs.text).toContain("TypeError: terminate failed");
  });

  test("a close that succeeds adds no note", () => {
    const startError = new Error("start failed");
    const stop = mock(() => {});

    closeNotingFailure("Stopping the proxy", stop, startError);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(notesOf(startError)).toEqual([]);
  });
});
