import { publishArticle, publishNewArticle } from "../api/publishing.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ErrorCode, NoteAPIError, ToolError } from "../errors.ts";
import type { Article, Session } from "../models.ts";
import { REPLACES } from "../tool_annotations.ts";
import { optionalText, optionalTexts } from "./arguments.ts";
import { readMarkdownFile } from "./markdown_file.ts";
import type { ToolServer } from "./tool_server.ts";

interface PublishArguments {
  readonly article_id: string | null;
  readonly file_path: string | null;
  readonly title: string | null;
  readonly body: string | null;
  readonly tags: readonly string[] | null;
}

async function publish(
  session: Session,
  { article_id, file_path, title, body, tags }: PublishArguments,
): Promise<Article> {
  if (article_id !== null) {
    if (title !== null || body !== null) {
      // They would be ignored and the saved content published (Issue #470)
      throw new NoteAPIError({
        code: ErrorCode.INVALID_INPUT,
        message:
          "article_id と title・body は一緒に指定できません。何も公開していません。" +
          "article_id を指定すると、保存済みの内容を公開します。" +
          "内容を直して公開するときは、note_update_article で保存してから article_id だけで公開してください。" +
          "新規記事を公開するときは、article_id を省略してください。",
        details: { article_id },
      });
    }
    const fileTags = tags === null && file_path !== null ? readMarkdownFile(file_path).tags : undefined;
    return await publishArticle(session, article_id, tags ?? fileTags);
  }
  if (title === null || body === null) {
    throw new ToolError("article_idまたは（titleとbody）のいずれかを指定してください。");
  }
  return await publishNewArticle(session, { title, body, tags: tags ?? [] });
}

/** Adds the tool that publishes an article. */
export function addPublishingTool(server: ToolServer, sessions: SessionManager): void {
  server.addTextTool(
    "note_publish_article",
    {
      description: `記事を公開します。

既存の下書きを公開するか、新規記事を作成して即公開できます。
article_idを指定すると既存の下書きを公開します。title/bodyと一緒に指定するとエラーになります。
title/bodyを指定すると新規記事を作成して公開します。新規記事は下書きを作ってから公開し、
途中で失敗すると、作った記事の記事キーと、未公開か、公開済みか、公開されたか分からないかをエラーで返します。
公開されたか分からないときは、公開し直す前に、エラーに書かれた方法で確かめてください（既存の下書きも同じ）。
未公開の下書きは残るので、article_id にそのキーを渡して公開し直すか、削除してください。
ただし下書きの本文の保存までに失敗したときは、本文が保存されていない可能性があるので、
公開し直さずに note_update_article で本文を保存し直すか、削除してください（エラーに書かれます）。
URLだけの行は埋め込みになります。note.com に登録されていない埋め込みが本文にあるときは、
既存の下書きも新規記事も公開せず、その URL と記事キーをエラーで返します。
同じ本文で note_update_article をもう一度実行するか（登録できることがあります）、本文の URL を直すか、
<URL> と書いてリンクにしてから公開してください。
価格か有料部分の区切りがある記事は公開せず、エラーを返します。note.comのエディタで公開してください。

既存の下書きを公開する際、tagsが未指定でfile_pathが指定されている場合、
Markdownファイルのフロントマターからタグを取得します。`,
      inputSchema: {
        article_id: optionalText().describe("公開する下書き記事のキー（例: n1234567890ab。新規作成時は省略）"),
        file_path: optionalText().describe("タグを取得するMarkdownファイルのパス"),
        title: optionalText().describe("記事タイトル（新規作成時は必須）"),
        body: optionalText().describe("記事本文（Markdown形式、新規作成時は必須）"),
        tags: optionalTexts().describe("記事のタグ（#なしでも可）"),
      },
      annotations: REPLACES,
    },
    requireSession(
      () => sessions.load(),
      async (session, args) => {
        const { id, url } = await publish(session, args);
        return `記事を公開しました。ID: ${id}${url ? `、URL: ${url}` : ""}`;
      },
    ),
  );
}
