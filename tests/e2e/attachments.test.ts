import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getArticle } from "../../src/api/articles.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";
import { createWithTool, getArticleHtml } from "./helpers/drafts.ts";
import { parseHtml } from "./helpers/html_elements.ts";
import { realSession, setUpE2e } from "./helpers/setup.ts";
import { e2eTitle } from "./helpers/titles.ts";
import { callTool } from "./helpers/tools.ts";

setUpE2e();

async function attachmentKeys(articleKey: string): Promise<(string | undefined)[]> {
  return parseHtml(await getArticleHtml(articleKey))
    .all("figure")
    .filter(({ attributes }) => attributes.get("embedded-service") === "attachment")
    .map(({ attributes }) => attributes.get("embedded-content-key"));
}

/** One test only: it uses one of the uploads of the day, of which a free account has 10. */
describe("attachments", () => {
  test("note_insert_attachment survives saving the Markdown back (Issue #462)", async () => {
    const session = await realSession();
    const path = join(makeTempDir(), "memo.txt");
    writeFileSync(path, "memo\n");
    const title = e2eTitle("Attachment");
    const { key } = await createWithTool("note_create_draft", { title, body: "添付の前の段落" });

    const inserted = await callTool("note_insert_attachment", { file_path: path, article_id: key });
    expect(inserted).toStartWith("ファイルを添付しました。");

    const keys = await attachmentKeys(key);
    expect(keys).toEqual([expect.stringMatching(/./)]);

    const shown = await callTool("note_get_article", { article_id: key });
    const line = /^<figure embedded-service="attachment".*<\/figure>$/m.exec(shown)?.[0];
    expect(line, shown).toContain(String(keys[0]));
    expect(line).toContain(">memo.txt</a>");

    const { body } = await getArticle(session, key);
    expect(body).toContain(String(line));
    const updated = await callTool("note_update_article", { article_id: key, title, body });
    expect(updated).toStartWith("記事を更新しました。");

    expect(await attachmentKeys(key)).toEqual(keys);
    expect((await getArticle(session, key)).body).toBe(body);
  });
});
