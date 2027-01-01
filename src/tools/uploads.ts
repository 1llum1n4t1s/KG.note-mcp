import { z } from "zod";
import { insertAttachment } from "../api/attachments.ts";
import { insertImageViaApi, uploadBodyImage, uploadEyecatchImage } from "../api/images.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ADDS, REPLACES } from "../tool_annotations.ts";
import { optionalText } from "./arguments.ts";
import type { ToolServer } from "./tool_server.ts";

/** Adds the tools that upload an image or another file. */
export function addUploadTools(server: ToolServer, sessions: SessionManager): void {
  const load = () => sessions.load();

  server.addTextTool(
    "note_upload_eyecatch",
    {
      description: `記事のアイキャッチ（見出し）画像をアップロードします。

JPEG、PNG、GIF形式の画像をアップロードできます。
最大ファイルサイズは10MBです。
アップロードした画像は記事の見出し画像として設定されます。

note_list_articlesで記事一覧を取得し、IDを確認できます。`,
      inputSchema: {
        file_path: z.string().describe("アップロードする画像ファイルのパス"),
        note_id: z.string().describe("画像を関連付ける記事のキー（例: n1234567890ab）または数字のID"),
      },
      annotations: REPLACES,
    },
    requireSession(load, async (session, { file_path, note_id }) => {
      const { url } = await uploadEyecatchImage(session, file_path, note_id);
      return `アイキャッチ画像をアップロードしました。URL: ${url}`;
    }),
  );

  server.addTextTool(
    "note_upload_body_image",
    {
      description: `記事本文内に埋め込む画像をアップロードします。

JPEG、PNG、GIF形式の画像をアップロードできます。
最大ファイルサイズは10MBです。

**重要**: このツールは画像をアップロードしてURLを返すだけです。
画像を記事に直接挿入するには note_insert_body_image を使用してください。`,
      inputSchema: { file_path: z.string().describe("アップロードする画像ファイルのパス") },
      annotations: ADDS,
    },
    requireSession(load, async (session, { file_path }) => {
      const { url } = await uploadBodyImage(session, file_path);
      return (
        `本文用画像をアップロードしました。URL: ${url}\n\n` +
        "※画像を記事に直接挿入するには note_insert_body_image を使用してください。"
      );
    }),
  );

  server.addTextTool(
    "note_insert_body_image",
    {
      description: `記事本文内に画像を直接挿入します。

API経由で画像をアップロードし、本文の末尾に足して下書きとして保存します。
JPEG、PNG、GIF形式の画像を挿入できます。
最大ファイルサイズは10MBです。
公開済みの記事に note_update_article で保存した未公開の変更があるときは、
その変更の本文の末尾に画像を足して保存します。公開中の記事は変わりません。
有料記事は、有料部分の区切りを保てないので、このツールではなくnote.comのエディタで編集してください。

note_list_articlesで記事一覧を取得し、キーを確認できます。`,
      inputSchema: {
        file_path: z.string().describe("挿入する画像ファイルのパス"),
        article_id: z.string().describe("画像を挿入する記事のキー（例: n1234567890ab）"),
        caption: optionalText().describe("画像のキャプション（オプション）"),
      },
      annotations: ADDS,
    },
    requireSession(load, async (session, { file_path, article_id, caption }) => {
      const image = await insertImageViaApi(session, article_id, file_path, caption ?? undefined);
      const captionInfo = image.caption ? `、キャプション: ${image.caption}` : "";
      return [
        "画像を挿入しました。",
        `記事ID: ${image.articleId}、キー: ${image.articleKey}${captionInfo}`,
        `画像URL: ${image.imageUrl}`,
      ].join("\n");
    }),
  );

  server.addTextTool(
    "note_insert_attachment",
    {
      description: `記事本文の末尾に、読者がダウンロードできるファイル（PDF、ZIPなど）を添付します。

ファイルをアップロードし、記事の本文の末尾に添付を足して下書きとして保存します。
公開中の記事は変わりません。公開するには note_publish_article を使用してください。
空のファイルと、50MBを超えるファイルは添付できません。
1日にアップロードできる回数には、note.comの上限があります（無料会員は10回）。
有料記事は、有料部分の区切りを保てないので、このツールではなくnote.comのエディタで編集してください。

note_get_article の本文では、添付は <figure embedded-service="attachment" ...> の1行になります。
その行を残して note_update_article で保存すると添付が残り、行を消すと添付が外れます。`,
      inputSchema: {
        file_path: z.string().describe("添付するファイルのパス"),
        article_id: z.string().describe("ファイルを添付する記事のキー（例: n1234567890ab）"),
      },
      annotations: ADDS,
    },
    requireSession(load, async (session, { file_path, article_id }) => {
      const attachment = await insertAttachment(session, article_id, file_path);
      return [
        "ファイルを添付しました。",
        `記事ID: ${attachment.articleId}、キー: ${attachment.articleKey}`,
        `ファイル: ${attachment.filename}（${attachment.size}）`,
      ].join("\n");
    }),
  );
}
