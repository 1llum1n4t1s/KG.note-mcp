import { listArticles } from "../api/listing.ts";
import type { SessionManager } from "../auth/session.ts";
import { requireSession } from "../decorators.ts";
import { ToolError } from "../errors.ts";
import { ArticleStatus } from "../models.ts";
import { READS } from "../tool_annotations.ts";
import { integer, optionalText } from "./arguments.ts";
import type { ToolServer } from "./tool_server.ts";

/** Private and deleted are shown as note.com names them: what they mean for an article was not measured. */
const STATUS_LABELS: Readonly<Record<ArticleStatus, string>> = {
  [ArticleStatus.DRAFT]: "下書き",
  [ArticleStatus.PUBLISHED]: "公開済み",
  [ArticleStatus.PRIVATE]: ArticleStatus.PRIVATE,
  [ArticleStatus.DELETED]: ArticleStatus.DELETED,
};

const STATUS_FILTERS = [...Object.values(ArticleStatus), "all"].join("/");

function statusFilter(name: string | null): ArticleStatus | undefined {
  if (name === null || name === "all") return undefined;
  const status = Object.values(ArticleStatus).find((known) => known === name);
  if (status !== undefined) return status;
  throw new ToolError(`無効なステータスです: ${name}。${STATUS_FILTERS}のいずれかを指定してください。`);
}

/** Adds the tool that lists the user's articles. */
export function addListingTool(server: ToolServer, sessions: SessionManager): void {
  server.addTextTool(
    "note_list_articles",
    {
      description: `自分の記事一覧を取得します。

ステータスでフィルタリングできます。件数と続きの有無は、フィルタした後の値です。
続きを取得するときは、status と limit を変えずに page を 1 ずつ増やします。
公開済みの記事に note_update_article で保存した未公開の変更があるときは、
その変更のタイトルを表示します。`,
      inputSchema: {
        status: optionalText().describe(`フィルタするステータス（${STATUS_FILTERS}）`),
        page: integer(1).describe("ページ番号（1から開始）"),
        limit: integer(10).describe("1ページあたりの記事数（最大10）"),
      },
      annotations: READS,
    },
    requireSession(
      () => sessions.load(),
      async (session, { status, page, limit }) => {
        const result = await listArticles(session, { status: statusFilter(status), page, limit });
        const { articles, total } = result;
        if (total === 0) return "記事が見つかりませんでした。";
        if (articles.length === 0) {
          return (
            `ページ${result.page}には記事がありません。` +
            `条件に合う記事は${total}件で、最後のページは${Math.ceil(total / limit)}です。`
          );
        }
        return [
          `記事一覧（${total}件中${articles.length}件、ページ${result.page}）:`,
          ...articles.map((a) => `  - [${STATUS_LABELS[a.status]}] ${a.title} (ID: ${a.id}、キー: ${a.key})`),
          ...(result.hasMore ? [`  （続きはpage=${result.page + 1}で取得できます）`] : []),
        ].join("\n");
      },
    ),
  );
}
