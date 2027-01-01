import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { extractArticleId, extractArticleKey } from "../e2e/helpers/article_helpers.ts";

const CREATED = "✅ 下書きを作成しました\n";
const SHORT = "下書きを作成しました。ID: 123456789、キー: n1234567890ab";

describe("extractArticleId", () => {
  test.each([
    ["short format", SHORT, "123456789"],
    ["Japanese format", `${CREATED}   記事ID: 123456789\n`, "123456789"],
    [
      "whole message",
      `${CREATED}   タイトル: Test Article\n   記事ID: 987654321\n   記事キー: n1234567890ab`,
      "987654321",
    ],
    ["text after the number", "ID: 123456789abc", "123456789"],
    ["more spaces", "ID:   555555555", "555555555"],
  ])("%s", (_id, result, expected) => {
    expect(extractArticleId(result)).toBe(expected);
  });

  test("fails without an ID", () => {
    expect(() => extractArticleId("No ID here")).toThrow("Could not extract article ID");
  });
});

describe("extractArticleKey", () => {
  test.each([
    ["standard format", `${CREATED}   記事キー: n1234567890ab`, "n1234567890ab"],
    [
      "whole message",
      `${CREATED}   タイトル: Test Article\n   記事ID: 123456789\n   記事キー: nabcdef123456`,
      "nabcdef123456",
    ],
    ["short format", SHORT, "n1234567890ab"],
    ["more spaces", "キー:   n1234567890ab", "n1234567890ab"],
  ])("%s", (_id, result, expected) => {
    expect(extractArticleKey(result)).toBe(expected);
  });

  test("fails without a key", () => {
    expect(() => extractArticleKey("No key here")).toThrow("Could not extract article key");
  });
});
