import { z } from "zod";
import { createDraft, getArticle, updateArticle } from "../api/articles.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ErrorCode, NoteAPIError } from "../errors.ts";
import { ADDS, READS, SETS } from "../tool_annotations.ts";
import { optionalTexts } from "./arguments.ts";
import { failedEmbedLines } from "./failed_embeds.ts";
import type { ToolServer } from "./tool_server.ts";

const rejectedTags = () =>
  optionalTexts().describe(
    "指定しないでください。指定するとエラーになります（タグは note_publish_article の tags で付けます）",
  );

/** Refuses tags, which note.com does not save on a draft (Issue #324). An empty list loses nothing and is accepted. */
function rejectDraftTags(tags: readonly string[] | null): void {
  if (tags === null || tags.length === 0) return;
  throw new NoteAPIError({
    code: ErrorCode.INVALID_INPUT,
    message:
      "下書きの作成・保存ではタグを付けられません（note.com が下書きにタグを保存しないため）。" +
      "タグは note_publish_article の tags で付けてください。",
    details: { tags },
  });
}

/** Adds the tools that create, read and change an article. */
export function addArticleTools(server: ToolServer, sessions: SessionManager): void {
  const load = () => sessions.load();

  server.addTextTool(
    "note_create_draft",
    {
      description: `note.comに下書き記事を作成します。

Markdown形式の本文をHTMLに変換してnote.comに送信します。
blockquote内の引用（— 出典名）はfigcaptionに自動入力されます。
URLだけの行は埋め込みになります。リンクにするときは <URL> と書きます。
note.com は下書きにタグを保存しないため、タグは付けられません。
タグは公開するときに note_publish_article の tags で付けます。

下書きを作った後に、埋め込みのキーの取得や本文の保存が失敗したときは、
下書きの記事キーと失敗した工程を含むエラーを返します。下書きは消さずに残します。
本文は保存されていない可能性があるので、note_update_article で本文を保存し直すか、
note_delete_draft で削除してください。`,
      inputSchema: {
        title: z.string().describe("記事のタイトル"),
        body: z.string().describe("記事の本文（Markdown形式）"),
        tags: rejectedTags(),
      },
      annotations: ADDS,
    },
    requireSession(load, async (session, { title, body, tags }) => {
      rejectDraftTags(tags);
      const article = await createDraft(session, { title, body });
      return [
        `下書きを作成しました。ID: ${article.id}、キー: ${article.key}`,
        ...failedEmbedLines(article.failedEmbedUrls),
      ].join("\n");
    }),
  );

  server.addTextTool(
    "note_get_article",
    {
      description: `記事の内容を取得します。

指定したキーの記事のタイトル、本文、ステータスを取得します。
記事を編集する前に既存内容を確認する際に使用します。
公開済みの記事に note_update_article で保存した未公開の変更があるときは、
公開中の内容ではなく、その変更（note_publish_article で公開される内容）を返します。

推奨ワークフロー:
1. note_get_article で既存内容を取得
2. 取得した内容を元に編集を決定
3. note_update_article で更新を保存`,
      inputSchema: { article_id: z.string().describe("取得する記事のキー（例: n1234567890ab）") },
      annotations: READS,
    },
    requireSession(load, async (session, { article_id }) => {
      const { title, status, tags, body } = await getArticle(session, article_id);
      return [
        "記事を取得しました。",
        "",
        `タイトル: ${title}`,
        `ステータス: ${status}`,
        ...(tags.length > 0 ? [`タグ: ${tags.join(", ")}`] : []),
        "",
        "本文:",
        body,
      ].join("\n");
    }),
  );

  server.addTextTool(
    "note_update_article",
    {
      description: `既存の記事を更新します。

編集前にnote_get_articleで既存内容を取得することを推奨します。
Markdown形式の本文をHTMLに変換してnote.comに送信します。
URLだけの行は埋め込みになります（article_id には記事キーが必要）。リンクにするときは <URL> と書きます。
更新は下書きとして保存され、note.com は下書きにタグを保存しないため、タグは変えられません。
タグは公開するときに note_publish_article の tags で付けます。
有料記事は、有料部分の区切りを保てないので、このツールではなくnote.comのエディタで編集してください。`,
      inputSchema: {
        article_id: z
          .string()
          .describe("更新する記事のキー（例: n1234567890ab）または数字のID。本文に埋め込みがあるときはキーが必要"),
        title: z.string().describe("新しいタイトル"),
        body: z.string().describe("新しい本文（Markdown形式）"),
        tags: rejectedTags(),
      },
      annotations: SETS,
    },
    requireSession(load, async (session, { article_id, title, body, tags }) => {
      rejectDraftTags(tags);
      const article = await updateArticle(session, article_id, { title, body });
      return [`記事を更新しました。ID: ${article.id}`, ...failedEmbedLines(article.failedEmbedUrls)].join("\n");
    }),
  );
}
