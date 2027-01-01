import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { E2E_TEST_PREFIX, e2eTitle } from "../e2e/helpers/titles.ts";

describe("e2eTitle", () => {
  test("is the prefix, the seconds and the label", () => {
    spyOn(Date, "now").mockReturnValue(1_700_000_000_750);
    expect(e2eTitle("Cleanup Test")).toBe("[E2E-TEST-1700000000] Cleanup Test");
  });

  test("starts with the prefix by which the drafts of e2e are found", () => {
    expect(e2eTitle("Draft Fixture")).toStartWith(E2E_TEST_PREFIX);
  });

  test("refuses an empty label", () => {
    expect(() => e2eTitle("")).toThrow("label");
  });
});
