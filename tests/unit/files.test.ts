import "../isolation.ts";
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMissing } from "../../src/utils/files.ts";
import { denyFile } from "../helpers/denied_file.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

test.each(["none.png", "a.png/b.png", `${"x".repeat(300)}.png`, "a\0b.png"])("no file is at %p", (name) => {
  const folder = makeTempDir();
  writeFileSync(join(folder, "a.png"), "");

  expect(isMissing(join(folder, name))).toBe(true);
});

test("a file and a folder are there", () => {
  const folder = makeTempDir();
  const path = join(folder, "a.png");
  writeFileSync(path, "");

  expect(isMissing(path)).toBe(false);
  expect(isMissing(folder)).toBe(false);
});

test("a file the OS does not let be looked at is there", () => {
  const path = join(makeTempDir(), "a.png");
  writeFileSync(path, "");
  denyFile(path);

  expect(isMissing(path)).toBe(false);
});
