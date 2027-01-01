import "../isolation.ts";
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reportingUnreadable } from "../../src/api/local_file.ts";
import { ErrorCode } from "../../src/errors.ts";
import { DENIED_REASON, denyFile } from "../helpers/denied_file.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

function deniedFile(): string {
  const path = join(makeTempDir(), "a.png");
  writeFileSync(path, "content");
  denyFile(path, { onlyReading: true });
  return path;
}

test.each([
  ["node:fs", (path: string): unknown => readFileSync(path)],
  ["node:fs/promises", (path: string): unknown => readFile(path)],
])("the OS's refusal is reported with its reason: %s", async (_module, read) => {
  const path = deniedFile();

  const error = await noteApiError(() => reportingUnreadable(path, () => read(path)));

  expect(error.code).toBe(ErrorCode.INVALID_INPUT);
  expect(error.message).toBe(`ファイルを読めません: ${path}（${DENIED_REASON}）`);
  expect(error.details).toEqual({ file_path: path, cause_type: "PermissionError" });
});

test("another error is passed on", async () => {
  const error = new RangeError("x");

  expect(
    await errorOf(RangeError, () =>
      reportingUnreadable("a.png", () => {
        throw error;
      }),
    ),
  ).toBe(error);
});

test("the result of the action is returned", async () => {
  expect(await reportingUnreadable("a.png", () => 1)).toBe(1);
});
