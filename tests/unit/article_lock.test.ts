import "../isolation.ts";
import { expect, test } from "bun:test";
import { lockedArticleCount, withArticleLock } from "../../src/api/article_lock.ts";
import { errorOf } from "../helpers/rejection.ts";

const ID = "194309928";

test("actions on one article run one at a time, in the order of the calls", async () => {
  const events: string[] = [];
  const action = (name: string) => async (): Promise<string> => {
    events.push(`${name} start`);
    await Bun.sleep(1);
    events.push(`${name} done`);
    return name;
  };

  const results = await Promise.all(["a", "b", "c"].map((name) => withArticleLock(ID, action(name))));

  expect(results).toEqual(["a", "b", "c"]);
  expect(events).toEqual(["a start", "a done", "b start", "b done", "c start", "c done"]);
});

test("actions on other articles do not wait", async () => {
  const gate = Promise.withResolvers<void>();
  const held = withArticleLock(ID, () => gate.promise);

  expect(await withArticleLock("2", async () => "done")).toBe("done");

  gate.resolve();
  await held;
});

test("a failed action lets the next one in", async () => {
  const error = new RangeError("x");
  const failed = withArticleLock(ID, async () => {
    throw error;
  });
  const next = withArticleLock(ID, async () => "done");

  expect(await errorOf(RangeError, () => failed)).toBe(error);
  expect(await next).toBe("done");
});

test("no lock is left", async () => {
  await Promise.all([withArticleLock(ID, async () => {}), withArticleLock(ID, async () => {})]);

  expect(lockedArticleCount()).toBe(0);
});

test("an action that comes after the first one is done still waits for the second", async () => {
  const gate = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const events: string[] = [];
  const first = withArticleLock(ID, async () => {});
  const second = withArticleLock(ID, async () => {
    secondStarted.resolve();
    await gate.promise;
    events.push("second done");
  });
  await first;
  await secondStarted.promise;
  const third = withArticleLock(ID, async () => events.push("third"));
  await Bun.sleep(1);

  gate.resolve();
  await Promise.all([second, third]);

  expect(events).toEqual(["second done", "third"]);
});
