import "../isolation.ts";
import { expect, test } from "bun:test";
import { codePointLength, firstCodePoints } from "../../src/utils/code_points.ts";
import { stripSpace, stripSpaceEnd, trim, trimEnd } from "../../src/utils/whitespace.ts";

const KEPT = ["\u3000", "\u00a0", "\u2003"];

test.each(KEPT)("trim keeps %p and drops space, tab and newline", (space) => {
  expect(trim(` \t\r\n${space}a${space}\n\r\t `)).toBe(`${space}a${space}`);
  expect(trimEnd(` ${space}a${space}\n\r\t `)).toBe(` ${space}a${space}`);
});

test("trim of whitespace alone is empty", () => {
  expect(trim(" \t\r\n")).toBe("");
  expect(trimEnd("")).toBe("");
});

test.each([...KEPT, " ", "\x1c", "\x85", "\u2028"])("stripSpace drops %p", (space) => {
  expect(stripSpace(`${space}a${space}b${space}`)).toBe(`a${space}b`);
  expect(stripSpaceEnd(`${space}a${space}`)).toBe(`${space}a`);
});

test.each(["\ufeff", "\u200b"])("stripSpace keeps %p, which is no whitespace in Unicode", (character) => {
  expect(stripSpace(`${character}a${character}`)).toBe(`${character}a${character}`);
});

test("code points are counted and cut without splitting a surrogate pair", () => {
  expect(codePointLength("あ𠮷b")).toBe(3);
  expect(firstCodePoints("あ𠮷b", 2)).toBe("あ𠮷");
  expect(firstCodePoints("あ𠮷b", 5)).toBe("あ𠮷b");
  expect(firstCodePoints("", 1)).toBe("");
});
