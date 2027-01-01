import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { HtmlValidator } from "../e2e/helpers/html_validator.ts";

const validatorOf = (body: string): HtmlValidator => new HtmlValidator(`<html><body>${body}</body></html>`);
const PLAIN = validatorOf("<p>テキスト</p>");

test.each(["", " \n"])("an empty page is an error: %j", (html) => {
  expect(() => new HtmlValidator(html)).toThrow("HTML content cannot be empty");
});

describe("validateHeading", () => {
  test("finds a h2", () => {
    const result = validatorOf("<h2>テスト見出し</h2>").validateHeading(2, "テスト見出し");
    expect(result).toMatchObject({ success: true, actual: "テスト見出し" });
    expect(result.expected).toContain("h2");
  });

  test("finds a h3", () => {
    const result = validatorOf("<h3>H3見出し</h3>").validateHeading(3, "H3見出し");
    expect(result.success).toBe(true);
    expect(result.expected).toContain("h3");
  });

  test("fails without one", () => {
    expect(PLAIN.validateHeading(2, "存在しない見出し")).toMatchObject({ success: false, actual: null });
  });

  test("fails with another text", () => {
    expect(validatorOf("<h2>別の見出し</h2>").validateHeading(2, "期待する見出し").success).toBe(false);
  });
});

describe("validateBold", () => {
  test("finds strong", () => {
    const result = validatorOf("<p>通常 <strong>太字テキスト</strong> 後続</p>").validateBold("太字テキスト");
    expect(result.success).toBe(true);
    expect(result.expected).toContain("strong");
  });

  test("does not take b for it", () => {
    expect(validatorOf("<p>通常 <b>太字テキスト</b> 後続</p>").validateBold("太字テキスト").success).toBe(false);
  });

  test("fails without one", () => {
    expect(PLAIN.validateBold("テキスト").success).toBe(false);
  });
});

describe("validateStrikethrough", () => {
  test("finds s", () => {
    const result = validatorOf("<p>通常 <s>削除テキスト</s> 後続</p>").validateStrikethrough("削除テキスト");
    expect(result.success).toBe(true);
    expect(result.expected).toContain("<s>");
  });

  test("fails without one", () => {
    expect(PLAIN.validateStrikethrough("テキスト").success).toBe(false);
  });
});

describe("validateCodeBlock", () => {
  test("finds pre with code", () => {
    const result = validatorOf("<pre><code>print('hello')</code></pre>").validateCodeBlock("print('hello')");
    expect(result.success).toBe(true);
    expect(result.expected).toContain("<pre><code>");
  });

  test("finds a part of the code", () => {
    const validator = validatorOf("<pre><code>def foo():\n    return 42</code></pre>");
    expect(validator.validateCodeBlock("return 42").success).toBe(true);
  });

  test("fails without one", () => {
    expect(PLAIN.validateCodeBlock("テキスト").success).toBe(false);
  });
});

describe("validateAlignment", () => {
  test.each([
    ["center", "text-align: center"],
    ["right", "text-align: right"],
    ["center", "color: red; TEXT-ALIGN:center"],
  ] as const)("finds %s in the style %j", (alignment, style) => {
    const validator = validatorOf(`<p style="${style}">そろえたテキスト</p>`);
    expect(validator.validateAlignment("そろえたテキスト", alignment).success).toBe(true);
  });

  test("fails without one", () => {
    expect(PLAIN.validateAlignment("テキスト", "center").success).toBe(false);
  });
});

describe("validateBlockquote", () => {
  test("finds blockquote", () => {
    const result = validatorOf("<blockquote>引用テキスト</blockquote>").validateBlockquote("引用テキスト");
    expect(result.success).toBe(true);
    expect(result.expected).toContain("<blockquote>");
  });

  test("fails without one", () => {
    expect(PLAIN.validateBlockquote("テキスト").success).toBe(false);
  });
});

describe("validateLink", () => {
  const LINK = validatorOf('<a href="https://example.com">リンクテキスト</a>');

  test("finds a link", () => {
    expect(LINK.validateLink("リンクテキスト", "https://example.com").success).toBe(true);
  });

  test("fails with another URL", () => {
    expect(LINK.validateLink("リンクテキスト", "https://www.python.org/").success).toBe(false);
  });

  test("fails without one", () => {
    expect(PLAIN.validateLink("テキスト", "https://example.com").success).toBe(false);
  });
});

describe("validateHorizontalLine", () => {
  test("finds hr", () => {
    const result = validatorOf("<p>前</p><hr><p>後</p>").validateHorizontalLine();
    expect(result.success).toBe(true);
    expect(result.expected).toContain("<hr>");
  });

  test("counts them", () => {
    const result = validatorOf("<hr><hr><hr>").validateHorizontalLine();
    expect(result.success).toBe(true);
    expect(result.message).toContain("3");
  });

  test("fails without one", () => {
    expect(PLAIN.validateHorizontalLine().success).toBe(false);
  });
});

describe.each(["ul", "ol"] as const)("validateList of %s", (tag) => {
  const listOf = (...items: string[]): HtmlValidator =>
    validatorOf(`<${tag}>${items.map((item) => `<li>${item}</li>`).join("")}</${tag}>`);

  test("finds one item", () => {
    expect(listOf("項目1").validateList(tag, ["項目1"]).success).toBe(true);
  });

  test("finds several items", () => {
    const items = ["項目1", "項目2", "項目3"];
    expect(listOf(...items).validateList(tag, items).success).toBe(true);
  });

  test("fails with an item missing, and names it", () => {
    const result = listOf("項目1", "項目2").validateList(tag, ["項目1", "項目3"]);
    expect(result.success).toBe(false);
    expect(result.message).toContain("項目3");
  });

  test("fails without a list", () => {
    expect(PLAIN.validateList(tag, ["テキスト"]).success).toBe(false);
  });

  test("fails with the items of the other kind of list", () => {
    const other = tag === "ul" ? "ol" : "ul";
    const validator = validatorOf(`<${tag}><li>項目1<${other}><li>項目2</li></${other}></li></${tag}>`);
    expect(validator.validateList(other, ["項目1"]).success).toBe(false);
  });

  test("fails if no item is expected", () => {
    expect(listOf("項目1").validateList(tag, []).success).toBe(false);
  });
});
