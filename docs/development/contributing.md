# 開発ガイド

note-mcpへのコントリビューション方法を説明します。

## 開発環境のセットアップ

### 前提条件

- [Bun](https://bun.com/docs/installation) 1.5以上

### セットアップ手順

```bash
# リポジトリのクローン
git clone https://github.com/1llum1n4t1s/KG.note-mcp.git
cd KG.note-mcp

# 依存関係のインストール
bun install

# Playwrightブラウザのインストール
bun x playwright-core install chromium
```

## コード品質

### Linter・フォーマッター

Biomeを使用してコードスタイルを統一しています。

```bash
# Lint とフォーマットのチェック
bun run lint

# 自動修正とフォーマット
bun run lint:fix
```

`biome-ignore` で抑制するときは、理由を書いてください。

### 型チェック

TypeScriptで型チェックを行います。

```bash
bun run typecheck
```

### ast-grep の検査

Biome で表せない規則を `rules/` に置き、ast-grep で検査します。今は、次の書き方を禁じています。

- `rules/no-default-get-ts.yml`: note.com の応答を読むモジュール（`src/api/`、`src/auth/browser.ts`、`src/models.ts`）での、`項目 ?? 既定値`。応答は `src/api/responses.ts` のスキーマで検証してから読みます
- `rules/no-skip-in-e2e-ts.yml`: `tests/e2e/` での skip（`test.skip`・`test.skipIf`・`test.if`・`test.todo` など）。e2e の失敗は skip ではなくエラーにします
- `rules/no-literal-e2e-title-ts.yml`: `tests/e2e/` での、`[E2E-TEST` を含む文字列。e2e の下書きのタイトルは `tests/e2e/helpers/titles.ts` の `e2eTitle` だけで作り、プレフィックスで e2e の下書きをすべて見分けられるようにします
- `rules/no-root-logging-ts.yml`: `src/` での `console`。標準出力に書くと MCP の通信が壊れるためで、ログはモジュールの `getLogger`（`src/logger.ts`）に出します

```bash
# 規則そのもののテスト（rule-tests/）と、規則の検査
bun run rules
```

### コミット前のチェック

すべてのコードはコミット前に以下のチェックを通過する必要があります：

```bash
bun run lint:fix && bun run check
```

`bun run check` は、`lint`・`typecheck`・`rules` を順に実行します。

## テスト

### テストの実行

```bash
# e2e 以外の全テストを実行
bun run test

# 特定のテストを実行（-t は名前の正規表現）
bun test tests/unit/file_parser.test.ts -t "title"
```

どれもリポジトリの直下で実行します。ほかのフォルダーから実行すると、エラーで止まります。新しいテストファイルの先頭には `import "../isolation.ts";` を書きます（[e2e 以外のテストの遮断](testing.md#e2e-以外のテストの遮断)）。

E2Eテストは `bun run test` では走りません。開発用アカウントで `scripts/run_e2e_dev.sh` から走らせます（詳細: [テスト](testing.md)）。

## Investigatorモード

Investigatorモードは手元の PC で直接動かします。起動の手順は[Investigatorツールリファレンス](../api/investigator.md)の「手元で動かす」を参照してください。

### 環境変数

| 変数 | 説明 |
|------|------|
| `INVESTIGATOR_MODE=1` | Investigatorモード有効化 |
| `APP_DATA_DIR` | Investigator のキャプチャの保存先（未設定ならキャプチャの開始がエラーになる） |
| `USE_FILE_SESSION=1` | ファイルベースセッション（Investigatorモードでは必須） |
| `NOTE_MCP_DATA_DIR` | セッションファイルの保存先。開発用のデータディレクトリを指す（Investigatorモードでは空にできない。それ以外で未設定か空なら `~/.note-mcp`） |
| `NOTE_MCP_INVESTIGATOR_NO_SANDBOX=1` | Investigator のブラウザを Chromium のサンドボックスなしで起動（サンドボックスが使えない環境でだけ設定） |
| `NOTE_MCP_TEST_HEADLESS=false` | プレビュー表示でブラウザウィンドウを表示（未設定なら headless。ログインは常にウィンドウを表示） |

## プロジェクト構造

```
KG.note-mcp/
├── src/               # ソースコード（構成: architecture.md）
├── tests/             # テストコード
├── docs/              # ドキュメント
├── rules/             # ast-grep の規則
├── rule-tests/        # ast-grep の規則のテスト
├── scripts/           # 開発用スクリプト（scripts/run_e2e_dev.sh、scripts/merge-pr.sh）
├── CHANGELOG.md       # 利用者に影響する変更の履歴
├── package.json       # 依存関係とコマンド（バージョンもここだけに書く）
├── bun.lock           # 依存関係ロック
├── bunfig.toml        # テストの前に読み込む遮断の設定
├── biome.json         # Lint とフォーマットの設定
└── tsconfig.json      # 型チェックの設定
```

## コントリビューションの流れ

### 1. Issueの確認

- 既存のIssueを確認
- 新しいIssueがあれば作成

### 2. ブランチの作成

> 命名規則の詳細は `.claude/git-conventions.md` を参照してください。

```bash
git checkout -b feat/123-your-feature-name
```

### 3. 開発

- コードを変更
- テストを追加
- ドキュメントを更新
- 利用者に影響する変更なら `CHANGELOG.md` に 1 行追加（[バージョンと変更履歴](#バージョンと変更履歴)）

### 4. コミット

```bash
# 品質チェック
bun run lint:fix && bun run check

# テスト
bun run test

# コミット
git commit -m "feat: add your feature"
```

### 5. プルリクエスト

- プルリクエストを作成
- レビューを待つ
- 必要に応じて修正

### 6. マージ（メンテナー）

```bash
scripts/merge-pr.sh <PR番号>
```

CI の完了を待ち、成功したら squash マージします。その後、手元の `main` を更新し、PR の worktree とブランチ（手元とリモート）を削除します。次のときはマージせずに止まります。

- CI が失敗したか、PR にチェックがない
- PR が下書き、フォークからの PR、`main` 以外へのマージのどれか
- PR の head が、手元のブランチか、スクリプトが最初に読んだコミットと違う
- メインのチェックアウトか PR の worktree に、未コミットの変更がある
- メインのチェックアウトのブランチが `main` でない

git の管理外のファイル（`.gitignore` に当たるもの）は、worktree と一緒に消えます。マージの後の片付けに失敗すると、そこで止まり、0 以外の終了コードで終わります。

## Claude Code での開発

issue の着手からマージまでの手順は `CLAUDE.md` の「Issue Workflow」にあります。手順が使うコマンドとスキルは次のとおりです。

| 名前 | 提供元 |
|------|--------|
| `/start-issue`、`/merge-pr`、`issue-reporter`、`refactor-scan` | このリポジトリの `.claude/skills/` |
| `/ship`、`/code-review` | Claude Code の標準機能 |
| `superpowers:` で始まるスキル | プラグイン [superpowers](https://github.com/obra/superpowers) |

superpowers は、Claude Code の公式マーケットプレイスから導入します。

```bash
claude plugin install superpowers@claude-plugins-official
```

`/ship` は PR を作り、レビューの指摘や CI の失敗に対応し続けますが、マージはしません。重複コードを調べる `refactor-scan` には `similarity-ts`（`cargo install similarity-ts`）も必要です。

## コミットメッセージ

Conventional Commits形式を使用します：

| プレフィックス | 用途 |
|--------------|------|
| `feat:` | 新機能 |
| `fix:` | バグ修正 |
| `docs:` | ドキュメント |
| `refactor:` | リファクタリング |
| `test:` | テスト |
| `chore:` | その他 |

例：
```
feat: add table of contents support
fix: handle session expiration
docs: update authentication guide
```

## バージョンと変更履歴

### バージョンを書く場所

バージョンは `package.json` の `version` だけに書きます。`src/version.ts` がこの値を読み、MCP の `initialize` の応答（`serverInfo.version`）も同じ値を返します。

### バージョンの上げ方

1.0 までは、前のリリースからの変更に応じて次のように上げます。

| 変更の内容 | 上げる数字 | 例 |
|-----------|-----------|-----|
| 互換性のない変更か、機能の追加を含む | 2 つ目 | `0.2.0` → `0.3.0` |
| 修正だけ | 3 つ目 | `0.2.0` → `0.2.1` |

リリースの前に、`.claude/skills/visual-check/SKILL.md` の手順で、開発用アカウントの下書きのプレビューを目視します。

### CHANGELOG の書き方

利用者に影響する PR では、同じ PR で `CHANGELOG.md` の「未リリース」の節に 1 行足します。「未リリース」の節がなければ、次のバージョンの番号で `## [0.3.0] - 未リリース` のように作ります。テストや内部の整理だけの変更は書きません。

| 分類 | 書く変更 |
|------|---------|
| 互換性のない変更 | ツールの引数と出力、CLI の引数、環境変数など、利用者が使い方を直す必要が出るかもしれない変更 |
| 追加 | 新しい機能 |
| 変更 | 既存の機能の、使い方を直さなくてよい変更 |
| 修正 | 不具合の修正 |
| セキュリティ | 認証情報や通信の保護に関わる変更 |
| 削除 | なくした機能 |

- 日本語で、1 項目を 1〜2 文で書く
- 利用者から見た変化を書き、必要なら対処も添える
- 末尾に issue の番号を `(#464)` の形で付ける
- リリース前に取り消した変更は、項目ごと消す

## コードスタイル

### 命名規則

| 種類 | 形式 | 例 |
|------|------|-----|
| クラス・型 | PascalCase | `SessionManager` |
| 関数・変数 | camelCase | `getArticle` |
| 定数 | UPPER_SNAKE_CASE | `MAX_IMAGE_SIZE` |
| ファイル | snake_case | `file_session.ts` |
| MCP ツールの名前と引数 | snake_case | `note_get_article` |

### 型

関数の引数と、公開する関数の戻り値に型を書きます。`any` は使いません：

```typescript
export async function getArticle(session: Session, articleId: string): Promise<Article> {
  // ...
}
```

### TSDoc

公開する関数・クラスには、英語で TSDoc を書きます。型から分かることは書かず、送出するエラーなど、呼ぶ側に要ることを書きます：

```typescript
/**
 * Deletes a draft.
 *
 * @throws NoteAPIError If the article is no draft, cannot be read, or note.com refuses
 */
export async function deleteDraft(session: Session, articleKey: string): Promise<DeleteResult> {
  // ...
}
```

## ドキュメント

ドキュメントは GitHub でそのまま読む Markdown です。ビルドはしません。書き方は `.claude/docs.md` にあります。

### ドキュメント構造

```
docs/
├── index.md           # トップページ
├── quickstart.md      # クイックスタート
├── guide/             # ガイド
├── api/               # APIリファレンス
├── features/          # 機能詳細
└── development/       # 開発者向け
```
