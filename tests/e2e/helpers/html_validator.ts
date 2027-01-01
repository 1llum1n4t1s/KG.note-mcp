import { type HtmlElement, parseHtml } from "./html_elements.ts";
import { elementResult, elementWith, type ValidationResult } from "./validation.ts";

/** Checks the HTML of a preview page without a browser. What scripts add is left to `PreviewValidator`. */
export class HtmlValidator {
  readonly #root: HtmlElement;

  constructor(html: string) {
    if (html.trim() === "") throw new Error("HTML content cannot be empty");
    this.#root = parseHtml(html);
  }

  #findText(tag: string, text: string): ValidationResult {
    const found = this.#root.all(tag).find((element) => element.text.includes(text));
    return elementResult(elementWith(tag, text), found?.text.trim());
  }

  /** Checks that a heading of the level contains the text. */
  validateHeading(level: 2 | 3, text: string): ValidationResult {
    return this.#findText(`h${level}`, text);
  }

  /** Checks that `<strong>` contains the text. */
  validateBold(text: string): ValidationResult {
    return this.#findText("strong", text);
  }

  /** Checks that `<s>` contains the text. */
  validateStrikethrough(text: string): ValidationResult {
    return this.#findText("s", text);
  }

  /** Checks that `<blockquote>` contains the text. */
  validateBlockquote(text: string): ValidationResult {
    return this.#findText("blockquote", text);
  }

  /** Checks that the first `<code>` of a `<pre>` contains the code. */
  validateCodeBlock(code: string): ValidationResult {
    const texts = this.#root.all("pre").map((element) => element.all("code")[0]?.text);
    return elementResult(
      `<pre><code> containing '${code}'`,
      texts.find((text) => text?.includes(code)),
    );
  }

  /** Checks that an element with the `text-align` in its style contains the text. */
  validateAlignment(text: string, alignment: "center" | "right" | "left"): ValidationResult {
    const pattern = new RegExp(`text-align:\\s*${alignment}`, "i");
    const found = this.#root.descendants.find(
      (element) => pattern.test(element.attributes.get("style") ?? "") && element.text.includes(text),
    );
    return elementResult(`Element with text-align: ${alignment} containing '${text}'`, found?.text.trim());
  }

  /** Checks that a link with exactly the URL contains the text. */
  validateLink(text: string, url: string): ValidationResult {
    const links = this.#root.all("a").filter(({ attributes }) => attributes.get("href") === url);
    const found = links.find((link) => link.text.includes(text));
    return elementResult(`<a href='${url}'> containing '${text}'`, found?.text.trim());
  }

  /** Checks that there is a `<hr>`. */
  validateHorizontalLine(): ValidationResult {
    const expected = "<hr> element";
    const count = this.#root.all("hr").length;
    if (count === 0) return { success: false, expected, actual: null, message: "No <hr> element found" };
    return { success: true, expected, actual: "<hr>", message: `Found ${count} <hr> element(s)` };
  }

  /** Checks that each text is in an item directly in a list of the kind. */
  validateList(tag: "ul" | "ol", texts: readonly string[]): ValidationResult {
    const expected = `<${tag}> with items: ${JSON.stringify(texts)}`;
    const failure = (message: string, actual: string | null = null): ValidationResult => ({
      success: false,
      expected,
      actual,
      message,
    });
    if (texts.length === 0) return failure("No items provided for validation");
    const lists = this.#root.all(tag);
    if (lists.length === 0) return failure(`No <${tag}> element found`);

    const items = lists.flatMap((list) => list.childElements.filter((child) => child.tag === "li"));
    const missing = texts.filter((text) => !items.some((item) => item.text.includes(text)));
    if (missing.length > 0) {
      const names = JSON.stringify(missing);
      return failure(`Missing ${missing.length} item(s) in <${tag}>: ${names}`, `Missing: ${names}`);
    }
    const found = `Found all ${texts.length} item(s)`;
    return { success: true, expected, actual: found, message: found };
  }
}
