import "../isolation.ts";
import { expect, test } from "bun:test";
import { chmodSync, closeSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replaceWithPrivateFile } from "../../src/utils/private_file.ts";
import { errorOf } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

function existingFile(): { folder: string; path: string } {
  const folder = makeTempDir();
  const path = join(folder, "secret.json");
  writeFileSync(path, "old");
  return { folder, path };
}

test.skipIf(process.platform === "win32")("the file is 600 before content is written", async () => {
  const { path } = existingFile();
  chmodSync(path, 0o644);
  const oldReader = openSync(path, "r");

  await replaceWithPrivateFile(path, async (file) => {
    expect((await file.stat()).mode & 0o777).toBe(0o600);
    await file.write("new");
  });

  expect(readFileSync(oldReader, "utf8")).toBe("old");
  closeSync(oldReader);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).toBe("new");
});

test("the content replaces the file and leaves nothing else", async () => {
  const { folder, path } = existingFile();

  await replaceWithPrivateFile(path, async (file) => {
    await file.write("新しい");
  });

  expect(readdirSync(folder)).toEqual(["secret.json"]);
  expect(readFileSync(path, "utf8")).toBe("新しい");
});

test("a failure while writing keeps the old file", async () => {
  const { folder, path } = existingFile();

  const error = await errorOf(RangeError, () =>
    replaceWithPrivateFile(path, async (file) => {
      await file.write("new");
      throw new RangeError("failed midway");
    }),
  );

  expect(error.message).toBe("failed midway");
  expect(readdirSync(folder)).toEqual(["secret.json"]);
  expect(readFileSync(path, "utf8")).toBe("old");
});
