import "../isolation.ts";
import { expect, spyOn, test } from "bun:test";
import { addNote } from "../../src/errors.ts";
import { getLogger } from "../../src/logger.ts";
import { captureLogs } from "../helpers/logs.ts";

const PREVIEW = "https://note.com/preview/n65f7c5929080";

test("an error is logged with its notes, stack and causes", () => {
  const logs = captureLogs();
  const error = new Error("outer", { cause: new TypeError("inner") });
  addNote(error, "Closing the browser also failed: Error: x");

  getLogger("api/client").error("It failed", error);

  const [record] = logs.records;
  expect(record).toMatchObject({ level: "error", logger: "api/client", message: "It failed" });
  expect(logs.text).toStartWith("It failed\nError: outer\nClosing the browser also failed: Error: x\n    at ");
  expect(logs.text).toContain("\nCaused by: TypeError: inner\n    at ");
});

test("an error that is its own cause is logged once", () => {
  const logs = captureLogs();
  const error = new Error("loop");
  error.cause = error;

  getLogger("x").error("It failed", error);

  expect(logs.text.match(/Error: loop/g)).toHaveLength(1);
});

test("the query of a URL is not logged, neither from the message nor from the errors", () => {
  const logs = captureLogs();
  const cause = new Error(`goto "${PREVIEW}?prev_access_key=TOKENSECRET#a"`);
  const error = new Error(`failed at ${PREVIEW}?prev_access_key=TOKENSECRET`, { cause });
  addNote(error, `${PREVIEW}?prev_access_key=TOKENSECRET`);

  getLogger("x").warning(`Opening ${PREVIEW}?prev_access_key=TOKENSECRET`, error);

  expect(logs.records[0]?.message).toBe(`Opening ${PREVIEW}`);
  expect(logs.text).toContain(`goto "${PREVIEW}"`);
  expect(logs.text).not.toContain("TOKENSECRET");
});

test("warnings and errors go to stderr, and nothing goes to stdout", () => {
  const stderr = spyOn(process.stderr, "write").mockReturnValue(true);
  const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
  const logger = getLogger("x");

  logger.debug("a");
  logger.info("b");
  logger.warning("c");
  logger.error("d");

  expect(stderr.mock.calls.map(([text]) => text)).toEqual(["c\n", "d\n"]);
  expect(stdout).not.toHaveBeenCalled();
});
