import "../isolation.ts";
import { expect, test } from "bun:test";
import { quoted } from "../../src/utils/quoted.ts";

test.each([
  ["入門 python", "'入門 python'"],
  ["", "''"],
  ["it's", `"it's"`],
  [`it's "a"`, `'it\\'s "a"'`],
  ["a\\b\n\r\t", "'a\\\\b\\n\\r\\t'"],
  ["\u0000\u007f\u3000\u200b\u{e0001}", "'\\x00\\x7f\\u3000\\u200b\\U000e0001'"],
  ["😀", "'😀'"],
])("quotes %j as %s", (text, literal) => {
  expect(quoted(text)).toBe(literal);
});
