import "../isolation.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { VERSION } from "../../src/version.ts";

test("the version is the one in package.json (Issue #464)", async () => {
  const packageJson: unknown = await Bun.file(join(import.meta.dir, "../../package.json")).json();

  expect(packageJson).toMatchObject({ version: VERSION });
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
});
