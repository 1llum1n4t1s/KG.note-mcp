import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  detectLocalImages,
  type ParsedArticle,
  parseMarkdownFile,
  replaceLocalImagePath,
} from "../../src/utils/file_parser.ts";
import { MarkdownFileNotFoundError } from "../../src/utils/markdown_file_error.ts";
import { afterTest } from "../helpers/after_test.ts";
import { denyFile } from "../helpers/denied_file.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

/** An empty folder by the path its files have once their links are resolved. */
function tempDirectory(): string {
  return realpathSync.native(makeTempDir());
}

/** Parses an article with this text in this folder. */
function parse(directory: string, content: string): ParsedArticle {
  const path = join(directory, "test.md");
  writeFileSync(path, content);
  return parseMarkdownFile(path);
}

/** A backslash is part of a file name on POSIX. */
const onWindows = test.if(process.platform === "win32");

describe("Parse Markdown File", () => {
  test("parse with yaml frontmatter", () => {
    const content = `---
title: YAML Title
tags:
  - tag1
  - tag2
---

This is the body content.

More body text here.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("YAML Title");
    expect(result.tags).toEqual(["tag1", "tag2"]);
    expect(result.body).toContain("This is the body content.");
    expect(result.body).toContain("More body text here.");
    expect(result.body).not.toContain("---");
    expect(result.body).not.toContain("title:");
  });

  test("parse with h1 title", () => {
    const content = `# Article Title

This is the body content.

## Section 1

Some section content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("Article Title");
    expect(result.body).not.toContain("# Article Title");
    expect(result.body).toContain("This is the body content.");
    expect(result.body).toContain("## Section 1");
  });

  test("parse with h2 title fallback", () => {
    const content = `## First Section Title

This is the body content.

### Subsection

Some content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("First Section Title");
    expect(result.body).not.toContain("## First Section Title");
    expect(result.body).toContain("This is the body content.");
  });

  test("parse with yaml and h1", () => {
    const content = `---
title: YAML Title
---

# H1 Title

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("YAML Title");
    expect(result.body).toContain("# H1 Title");
    expect(result.body).toContain("Body content.");
  });

  test("parse without title raises error", () => {
    const content = `Just some body content without any title.

No headings here.
`;
    expect(() => parse(tempDirectory(), content)).toThrow("タイトルが見つかりません");
  });

  test("parse nonexistent file raises error", () => {
    expect(() => parseMarkdownFile("/nonexistent/file.md")).toThrow(MarkdownFileNotFoundError);
  });

  test("the path of the file is kept", () => {
    const content = `# Title

Body content.
`;
    const directory = tempDirectory();
    const result = parse(directory, content);
    expect(result.title).toBe("Title");
    expect(result.sourcePath).toBe(join(directory, "test.md"));
  });
});

describe("Local Image Detection", () => {
  test("detect relative image", () => {
    const directory = tempDirectory();
    const content = `# Title

![Alt text](./images/test.png)

Body content.
`;
    const result = parse(directory, content);
    expect(result.localImages).toHaveLength(1);
    expect(result.localImages[0]?.markdownPath).toBe("./images/test.png");
    expect(result.localImages[0]?.altText).toBe("Alt text");
    expect(result.localImages[0]?.absolutePath).toBe(join(directory, "images", "test.png"));
  });

  test("detect multiple images", () => {
    const content = `# Title

![First image](./images/first.png)

Some text here.

![Second image](../shared/second.jpg)
`;
    const result = parse(tempDirectory(), content);
    expect(result.localImages).toHaveLength(2);
    expect(result.localImages[0]?.markdownPath).toBe("./images/first.png");
    expect(result.localImages[1]?.markdownPath).toBe("../shared/second.jpg");
  });

  test("ignore url images", () => {
    const content = `# Title

![Online image](https://example.com/image.png)

![Another online](http://example.com/image.jpg)

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.localImages).toHaveLength(0);
  });

  test("ignore data uri images", () => {
    const content = `# Title

![Data image](data:image/png;base64,iVBORw0KGgo...)

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.localImages).toHaveLength(0);
  });

  test("mixed local and url images", () => {
    const content = `# Title

![Local image](./images/local.png)

![URL image](https://example.com/remote.png)

![Another local](../other/image.jpg)
`;
    const result = parse(tempDirectory(), content);
    expect(result.localImages).toHaveLength(2);
    expect(result.localImages[0]?.markdownPath).toBe("./images/local.png");
    expect(result.localImages[1]?.markdownPath).toBe("../other/image.jpg");
  });

  test("empty alt text", () => {
    const content = `# Title

![](./images/no-alt.png)
`;
    const result = parse(tempDirectory(), content);
    expect(result.localImages).toHaveLength(1);
    expect(result.localImages[0]?.altText).toBe("");
  });
});

describe("YAMLFrontmatter Edge Cases", () => {
  test.each([
    ["title: [unclosed bracket\ninvalid: yaml: here", "YAML として読めません"],
    ["title: a: b\ntags: [x]", "YAML として読めません"],
    ["important text", "「キー: 値」の形ではありません"],
    ["- a\n- b", "「キー: 値」の形ではありません"],
    ["false", "「キー: 値」の形ではありません"],
  ])("invalid frontmatter is an error (%#)", (frontmatter, reason) => {
    expect(() => parse(tempDirectory(), `---\n${frontmatter}\n---\n\n# Title\n\nBody content.\n`)).toThrow(reason);
  });

  test.each(["---\n---\n", "---\n\n---\n", "---\n# comment\n---\n", "---\n{}\n---\n"])(
    "empty frontmatter is dropped (%#)",
    (frontmatter) => {
      const result = parse(tempDirectory(), `${frontmatter}# Title\n\na\n\n---\n\nb\n`);
      expect([result.title, result.body]).toEqual(["Title", "a\n\n---\n\nb"]);
    },
  );

  test("frontmatter ends at a line of three hyphens", () => {
    const result = parse(tempDirectory(), "---\ntitle: |\n  a\n  ---\n  b\ntags: [x]\n--- \nbody\n");
    expect([result.title, result.tags, result.body]).toEqual(["a\n---\nb", ["x"], "body"]);
  });

  test("byte order mark is dropped", () => {
    const result = parse(tempDirectory(), "\ufeff---\ntitle: T\ntags: [x]\n---\nbody");
    expect([result.title, result.tags, result.body]).toEqual(["T", ["x"], "body"]);
  });

  test("yaml with single tag as string", () => {
    const content = `---
title: Test Title
tags: single-tag
---

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.tags).toEqual(["single-tag"]);
  });

  test("yaml with empty title", () => {
    const content = `---
title: ""
---

# Actual Title

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("Actual Title");
  });

  test("yaml without ending delimiter", () => {
    const content = `---
title: Missing End

# Another Title

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.title).toBe("Another Title");
  });
});

describe("Body Normalization", () => {
  test("strip leading trailing whitespace", () => {
    const content = `---
title: Test Title
---


Body with leading blank lines.


`;
    const result = parse(tempDirectory(), content);
    expect(result.body).toBe("Body with leading blank lines.");
  });

  test("preserve internal blank lines", () => {
    const content = `# Title

First paragraph.

Second paragraph.
`;
    const result = parse(tempDirectory(), content);
    expect(result.body).toContain("First paragraph.");
    expect(result.body).toContain("Second paragraph.");
    expect(result.body).toContain("First paragraph.\n\nSecond paragraph.");
  });
});

describe("Eyecatch Parsing", () => {
  test("parse with eyecatch relative path", () => {
    const directory = tempDirectory();
    const content = `---
title: Test Title
eyecatch: ./images/header.png
---

Body content.
`;
    const result = parse(directory, content);
    expect(result.eyecatch).not.toBeNull();
    expect(result.eyecatch).toBe(join(directory, "images", "header.png"));
  });

  test("parse with eyecatch and tags", () => {
    const directory = tempDirectory();
    const content = `---
title: Article Title
tags: [Python, MCP]
eyecatch: ./images/eyecatch.jpg
---

This is the body.
`;
    const result = parse(directory, content);
    expect(result.title).toBe("Article Title");
    expect(result.tags).toEqual(["Python", "MCP"]);
    expect(result.eyecatch).toBe(join(directory, "images", "eyecatch.jpg"));
  });

  test("parse without eyecatch", () => {
    const content = `---
title: Test Title
---

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.eyecatch).toBeNull();
  });

  test("parse with empty eyecatch", () => {
    const content = `---
title: Test Title
eyecatch: ""
---

Body content.
`;
    const result = parse(tempDirectory(), content);
    expect(result.eyecatch).toBeNull();
  });

  test("parse eyecatch with parent directory", () => {
    const directory = tempDirectory();
    const content = `---
title: Test Title
eyecatch: ../shared/header.png
---

Body content.
`;
    const subdir = join(directory, "articles");
    mkdirSync(subdir, { recursive: true });
    const result = parse(subdir, content);
    expect(result.eyecatch).not.toBeNull();
    expect(result.eyecatch).toBe(join(directory, "shared", "header.png"));
  });
});

describe("Tags", () => {
  test.each(["2026", "0", "false", "{a: b}", "{}", "2026-01-01", "[2026]", "[a, yes]", "[[a]]"])(
    "other values are an error (%#)",
    (tags) => {
      expect(() => parse(tempDirectory(), `---\ntitle: T\ntags: ${tags}\n---\nbody`)).toThrow("引用符で囲んで");
    },
  );

  test.each([
    ["", []],
    ["[]", []],
    ['""', []],
    ["a", ["a"]],
    ['"2026"', ["2026"]],
    ['["2026", a, ""]', ["2026", "a"]],
  ])("strings are kept (%#)", (tags, expected) => {
    expect(parse(tempDirectory(), `---\ntitle: T\ntags: ${tags}\n---\nbody`).tags).toEqual(expected);
  });
});

describe("Body Around Title", () => {
  test.each([
    ["---\ntitle: T\n---\n\n    a\n    b\n\nc\n", "    a\n    b\n\nc"],
    ["# T\n\n    a\n\nc\n", "    a\n\nc"],
    ["# T\n \t\n\ta\n", "\ta"],
    ["a\n# T\nb\n", "a\n\nb"],
    ["a\n\n# T\nb\n", "a\n\nb"],
    ["- a\n# T\n\nb\n", "- a\n\nb"],
    ["a\n# T", "a"],
  ])("body (%#)", (content, body) => {
    const result = parse(tempDirectory(), content);
    expect([result.title, result.body]).toEqual(["T", body]);
  });
});

describe("Title Outside Code", () => {
  describe.each([
    "```sh\npip x\n# install\n```",
    "~~~\n# install\n~~~",
    "- a\n\n  ```\n  # in the item\n  ```",
    "<!--\n# hidden\n-->",
  ])("case (%#)", (block) => {
    test.each(["#", "##"])("code is kept (%#)", (marker) => {
      const result = parse(tempDirectory(), `${block}\n\n${marker} Real\n\nbody\n`);
      expect([result.title, result.body]).toEqual(["Real", `${block}\n\nbody`]);
    });
  });

  test("the heading is removed not the same line in code", () => {
    expect(parse(tempDirectory(), "```\n# T\n```\n\n# T\n\nbody\n").body).toBe("```\n# T\n```\n\nbody");
  });

  test("only code has no title", () => {
    expect(() => parse(tempDirectory(), "```\n# install\n```\n")).toThrow("タイトルが見つかりません");
  });

  test("full width space after the marker", () => {
    const result = parse(tempDirectory(), "#\u3000題\n\nbody\n");
    expect([result.title, result.body]).toEqual(["題", "body"]);
  });
});

const UPLOADED = "https://assets.st-note.com/x.png";

describe("Local Images As The Conversion Reads Them", () => {
  test.each([
    "```\n![a](./a.png)\n```",
    "~~~md\n![a](./a.png)\n~~~",
    "    ![a](./a.png)",
    "`![a](./a.png)`",
    "`` ` ![a](./a.png) ``",
    "\\![a](./a.png)",
    "!\\[a](./a.png)",
    "<!-- ![a](./a.png) -->",
    "![a]()",
  ])("text is no image (%#)", (text) => {
    const body = `b\n\n${text}\n\n![c](./c.png)`;
    expect(detectLocalImages(body, "/d").map((image) => image.markdownPath)).toEqual(["./c.png"]);
    expect(replaceLocalImagePath(body, "./a.png", UPLOADED)).toBe(body);
  });

  test("same path in code is not replaced", () => {
    const body = "`![a](./a.png)` ![a](./a.png)\n\n```\n![a](./a.png)\n```";
    const expected = `\`![a](./a.png)\` ![a](${UPLOADED})\n\n\`\`\`\n![a](./a.png)\n\`\`\``;
    expect(replaceLocalImagePath(body, "./a.png", UPLOADED)).toBe(expected);
  });

  describe.each([
    ["![a](a(1).png)", "a(1).png", "![a]({})"],
    ['![a](a(1).png "b")', "a(1).png", '![a]({} "b")'],
    ["![a](<my file.png>)", "my file.png", "![a]({})"],
    ["![a](<my file.png> 'b')", "my file.png", "![a]({} 'b')"],
    ["![a](a\\(1.png)", "a(1.png", "![a]({})"],
    ["![a](a&amp;b.png)", "a&b.png", "![a]({})"],
    ["![a](my file (1).png)", "my file (1).png", "![a]({})"],
    ["![a](my file (1).png (b))", "my file (1).png", "![a]({} (b))"],
    ["![a](my (file.png)", "my (file.png", "![a]({})"],
    ["![a [b] c](a.png)", "a.png", "![a [b] c]({})"],
    ["[![a](a.png)](https://www.python.org/)", "a.png", "[![a]({})](https://www.python.org/)"],
    ["![a][r]", "r.png", '![a]({} "t\\"")'],
    ["![r][]", "r.png", '![r]({} "t\\"")'],
    ["![r]", "r.png", '![r]({} "t\\"")'],
  ])("case (%#)", (image, path, replaced) => {
    test.each([
      "{}",
      "b\n{} c\nd",
      "## {} ##",
      "{}\n===",
      "->{}<-",
      "- b\n\n  1. c\n     {}\n- d",
      "-\t{}",
      "> b\n> > {}\nlazy {}",
      "**b {}** c  \n{}",
    ])("path and replacement (%#)", (context) => {
      const references = '\n\n[r]: r.png "t\\""\n';
      const body = context.replaceAll("{}", () => image) + references;
      const images = detectLocalImages(body, "/d");
      expect(images.map((image) => image.markdownPath)).toEqual([path]);
      expect(images.map((image) => image.absolutePath)).toEqual([resolve("/d", path)]);
      const expected = context.replaceAll("{}", () => replaced.replaceAll("{}", () => UPLOADED)) + references;
      expect(replaceLocalImagePath(body, path, UPLOADED)).toBe(expected);
    });
  });

  test("percent encoded path", () => {
    const directory = tempDirectory();
    writeFileSync(join(directory, "b%20c.png"), "");
    const images = detectLocalImages("![a](my%20file.png) ![b](b%20c.png) ![c](100%.png)", directory);
    expect(images.map((image) => image.markdownPath)).toEqual(["my%20file.png", "b%20c.png", "100%.png"]);
    expect(images.map((image) => basename(image.absolutePath))).toEqual(["my file.png", "b%20c.png", "100%.png"]);
  });
});

describe("Local Image Caption", () => {
  test("detect image with caption", () => {
    const directory = tempDirectory();
    const result = parse(directory, '# Title\n\n![説明](./images/a.png "キャプション")\n');
    expect(result.localImages).toHaveLength(1);
    expect(result.localImages[0]?.markdownPath).toBe("./images/a.png");
    expect(result.localImages[0]?.altText).toBe("説明");
    expect(result.localImages[0]?.absolutePath).toBe(join(directory, "images", "a.png"));
  });

  test("replace local image path keeps caption", () => {
    const body = '![説明](./images/a.png "キャプション")\n\n![b](./images/b.png)';
    const result = replaceLocalImagePath(body, "./images/a.png", "https://assets.st-note.com/a.png");
    expect(result).toBe('![説明](https://assets.st-note.com/a.png "キャプション")\n\n![b](./images/b.png)');
  });

  test("replace local image path without caption", () => {
    const result = replaceLocalImagePath("![b](./images/b.png)", "./images/b.png", "https://assets.st-note.com/b.png");
    expect(result).toBe("![b](https://assets.st-note.com/b.png)");
  });

  test.each([
    ["![a](./my image.png)", "./my image.png"],
    ['![a](./my image.png "cap")', "./my image.png"],
    ["![a](./a.png 'cap')", "./a.png"],
    ["![a](./a.png (cap))", "./a.png"],
  ])("detect path with spaces and title forms (%#)", (imageMarkdown, expectedPath) => {
    const result = parse(tempDirectory(), `# Title\n\n${imageMarkdown}\n`);
    expect(result.localImages.map((img) => img.markdownPath)).toEqual([expectedPath]);
  });

  test.each([
    ["![a](./my image.png)", "![a](https://assets.st-note.com/x.png)"],
    ["![a](./my image.png 'cap')", "![a](https://assets.st-note.com/x.png 'cap')"],
    ["![a](./my image.png (cap))", "![a](https://assets.st-note.com/x.png (cap))"],
  ])("replace path with spaces and title forms (%#)", (body, expected) => {
    expect(replaceLocalImagePath(body, "./my image.png", "https://assets.st-note.com/x.png")).toBe(expected);
  });
});

describe("Frontmatter Title As Written", () => {
  test.each(["1.10", "0.10", "007", "12:30", "yes", "No", "0", "1_000", "0x10", "1e3", ".inf", "2026", "2026-01-01"])(
    "plain value (%#)",
    (title) => {
      expect(parse(tempDirectory(), `---\ntitle: ${title}\n---\n# H\n`).title).toBe(title);
    },
  );

  test.each([
    ['"1.10"', "1.10"],
    ["1.10 # version", "1.10"],
    ["|\n  a\n  b", "a\nb"],
    [">\n  a\n  b", "a b"],
    ["'a: b'", "a: b"],
    ["2026-01-01 10:00:00", "2026-01-01 10:00:00"],
    ["a\ntitle: 1.0", "1.0"],
  ])("other forms (%#)", (value, title) => {
    expect(parse(tempDirectory(), `---\ntitle: ${value}\n---\n# H\n`).title).toBe(title);
  });

  test.each(["", "~", "null", '""', '" "', "# comment"])("no title is the heading (%#)", (value) => {
    expect(parse(tempDirectory(), `---\ntitle: ${value}\n---\n# H\n`).title).toBe("H");
  });

  test.each(["[a, b]", "[]", "{a: b}", "\n  - a"])("list or mapping is an error (%#)", (value) => {
    expect(() => parse(tempDirectory(), `---\ntitle: ${value}\n---\n# H\n`)).toThrow("title に文字列でない値");
  });

  test("character yaml refuses is an error", () => {
    expect(() => parse(tempDirectory(), "---\ntitle: a\u0007b\n---\nb\n")).toThrow("YAML として読めません");
  });

  test("date that does not exist is an error", () => {
    expect(() => parse(tempDirectory(), "---\ntitle: 2026-02-30\n---\n# H\n")).toThrow("YAML として読めません");
  });

  test.each(["--- ", "---\t", "---  \t"])("space after the first line (%#)", (line) => {
    const article = parse(tempDirectory(), `${line}\ntitle: T\ntags: [a]\n---\nbody\n`);
    expect([article.title, article.tags, article.body]).toEqual(["T", ["a"], "body"]);
  });

  test("text after the first line is no frontmatter", () => {
    expect(parse(tempDirectory(), "--- a\ntitle: T\n---\n\n# H\n").title).toBe("H");
  });
});

describe("Value That Holds Itself", () => {
  test.each([
    ["title: &a [*a]", 'title に文字列でない値があります: ["[...]"]。'],
    ["title: &a {b: *a}", 'title に文字列でない値があります: {"b":"[...]"}。'],
    ["title: T\ntags: &a [*a]", 'tags に文字列でない値があります: ["[...]"]。'],
    ["title: T\ntags: [b, &a [1, *a]]", 'tags に文字列でない値があります: ["1","[...]"]。'],
  ])("is shown in the error (%#)", (frontmatter, message) => {
    expect(() => parse(tempDirectory(), `---\n${frontmatter}\n---\nb`)).toThrow(message);
    expect(() => parse(tempDirectory(), `---\n${frontmatter}\n---\nb`)).toThrow("引用符で囲んで");
  });

  test("used twice is shown twice", () => {
    expect(() => parse(tempDirectory(), "---\ntitle: [&a [b], *a, {c: *a}]\n---\nb")).toThrow(
      '[["b"],["b"],{"c":["b"]}]',
    );
  });

  test("as the eyecatch is a path", () => {
    const directory = tempDirectory();
    expect(parse(directory, "---\ntitle: T\neyecatch: &a [*a]\n---\nb").eyecatch).toBe(join(directory, '["[...]"]'));
  });
});

describe("Title Heading Forms", () => {
  test.each([
    ["# 題 #\n\nb\n", "題", "b"],
    ["# 題 ##  \n\nb\n", "題", "b"],
    ["# C#\n\nb\n", "C#", "b"],
    ["題\n===\n\nb\n", "題", "b"],
    ["a\n\n題\n=\nb\n", "題", "a\n\nb"],
    ["長い\n題\n===\nb\n", "長い 題", "b"],
    [" # 題\n\nb\n", "題", "b"],
    ["a\n   # 題\nb\n", "題", "a\n\nb"],
    ["#\n\n# 題\n\nb\n", "題", "#\n\nb"],
    ["## a\n\n題\n===\n", "題", "## a"],
    ["## 題 ##\n\nb\n", "題", "b"],
    ["# **太字** `a` \\#\n\nb\n", "**太字** `a` \\#", "b"],
    ["a\n---\n\n# 題\n", "題", "a\n---"],
    ["> # 引用\n\n- # 項目\n\n# 題\n", "題", "> # 引用\n\n- # 項目"],
    ["    # コード\n\n# 題\n", "題", "    # コード"],
    ["##\u3000題\n\nb\n", "題", "b"],
    ["a\n#\u3000題\nb\n", "題", "a\n\nb"],
  ])("title and body (%#)", (content, title, body) => {
    const article = parse(tempDirectory(), content);
    expect([article.title, article.body]).toEqual([title, body]);
  });

  test.each(["題\n---\n\nb\n", "> # a\n", "- # a\n", "    # a\n", "#a\n"])("no title (%#)", (content) => {
    expect(() => parse(tempDirectory(), content)).toThrow("タイトルが見つかりません");
  });
});

describe("Local Image Paths", () => {
  test.each([
    "HTTPS://assets.st-note.com/x.png",
    "Http://assets.st-note.com/x.png",
    "DATA:image/png;base64,AAAA",
    "ftp://example.com/a.png",
  ])("scheme in any case is a url (%#)", (url) => {
    const article = parse(tempDirectory(), `# T\n\n![a](${url})\n`);
    expect([article.localImages, article.unsupportedImages]).toEqual([[], []]);
  });

  test("same image twice is one upload", () => {
    const article = parse(tempDirectory(), '# T\n\n![a](a.png) ![b](b.png)\n\n![c](a.png "d")\n');
    expect(article.localImages.map((image) => [image.markdownPath, image.altText])).toEqual([
      ["a.png", "a"],
      ["b.png", "b"],
    ]);
    const replaced = replaceLocalImagePath(article.body, "a.png", UPLOADED);
    expect(replaced).toBe(`![a](${UPLOADED}) ![b](b.png)\n\n![c](${UPLOADED} "d")`);
  });

  test("null character in the line", () => {
    const article = parse(tempDirectory(), "# T\n\na\u0000 ![b](b.png) ![c](c\u0000.png)\n");
    expect(article.localImages.map((image) => image.markdownPath)).toEqual(["b.png", "c�.png"]);
    const replaced = replaceLocalImagePath(article.body, "b.png", UPLOADED);
    expect(replaced).toBe(`a\u0000 ![b](${UPLOADED}) ![c](c\u0000.png)`);
  });

  onWindows.each([
    ["..\\..\\images\\a.png", "....\\images\\a.png", "images/a.png"],
    ["<..\\..\\images\\a.png>", "....\\images\\a.png", "images/a.png"],
    [".\\_s\\b.png", "._s\\b.png", "docs/x/_s/b.png"],
    ["..\\my%20file.png", "..\\my%20file.png", "docs/my file.png"],
    ["..\\_s\\my%20file.png", ".._s\\my%20file.png", "docs/_s/my file.png"],
    ["..\\_s\\my file.png", "..\\_s\\my file.png", "docs/_s/my file.png"],
  ])("backslash as separator (%#)", (written, markdownPath, file) => {
    const root = tempDirectory();
    const directory = join(root, "docs", "x");
    mkdirSync(dirname(join(root, file)), { recursive: true });
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(root, file), "");
    const [image] = parse(directory, `# T\n\n![a](${written})\n`).localImages;
    expect([image?.markdownPath ?? "", image?.absolutePath]).toEqual([markdownPath, join(root, file)]);
    expect(replaceLocalImagePath(`![a](${written})`, markdownPath, UPLOADED)).toBe(`![a](${UPLOADED})`);
  });

  onWindows.each([
    ["full", "![a][r]\n\n[r]: {}"],
    ["collapsed", "![R][]\n\n[r]: <{}> 'c'"],
    ["shortcut", "![r]\n\n[r]:\n{}\n'c'"],
    ["bracket-in-label", "![a\\]][a\\]]\n\n[a\\]]: {}"],
    ["in-quote", "> ![r]\n>\n> [r]:\n>   {}"],
    ["first-definition", "![r]\n\n[r]: {}\n[r]: none.png"],
  ])("backslash in a reference definition: %s", (_, markdown) => {
    const root = tempDirectory();
    const directory = join(root, "docs");
    mkdirSync(join(directory, "_s"), { recursive: true });
    mkdirSync(join(root, "_s"));
    writeFileSync(join(root, "_s", "a.png"), "");
    const body = markdown.replaceAll("{}", "..\\_s\\a.png");
    const [image] = parse(directory, `# T\n\n${body}\n`).localImages;
    expect(image?.absolutePath).toBe(join(root, "_s", "a.png"));
    expect(replaceLocalImagePath(body, image?.markdownPath ?? "", UPLOADED)).toContain(`(${UPLOADED}`);
  });

  test("path as markdown reads it comes first", () => {
    const directory = tempDirectory();
    mkdirSync(join(directory, "a"), { recursive: true });
    writeFileSync(join(directory, "a(1.png"), "");
    writeFileSync(join(directory, "a", "(1.png"), "");
    const [image] = parse(directory, "# T\n\n![a](a\\(1.png)\n").localImages;
    expect(image?.absolutePath).toBe(join(directory, "a(1.png"));
  });

  onWindows("drive letter is a local path", () => {
    const directory = tempDirectory();
    writeFileSync(join(directory, "a.png"), "");
    const [image] = parse(directory, `# T\n\n![a](<${directory}\\a.png>)\n`).localImages;
    expect(image?.absolutePath).toBe(join(directory, "a.png"));
  });
});

describe("Unsupported Images", () => {
  beforeEach(() => {
    for (const lookedAt of [
      spyOn(fs.realpathSync, "native"),
      spyOn(fs, "existsSync"),
      spyOn(fs, "statSync"),
      spyOn(fs, "lstatSync"),
      spyOn(fs, "readFileSync"),
      spyOn(fs, "openSync"),
    ]) {
      afterTest(() => {
        const paths = lookedAt.mock.calls.map(([path]) => String(path));
        lookedAt.mockRestore();
        expect(paths.filter((path) => path.startsWith("\\\\"))).toEqual([]);
      });
    }
  });

  onWindows.each([
    ["![a](//host/s/a.png)", "//host/s/a.png"],
    ["![a](\\\\host\\s\\a.png)", "\\\\host\\s\\a.png"],
    ["![a](<\\\\host\\s\\a.png>)", "\\\\host\\s\\a.png"],
    ["![a](\\\\\\\\host\\s\\a.png)", "\\\\\\\\host\\s\\a.png"],
    ["![a](/\\host\\s\\a.png)", "/\\host\\s\\a.png"],
    ["![a](\\/host/s/a.png)", "\\/host/s/a.png"],
    ["![a](%2F%2Fhost/s/a.png)", "%2F%2Fhost/s/a.png"],
    ["![a](%5C%5Chost/s/a.png)", "%5C%5Chost/s/a.png"],
    ["![a](//host/s/a b.png)", "//host/s/a b.png"],
    ["![a](\\\\?\\UNC\\host\\s\\a.png)", "\\\\?\\UNC\\host\\s\\a.png"],
    ["![a][r]\n\n[r]: //host/s/a.png", "//host/s/a.png"],
    ["![a][r]\n\n[r]: \\\\host\\s\\a.png", "\\\\host\\s\\a.png"],
  ])("network path (%#)", (image, path) => {
    const article = parse(tempDirectory(), `# T\n\n![b](b.png)\n\n${image}\n`);
    expect(article.localImages.map((local) => local.markdownPath)).toEqual(["b.png"]);
    expect(article.unsupportedImages).toEqual([path]);
  });

  test.each(["file:///C:/a.png", "FILE://host/s/a.png", "file:a.png"])("file url (%#)", (url) => {
    const article = parse(tempDirectory(), `# T\n\n![a](${url}) ![a](${url})\n`);
    expect([article.localImages, article.unsupportedImages]).toEqual([[], [url]]);
  });

  onWindows.each(["//host/s/a.png", "\\\\host\\s\\a.png", "/\\host\\s\\a.png"])("eyecatch (%#)", (path) => {
    const article = parse(tempDirectory(), `---\ntitle: T\neyecatch: ${path}\n---\nb\n`);
    expect([article.eyecatch, article.unsupportedImages]).toEqual([null, [path]]);
  });
});

describe("File That Cannot Be Looked At", () => {
  test("article", () => {
    const directory = tempDirectory();
    denyFile(join(directory, "denied.md"));
    expect(() => parseMarkdownFile(join(directory, "denied.md"))).toThrow("permission denied");
  });

  test("image", () => {
    const directory = tempDirectory();
    denyFile(join(directory, "denied%20a.png"));
    const [image] = parse(directory, "# T\n\n![a](denied%20a.png)\n").localImages;
    expect(image?.absolutePath).toBe(join(directory, "denied%20a.png"));
  });
});

describe("Path That Names No File", () => {
  const NAMES: readonly (readonly [string, string])[] = [
    ["missing", "none.md"],
    ["missing-directory", "none/a.md"],
    ["file-as-directory", "file.txt/a.md"],
    ["character-windows-refuses", "a?.md"],
    ["long-name", `${"x".repeat(300)}.md`],
  ];
  test.each([...NAMES, ["null", "a\u0000.md"] as const])("article is not found: %s", (_, name) => {
    const directory = tempDirectory();
    writeFileSync(join(directory, "file.txt"), "");
    expect(() => parseMarkdownFile(join(directory, name))).toThrow("ファイルが見つかりません");
  });

  test.each(NAMES)("image is left to the upload: %s", (_, name) => {
    const directory = tempDirectory();
    writeFileSync(join(directory, "file.txt"), "");
    const [image] = parse(directory, `# T\n\n![a](${name})\n`).localImages;
    expect(image?.absolutePath).toBe(resolve(directory, name));
  });
});
