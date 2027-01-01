import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { parseHtml } from "../e2e/helpers/html_elements.ts";

describe("parseHtml", () => {
  test("gives the text with its character references resolved", () => {
    const html = "<h2>A &amp; <b>B&#39;</b><!-- c -->、a < b</h2><p>後</p>";
    const [heading] = parseHtml(html).all("h2");
    expect(heading?.text).toBe("A & B'、a < b");
  });

  test("gives no text of scripts and styles", () => {
    expect(parseHtml("<div><script>'<h2>x</h2>'</script><style>p{}</style>本文</div>").text).toBe("本文");
    expect(parseHtml("<script>'<h2>x</h2>'</script>").all("h2")).toEqual([]);
  });

  test("gives the attributes", () => {
    const [image] = parseHtml(`<IMG Src="a?b=1&amp;c=2" alt='q"' data-x>`).all("img");
    expect(Object.fromEntries(image?.attributes ?? [])).toEqual({ src: "a?b=1&c=2", alt: 'q"', "data-x": "" });
  });

  test("keeps what follows a void element beside it", () => {
    const [paragraph] = parseHtml("<p>前<br>中<img src=a><hr/>後</p>").all("p");
    expect(paragraph?.childElements.map(({ tag }) => tag)).toEqual(["br", "img", "hr"]);
    expect(paragraph?.text).toBe("前中後");
  });

  test("tells the direct children from what is deeper", () => {
    const root = parseHtml("<ul><li>1<ol><li>2</li></ol></li><li>3</li></ul><p>4</p>");
    expect(root.childElements.map(({ tag }) => tag)).toEqual(["ul", "p"]);
    expect(root.all("li").map(({ text }) => text)).toEqual(["12", "2", "3"]);
    expect(root.all("ul").flatMap(({ childElements }) => childElements.map(({ text }) => text))).toEqual(["12", "3"]);
  });

  test("ends an element whose end tag is missing with the one around it", () => {
    const root = parseHtml("<ul><li>1<li>2</ul><p>後");
    expect(root.childElements.map(({ tag, text }) => [tag, text])).toEqual([
      ["ul", "12"],
      ["p", "後"],
    ]);
  });

  test("tells what an element is inside", () => {
    const [link] = parseHtml('<h2><span><a href="#a">x</a></span></h2>').all("a");
    expect(link?.isInside(["h1", "h2"])).toBe(true);
    expect(link?.isInside(["h3"])).toBe(false);
  });
});
