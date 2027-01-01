import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { extensionOf, guessContentType } from "../../src/utils/content_type.ts";

describe("guessContentType", () => {
  test.each([
    ["資料.pdf", "application/pdf"],
    ["A.PDF", "application/pdf"],
    ["a.tar.gz", "application/x-tar"],
    ["a.TGZ", "application/x-tar"],
    ["a.csv.gz", "text/csv"],
    ["a.gz", "application/octet-stream"],
    ["a.unknownextension", "application/octet-stream"],
    ["README", "application/octet-stream"],
    [".pdf", "application/octet-stream"],
  ])("%s is %s", (name, type) => {
    expect(guessContentType(name)).toBe(type);
  });
});

describe("extensionOf", () => {
  test.each([
    ["a.tar.PNG", ".PNG"],
    ["a", ""],
    [".png", ""],
    ["..png", ""],
    ["a.", "."],
    ["..a.png", ".png"],
  ])("of %j is %j", (name, extension) => {
    expect(extensionOf(name)).toBe(extension);
  });
});
