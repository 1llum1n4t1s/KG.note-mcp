import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { htmlToMarkdown } from "../../src/utils/html_to_markdown.ts";
import { markdownToHtml } from "../../src/utils/markdown_to_html.ts";
import { withoutIds } from "../helpers/html.ts";

function paragraph(markdown: string): string {
  const html = withoutIds(markdownToHtml(markdown));
  const content = /^<p>(.*)<\/p>\n?$/s.exec(html)?.[1];
  if (content === undefined) throw new Error(`Expected one paragraph: ${html}`);
  return content;
}

describe("Strong After Cjk Punctuation", () => {
  test.each([
    [
      "ですがあるとき、**「掴んだ」**という感覚がありました。",
      "ですがあるとき、<strong>「掴んだ」</strong>という感覚がありました。",
    ],
    ["A1あ**「掴んだ」**い", "A1あ<strong>「掴んだ」</strong>い"],
    ["**｜重要《じゅうよう》**な情報", "<strong>｜重要《じゅうよう》</strong>な情報"],
  ])("issue examples (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });

  test.each([
    ["これは**私のやりたかったこと。**だからするの。", "これは<strong>私のやりたかったこと。</strong>だからするの。"],
    ["**これは太字になりません。**ご注意ください。", "<strong>これは太字になりません。</strong>ご注意ください。"],
    [
      "カッコに注意**（太字にならない）**文が続く場合に要警戒。",
      "カッコに注意<strong>（太字にならない）</strong>文が続く場合に要警戒。",
    ],
    [
      "**[製品ほげ](./product-foo)**と**[製品ふが](./product-bar)**をお試しください",
      '<strong><a href="./product-foo">製品ほげ</a></strong>と<strong><a href="./product-bar">製品ふが</a></strong>をお試しください',
    ],
    ["税込**¥10,000**で入手できます。", "税込<strong>¥10,000</strong>で入手できます。"],
    ['太郎は**"Hello"**といった', "太郎は<strong>&quot;Hello&quot;</strong>といった"],
    ["Go**「初心者」**を対象とした記事です。", "Go<strong>「初心者」</strong>を対象とした記事です。"],
    [".NET**（.NET Frameworkは不可）**では、", ".NET<strong>（.NET Frameworkは不可）</strong>では、"],
    ["𰻞𰻞**(ビャンビャン)**麺", "𰻞𰻞<strong>(ビャンビャン)</strong>麺"],
    ["葛󠄀**(こちらが正式表記)**城市", "葛󠄀<strong>(こちらが正式表記)</strong>城市"],
    ["**“︁Git”︁**Hub", "<strong>“︁Git”︁</strong>Hub"],
    ["**真，**她", "<strong>真，</strong>她"],
    ["a**〰**a", "a<strong>〰</strong>a"],
  ])("upstream cases (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });

  test("single asterisk becomes em", () => {
    expect(paragraph("*「掴んだ」*い")).toBe("<em>「掴んだ」</em>い");
  });
});

describe("Strikethrough Next To Cjk", () => {
  test.each([
    ["~~「掴んだ」~~い", "<s>「掴んだ」</s>い"],
    ["A1あ~~「掴んだ」~~い", "A1あ<s>「掴んだ」</s>い"],
    ["**~~「a」~~**い", "<strong><s>「a」</s></strong>い"],
  ])("issue examples (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });

  test.each([
    ["a~~a()~~あ", "a<s>a()</s>あ"],
    ["あ~~()a~~a", "あ<s>()a</s>a"],
    ["𩸽~~()a~~a", "𩸽<s>()a</s>a"],
    ["a~~a()~~𩸽", "a<s>a()</s>𩸽"],
    ["葛󠄀~~()a~~a", "葛󠄀<s>()a</s>a"],
    ["羽︀~~()a~~a", "羽︀<s>()a</s>a"],
    ["a~~「a~~」", "a<s>「a</s>」"],
    ["「~~a」~~a", "「<s>a」</s>a"],
    ["~~a~~：~~a~~", "<s>a</s>：<s>a</s>"],
    ["~~日本語。︀~~English.", "<s>日本語。︀</s>English."],
    ["~~“︁a”︁~~a", "<s>“︁a”︁</s>a"],
  ])("upstream cases (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });
});

describe("Unchanged", () => {
  test.each([
    ["a**b**c", "a<strong>b</strong>c"],
    ['**"a"**b', "**&quot;a&quot;**b"],
    ['a*"foo"*', "a*&quot;foo&quot;*"],
    ["a * foo bar*", "a * foo bar*"],
    ["foo*bar*", "foo<em>bar</em>"],
    ["5*6*78", "5<em>6</em>78"],
    ["foo_bar_", "foo_bar_"],
    ["_foo_bar_baz_", "<em>foo_bar_baz</em>"],
    ["foo-_(bar)_", "foo-<em>(bar)</em>"],
    ["*(*foo*)*", "<em>(<em>foo</em>)</em>"],
    ['**foo "*bar*" foo**', "<strong>foo &quot;<em>bar</em>&quot; foo</strong>"],
    ["__foo, __bar__, baz__", "<strong>foo, <strong>bar</strong>, baz</strong>"],
    ["*foo**bar**baz*", "<em>foo<strong>bar</strong>baz</em>"],
  ])("english emphasis (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });

  test.each([
    ["a~~b~~c", "a<s>b</s>c"],
    ["~~取り消し~~", "<s>取り消し</s>"],
    ['~~"a"~~b', "~~&quot;a&quot;~~b"],
    ['a~~"foo"~~', "a~~&quot;foo&quot;~~"],
    ["a ~~ b~~", "a ~~ b~~"],
    ["~~Hi~~ Hello, world!", "<s>Hi</s> Hello, world!"],
    ["This ~~~not~~~ strike.", "This ~<s>not</s>~ strike."],
    ["a~~()a~~a", "a~~()a~~a"],
  ])("english strikethrough (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });

  test.each([
    ["__「掴んだ」__い", "__「掴んだ」__い"],
    ["**😀**a", "**😀**a"],
    ["`**「a」**い`", "`**「a」**い`"],
    ["\\**「a」**い", "**「a」**い"],
    ["日本語**強調**です", "日本語<strong>強調</strong>です"],
  ])("cjk inputs (%#)", (markdown, expected) => {
    expect(paragraph(markdown)).toBe(expected);
  });
});

describe("Round Trip", () => {
  test.each(["<p>A1あ<strong>「掴んだ」</strong>い</p>", "<p><strong>｜重要《じゅうよう》</strong>な情報</p>"])(
    "strong round trip (%#)",
    (html) => {
      expect(`<p>${paragraph(htmlToMarkdown(html))}</p>`).toBe(html);
    },
  );

  test.each([
    ["<p>A1あ<s>「掴んだ」</s>い</p>", "<p>A1あ<s>「掴んだ」</s>い</p>"],
    ["<p>a<del>「b」</del>c</p>", "<p>a<s>「b」</s>c</p>"],
    ["<p>a<strike>「b」</strike>c</p>", "<p>a<s>「b」</s>c</p>"],
  ])("strikethrough round trip (%#)", (html, expected) => {
    expect(`<p>${paragraph(htmlToMarkdown(html))}</p>`).toBe(expected);
  });
});
