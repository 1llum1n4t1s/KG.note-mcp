import type { Page } from "playwright-core";
import { parseHtml } from "./html_elements.ts";
import { elementResult, elementWith, playwrightFailure, type ValidationResult } from "./validation.ts";

const ARTICLE_BODY_SELECTOR = ".note-common-styles__textnote-body, .p-noteBody";
const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const SKIP_LINK_TEXT = "メインコンテンツへスキップ";
const TOC_POLL_INTERVAL_MS = 200;
const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Returns the texts of the links within the page, without the skip link and the links inside headings.
 *
 * note.com shows the table of contents inside the body, as links to `#` and the name of each heading (measured on
 * 2026-12-03). They are not looked up by the names of classes, which can change.
 */
function tocLinkTexts(html: string): string[] {
  return parseHtml(html)
    .all("a")
    .filter((link) => link.attributes.get("href")?.startsWith("#") && !link.isInside(HEADING_TAGS))
    .map((link) => link.text.trim().replace(/\s+/g, " "))
    .filter((text) => text !== SKIP_LINK_TEXT);
}

/** Checks a preview page that is open in a browser, with what its scripts have added. */
export class PreviewValidator {
  constructor(readonly page: Page) {}

  async #check(expected: string, check: () => Promise<ValidationResult>): Promise<ValidationResult> {
    try {
      return await check();
    } catch (error) {
      return { success: false, expected, actual: null, message: playwrightFailure(error) };
    }
  }

  async #findText(tag: string, text: string): Promise<ValidationResult> {
    const expected = elementWith(tag, text);
    return await this.#check(expected, async () => {
      const found = this.page.locator(tag).filter({ hasText: text });
      return elementResult(expected, (await found.count()) > 0 ? await found.first().innerText() : undefined);
    });
  }

  /** Checks that a heading of the level contains the text. */
  async validateHeading(level: 2 | 3, text: string): Promise<ValidationResult> {
    return await this.#findText(`h${level}`, text);
  }

  /** Checks that `<strong>` contains the text. */
  async validateBold(text: string): Promise<ValidationResult> {
    return await this.#findText("strong", text);
  }

  /** Checks that `<blockquote>` contains the text. */
  async validateBlockquote(text: string): Promise<ValidationResult> {
    return await this.#findText("blockquote", text);
  }

  async #waitForArticleBody(timeoutMs: number): Promise<void> {
    await this.page.locator(ARTICLE_BODY_SELECTOR).first().waitFor({ state: "visible", timeout: timeoutMs });
  }

  /**
   * Checks that the table of contents lists exactly the headings (Issue #486).
   *
   * An empty `<table-of-contents>` element does not count: it stays when the table of contents is not shown.
   *
   * @param headings The texts of the headings in their order; not empty, which a page without one would match
   * @param timeoutMs How long to wait for the body, and then for the table of contents, which is drawn later
   */
  async validateToc(headings: readonly string[], timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<ValidationResult> {
    if (headings.length === 0) throw new Error("headings must not be empty");
    const wanted = JSON.stringify(headings);
    const expected = `TOC links ${wanted}`;
    return await this.#check(expected, async () => {
      await this.#waitForArticleBody(timeoutMs);
      const deadline = performance.now() + timeoutMs;
      while (true) {
        const actual = JSON.stringify(tocLinkTexts(await this.page.content()));
        if (actual === wanted) return { success: true, expected, actual, message: `Found ${expected}` };
        if (performance.now() >= deadline) {
          return { success: false, expected, actual, message: `Expected ${expected}, found ${actual}` };
        }
        await this.page.waitForTimeout(TOC_POLL_INTERVAL_MS);
      }
    });
  }

  /**
   * Checks that note.com shows a formula.
   *
   * It is drawn by KaTeX as `<span class="katex-root"><span class="katex">` (measured on 2026-11-30), before that in
   * the shadow root of `<nwc-formula>`. The element alone is enough, because a closed shadow root cannot be read.
   *
   * @param formula A text the formula contains; any formula without it
   */
  async validateMath(formula = "", timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<ValidationResult> {
    const expected = formula === "" ? "A math element" : `A math element containing '${formula}'`;
    return await this.#check(expected, async () => {
      await this.#waitForArticleBody(timeoutMs);
      const { drawn, sources } = await this.page.evaluate(() => {
        const formulas = [...document.querySelectorAll("nwc-formula")];
        const roots = formulas.flatMap(({ shadowRoot }) => (shadowRoot === null ? [] : [shadowRoot]));
        const elements = [
          ...roots.flatMap((root) => [...root.querySelectorAll(".katex")]),
          ...document.querySelectorAll(".katex-root .katex"),
        ];
        const textOf = (element: Element): string => element.textContent ?? "";
        return { drawn: elements.map(textOf), sources: formulas.map(textOf) };
      });
      const texts = drawn.length > 0 ? drawn : sources;
      const actual = texts.length > 0 ? JSON.stringify(texts) : null;
      if (texts.some((text) => text.includes(formula))) {
        return { success: true, expected, actual, message: `Found ${expected}` };
      }
      const found = actual === null ? "no math element" : `only ${actual}`;
      return { success: false, expected, actual, message: `Expected ${expected}, found ${found}` };
    });
  }
}
