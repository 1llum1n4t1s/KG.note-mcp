# AGENTS.md

note.com の非公式 API を使う MCP サーバー(TypeScript、Bun 1.5+)。[drillan/note-mcp](https://github.com/drillan/note-mcp)(Python)の派生。利用者の本番アカウントの記事を扱うので、失敗を成功に見せないことと、テストが本番に届かないことを優先する。構成と設計判断は [DESIGN.md](DESIGN.md) を参照。

## 仕様と憲法

- 仕様は `docs/` と対象の issue の本文・コメント。曖昧なときは実装を止めて確認する(解釈の違いを実装に持ち込まないため)。
- 実装の原則は `.specify/memory/constitution.md`。特に次の条は例外を認めない。
  - テストを先に書いて利用者の承認を得て、失敗を確認してから実装する。
  - 品質チェックのエラーを解消してからコミットする。
  - 取得に失敗したとき、推測値や既定値で続けない。note.com の変化に気付けなくなる。
  - 実装前に既存のコードを探す。重複を見つけたら作業を止め、リファクタリングの計画を立てる。
  - 型注釈を付け、`any` と型エラーの無視を避ける。公開の関数・クラスには TSDoc を書く。
- ブランチ・コミット・worktree の名前は `.claude/git-conventions.md`。

## コマンドと完了条件

```bash
bun install
bun run test     # tests/unit・integration・contract・golden。tests/e2e は含まない
bun run check    # Biome、tsc、ast-grep(規則は rules/、その検査は rule-tests/)
```

CI(`.github/workflows/dependency-validation.yml`)は、Ubuntu と Windows でこの 2 つと同じ検査を実行する。

e2e は開発用アカウントでだけ、次のスクリプトから実行する。キーリングには本番のセッションがあることがあるため(詳細: `docs/development/testing.md`)。

```bash
NOTE_MCP_E2E_DEV_USER=<開発用ユーザー名> scripts/run_e2e_dev.sh <開発用データディレクトリ>
```

## 実装の制約

- 記事の操作は API で行う。Playwright はログイン、プレビュー、investigator だけに使う。
- ツールの失敗は文字列で返さず `ToolError` を送出する(返すと成功に見える)。
- note.com の応答は `src/api/responses.ts` のスキーマで検証してから読む。新しいエンドポイントは、開発用アカウントの応答を `tests/fixtures/note_responses/` に記録し、スキーマとテストを先に書く。
- 1 つのエンドポイントを呼ぶ箇所は 1 つにする。`api/` の import の向きは `docs/development/architecture.md` に従う(循環を避ける)。
- note.com の API は `src/api/client.ts` の `NoteAPIClient` で、ほかの HTTP は `src/http.ts` の `sendRequest` で送る。`fetch` を直接呼ばない(送信の前の失敗か後の失敗かを区別するため)。
- `src` は `console` を使わず、`src/logger.ts` の `getLogger` を使う(標準出力は MCP の通信に使うため)。
- import は拡張子 `.ts` 付きの相対パスで書く。再公開だけの `index.ts` は作らない。
- `tests/e2e/` の外は `tests/isolation.ts` がネットワーク・キーリング・ブラウザを遮断する。過去に本番へ下書きを作ったため、遮断を外さない。
- `tests/golden/` の期待値は、差分を読んでから記録し直す。
- テストと動作確認の URL は `.claude/rules/test-urls.md` の実在するものだけを使う。
- ルビ(`｜漢字《かんじ》`)は変換せずに送る。`<ruby>` タグは note.com が取り除く。

## 文書

- 利用者に影響する変更は `CHANGELOG.md`(書き方: `docs/development/contributing.md`)、変更の理由はコミットメッセージに書く。
- 調査で分かった note.com の動作は、issue のコメントと関係する `docs/` に書く。API の調査方法は `docs/api/investigator.md`。
- `docs/` は GitHub でそのまま読む Markdown。書き方は `.claude/docs.md`。
- 設計や計画のファイルはリポジトリに残さず、issue に書く。
