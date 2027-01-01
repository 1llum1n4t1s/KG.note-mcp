import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Page } from "playwright-core";
import { playwrightFailure } from "./validation.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ASSETS = join(import.meta.dir, "../assets");

/** An image of 100x100 pixels for the body of an article. */
export const TEST_IMAGE_PATH: string = join(ASSETS, "test_image.png");

/** An image of 1280x670 pixels, the ratio note.com asks for an eyecatch. */
export const EYECATCH_IMAGE_PATH: string = join(ASSETS, "eyecatch_image.png");

export interface PngOptions {
  readonly width: number;
  readonly height: number;
  readonly color: readonly [red: number, green: number, blue: number];
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const content = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(content));
  return Buffer.concat([length, content, checksum]);
}

/** Creates a PNG image of one color. */
export function createPng({ width, height, color }: PngOptions): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width * 3, Buffer.from(color))]);
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What a check of the images on a preview page found. */
export interface ImageValidationResult {
  readonly success: boolean;
  readonly imageCount: number;
  readonly message: string;
}

/** Checks the images on a preview page that is open in a browser. */
export class ImageValidator {
  constructor(readonly page: Page) {}

  async #check(check: () => Promise<ImageValidationResult>): Promise<ImageValidationResult> {
    try {
      return await check();
    } catch (error) {
      return { success: false, imageCount: 0, message: playwrightFailure(error) };
    }
  }

  /** Checks that at least so many images of the article are loaded and visible. */
  async validateImageExists(expectedCount = 1): Promise<ImageValidationResult> {
    return await this.#check(async () => {
      const imageCount = await this.page.evaluate(() => {
        const images = document.querySelectorAll<HTMLImageElement>(
          'article img, .note-body img, figure img, [class*="body"] img',
        );
        return [...images].filter((image) => image.offsetParent !== null && image.naturalHeight > 0).length;
      });
      const success = imageCount >= expectedCount;
      return { success, imageCount, message: `Expected >= ${expectedCount} images, found ${imageCount}` };
    });
  }

  /** Checks that the URL of a visible image contains a text, such as the host of note.com's images. */
  async validateImageSrcContains(expected: string): Promise<ImageValidationResult> {
    return await this.#check(async () => {
      const { matching, visible, sample } = await this.page.evaluate((part) => {
        const images = document.querySelectorAll<HTMLImageElement>(
          'article img, .note-body img, figure img, [class*="body"] img',
        );
        const urls = [...images].filter((image) => image.offsetParent !== null).map(({ src }) => src);
        return {
          matching: urls.filter((url) => url.includes(part)).length,
          visible: urls.length,
          sample: urls[0] ?? null,
        };
      }, expected);
      if (matching > 0) {
        const message = `Found ${matching}/${visible} image(s) with '${expected}' in src`;
        return { success: true, imageCount: matching, message };
      }
      const message = `No images found with '${expected}' in src. Sample src: ${sample}`;
      return { success: false, imageCount: visible, message };
    });
  }
}
