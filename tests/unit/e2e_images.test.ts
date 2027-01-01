import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import type { Page } from "playwright-core";
import { createPng, ImageValidator } from "../e2e/helpers/images.ts";

const CDN = "assets.st-note.com";

/** Returns the validator of a page on which the script finds what is given, or fails. */
function validatorOf(found: unknown): ImageValidator {
  const evaluate = async (): Promise<unknown> => {
    if (found instanceof Error) throw found;
    return found;
  };
  return new ImageValidator({ evaluate } as unknown as Page);
}

describe("validateImageSrcContains", () => {
  test("accepts a page with such an image", async () => {
    const found = { matching: 2, visible: 3, sample: "https://assets.st-note.com/image.png" };
    const result = await validatorOf(found).validateImageSrcContains(CDN);
    expect(result).toMatchObject({ success: true, imageCount: 2 });
    expect(result.message).toContain(CDN);
  });

  test("refuses a page with other images, and shows one", async () => {
    const found = { matching: 0, visible: 2, sample: "https://other-cdn.com/image.png" };
    const result = await validatorOf(found).validateImageSrcContains(CDN);
    expect(result).toMatchObject({ success: false, imageCount: 2 });
    expect(result.message).toContain(`No images found with '${CDN}' in src`);
    expect(result.message).toContain("other-cdn.com");
  });

  test("refuses a page without images", async () => {
    const result = await validatorOf({ matching: 0, visible: 0, sample: null }).validateImageSrcContains(CDN);
    expect(result).toMatchObject({ success: false, imageCount: 0 });
    expect(result.message).toContain("No images found");
  });

  test("reports an error of Playwright", async () => {
    const result = await validatorOf(new Error("Page navigation failed")).validateImageSrcContains(CDN);
    expect(result).toMatchObject({ success: false, imageCount: 0 });
    expect(result.message).toContain("Playwright error: Page navigation failed");
  });
});

test("createPng gives an image of one color", () => {
  const png = createPng({ width: 3, height: 2, color: [50, 100, 200] });
  expect(png.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([3, 2]);
  const data = png.indexOf("IDAT");
  const row = [0, ...Array.from({ length: 3 }, () => [50, 100, 200]).flat()];
  expect([...inflateSync(png.subarray(data + 4, data + 4 + png.readUInt32BE(data - 4)))]).toEqual([...row, ...row]);
  expect(png.subarray(-12)).toEqual(Buffer.from("0000000049454e44ae426082", "hex"));
});
