import { z } from "zod";
import { deleteAllDrafts, deleteDraft, previewAllDraftsDeletion, previewDraftDeletion } from "../api/deletion.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ToolError } from "../errors.ts";
import type { BulkDeletePreview, BulkDeleteResult, DeletePreview } from "../models.ts";
import { SETS } from "../tool_annotations.ts";
import { flag } from "./arguments.ts";
import type { ToolServer } from "./tool_server.ts";

function previewText({ articleTitle, articleKey, status, message }: DeletePreview): string {
  return [
    "削除対象の記事:",
    `  タイトル: ${articleTitle}`,
    `  キー: ${articleKey}`,
    `  ステータス: ${status}`,
    "",
    message,
  ].join("\n");
}

function bulkPreviewText({ totalCount, articles, message }: BulkDeletePreview): string {
  if (totalCount === 0) return message;
  const remaining = totalCount - articles.length;
  return [
    `削除対象の下書き記事（${totalCount}件）:`,
    ...articles.map(({ title, articleKey }) => `  - ${title} (キー: ${articleKey})`),
    ...(remaining > 0 ? [`  ... 他 ${remaining}件`] : []),
    "",
    message,
  ].join("\n");
}

function bulkResultText({ deletedArticles, failedArticles, keptArticles, message }: BulkDeleteResult): string {
  const deleted = deletedArticles.map(({ title }) => `  - ${title}`);
  const kept = keptArticles.map(({ title }) => `  - ${title}`);
  const failed = failedArticles.map(({ title, error }) => `  - ${title}: ${error}`);
  return [
    message,
    ...(deleted.length > 0 ? ["", "削除成功:", ...deleted] : []),
    ...(kept.length > 0 ? ["", "下書きではなくなっていたため残した記事:", ...kept] : []),
    ...(failed.length > 0 ? ["", "削除失敗:", ...failed] : []),
  ].join("\n");
}

/** Adds the tools that delete drafts, which only show what they would delete unless `confirm` is true. */
export function addDeletionTools(server: ToolServer, sessions: SessionManager): void {
  const load = () => sessions.load();
  const confirm = () => flag(false).describe("削除を実行する場合はTrue、確認のみの場合はFalse");

  server.addTextTool(
    "note_delete_draft",
    {
      description: `下書き記事を削除します。

指定した下書き記事を削除します。公開済みなど、下書き以外の記事は削除できません。

2段階確認フロー:
1. confirm=False: 削除対象の記事情報を表示（実際の削除は行わない）
2. confirm=True: 実際に削除を実行

**注意**: 削除は取り消しできません。`,
      inputSchema: {
        article_key: z.string().describe("削除する記事のキー（例: n1234567890ab）"),
        confirm: confirm(),
      },
      annotations: SETS,
    },
    requireSession(load, async (session, { article_key, confirm }) =>
      confirm
        ? (await deleteDraft(session, article_key)).message
        : previewText(await previewDraftDeletion(session, article_key)),
    ),
  );

  server.addTextTool(
    "note_delete_all_drafts",
    {
      description: `すべての下書き記事を一括削除します。

認証ユーザーのすべての下書き記事を削除します。
公開済みの記事は、未公開の変更があっても対象外です。
実行時は、1 件ごとに削除の直前で状態を確かめ、公開されるなどして下書きではなくなった記事は
削除せずに残します。

2段階確認フロー:
1. confirm=False: 削除対象の記事一覧を表示（実際の削除は行わない）
2. confirm=True: 実際に削除を実行

**注意**: 削除は取り消しできません。

記事の一覧を最後のページまで読めないとき（上限のページ数を超えたときなど）は、
確認時も実行時も削除せずにエラーを返します。

実行時、通信の失敗（時間切れなど）で 1 件の状態の確認か削除が失敗したときと、応答から
削除の成否を読めないときは、そこで中断してエラーを返します。エラーには、それまでに削除した下書きと、下書きではなくなって
いたため残した記事（どちらもタイトルとキー）、削除に失敗した下書き、中断した下書き、
削除していない件数が並びます。中断した下書きは、状態を確かめられなかったときは削除して
おらず、削除を送った後の失敗のときは削除されたか不明です。

呼び出しが取り消されたときとサーバーが終わるときは、送った 1 件の削除の結果だけを待ち、
次の下書きは削除しません。

note.com が一部の下書きの確認か削除だけを拒否したときは、削除できた下書き、残した記事、
失敗した下書きを結果として返します。失敗した下書きがあり、1 件も削除できなかったときは、
同じ内容をエラーで返します。`,
      inputSchema: { confirm: confirm() },
      annotations: SETS,
    },
    requireSession(load, async (session, { confirm }, { signal }) => {
      if (!confirm) return bulkPreviewText(await previewAllDraftsDeletion(session));
      const result = await deleteAllDrafts(session, signal);
      const text = bulkResultText(result);
      // Not an error when some were deleted: a client may drop or retry a failed call as if nothing was done
      if (result.failedCount > 0 && result.deletedCount === 0) throw new ToolError(text);
      return text;
    }),
  );
}
