import "../isolation.ts";
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { denyFile } from "../helpers/denied_file.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

test("denies each of several files, and no other one", () => {
  const folder = makeTempDir();
  const [first, second, other] = ["first", "second", "other"].map((name) => join(folder, name)) as [
    string,
    string,
    string,
  ];
  for (const path of [first, second, other]) writeFileSync(path, "text");

  denyFile(first);
  denyFile(second);

  expect(() => readFileSync(first)).toThrow("EACCES");
  expect(() => readFileSync(second)).toThrow("EACCES");
  expect([first, second, other].map((path) => existsSync(path))).toEqual([false, false, true]);
  expect(readFileSync(other, "utf8")).toBe("text");
});
