import "../isolation.ts";
import { expect, test } from "bun:test";
import { integer } from "../../src/tools/arguments.ts";

// Some clients send every argument as a text

test.each([
  [undefined, 300],
  [5, 5],
  [-1, -1],
  [5.0, 5],
  ["300", 300],
  [" +1_000 ", 1000],
  ["-5", -5],
  ["5.00", 5],
  [true, 1],
])("an integer is taken from %j", (given, expected) => {
  expect(integer(300).parse(given)).toBe(expected);
});

const INVALID = "Input should be a valid integer";

test.each([
  [5.5, `${INVALID}, got a number with a fractional part`],
  ["5.5", `${INVALID}, unable to parse string as an integer`],
  ["", `${INVALID}, unable to parse string as an integer`],
  ["0x10", `${INVALID}, unable to parse string as an integer`],
  ["1__0", `${INVALID}, unable to parse string as an integer`],
  [null, INVALID],
  [[5], INVALID],
  ["9007199254740993", "Unable to parse input string as an integer, exceeded maximum size"],
])("an integer is not taken from %j", (given, message) => {
  expect(integer(300).safeParse(given).error?.issues).toMatchObject([{ message }]);
});
