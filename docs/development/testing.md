# テスト

note-mcp のテストの種類と走らせ方を説明します。

## テストの種類

| 種類 | 場所 | 説明 |
|------|------|------|
| ユニットテスト | `tests/unit/` | 個別モジュールの単体テスト |
| 統合テスト | `tests/integration/` | 複数モジュール間の結合テスト |
| E2Eテスト | `tests/e2e/` | 実環境でのエンドツーエンドテスト |
| ゴールデンテスト | `tests/golden/` | Markdown ↔ HTML 変換とローカル画像の検出の入力と出力の組（詳細: `tests/golden/cases/README.md`） |
| 契約テスト | `tests/contract/` | MCP ツールの名前・引数のスキーマ・注釈 |

### e2e 以外のテストの遮断

`tests/e2e/` 以外のテストは、`tests/isolation.ts` の遮断の下で走ります。次のどれかをしようとすると、`Tests outside e2e must not use the real network, keyring or browser. Patch the dependency.` で失敗します。

- `fetch` と `WebSocket`（127.0.0.1 宛ても含む）
- ほかの PC への接続（`Bun.connect`、`node:net`、`node:http`・`node:https`、Playwright の `request` など）
- キーリング（`Bun.secrets`）の読み書き
- Playwright でのブラウザの起動と接続、Chrome・Edge・Firefox の起動

通信・キーリング・ブラウザを使う処理のテストでは、`tests/helpers/` の偽物（`note_com.ts` の `fakeNoteCom`、`fake_keyring.ts`、`fake_chrome.ts`、`fake_chromium.ts` など）か `spyOn` で置き換えます。セッションファイルについては、`NOTE_MCP_DATA_DIR` を一時フォルダーに向け、`USE_FILE_SESSION` を外して、開発者のセッションファイルを読まないようにしています（例外は出しません）。spy・環境変数・ログは、テストごとに元へ戻します。

次の経路は塞げません。`src/` と、`tests/e2e/` 以外のテストで使っていないことを、`tests/unit/source_structure.test.ts` が検査しています。

- `Bun.fetch` と、`import { fetch } from "bun"`
- `ws` と `undici` のパッケージ
- UDP（`Bun.udpSocket`、`node:dgram`）
- Worker（`new Worker`、`node:worker_threads`、`node:cluster`）
- Bun の S3・Redis・SQL・WebView（`Bun.s3`、`Bun.redis`、`Bun.sql`、`Bun.WebView` など）

新しいテストファイルの先頭には、`import "../isolation.ts";` を書きます（パスは `tests/` の直下までの深さに合わせます）。`tests/e2e/` 以外のテストファイルに漏れがあると、`tests/unit/isolation.test.ts` が失敗します。

テストは**リポジトリの直下で**走らせます。遮断は `bunfig.toml` の `preload` でも読まれますが、Bun がこのファイルを読むのは直下で走らせたときだけです。ほかのフォルダーから走らせると、テストファイルの `import` で読まれた `tests/isolation.ts` が `リポジトリの直下（…）で bun test を走らせてください。ほかの場所では通信が遮断されません` というエラーを出し、テストは 1 件も走りません。

遮断は子プロセスには引き継がれないので、`src/` を子プロセスで動かすテストは、子プロセスの中で `blockExternalAccess`（`tests/helpers/external_access.ts`）を呼びます。

### e2e を走らせる条件

`tests/e2e/` のテストは、環境変数 `NOTE_MCP_RUN_E2E=1` があるときだけ走ります。無いと、`tests/e2e は scripts/run_e2e_dev.sh から走らせてください` で**必ず失敗**します。パスを付けない `bun test` も e2e のファイルを含むため失敗するので、e2e 以外のテストは `bun run test` で走らせます。`NOTE_MCP_RUN_E2E=1` は `scripts/run_e2e_dev.sh` が設定するので、e2e はこのスクリプトから走らせます（[開発用アカウントでの実行](#開発用アカウントでの実行)）。

## テストの実行

```bash
# e2e 以外のすべてのテストを実行
bun run test

# 特定のファイルを実行
bun test tests/unit/toc_markdown.test.ts

# 名前で絞り込む（-t は正規表現。describe の名前も含めて照合する）
bun test tests/unit/urls.test.ts -t "query"
```

## ゴールデンテスト

変換の規則ごとに、入力と記録した出力の組を `tests/golden/cases/` に置いています。変換処理を整理するときは、出力が 1 つも変わらないことをこのテストで確認します。

```bash
bun test tests/golden
# 入力だけを置いた新しいケースの、期待する出力を記録する（記録後に中身を確認する）
bun tests/golden/record.ts markdown_to_html
```

記録した出力には、今の変換の欠陥（内容が欠けるもの）も含まれます。一覧は `tests/golden/cases/README.md` にあります。

## E2Eテスト

E2Eテストは実際の note.com で記事の操作と Markdown の変換を検証します。

### セットアップ

#### 開発用アカウントのセッションの作成

`scripts/run_e2e_dev.sh` は、開発用のデータディレクトリにセッションのファイル（`session.json`）が無いと、テストを始めずに終了コード 2 で止まります。最初のセッションは、開発用の MCP サーバーの `note_login` で作ります。

1. 開発用のデータディレクトリを作る。場所は絶対パスで決める（`NOTE_MCP_DATA_DIR` の `~` は展開されない）。`session.json` は暗号化されない cookie を含むので、リポジトリの外に置き、自分だけが読めるようにする

   ```bash
   mkdir -p -m 700 <開発用のデータディレクトリ>
   ```

   `session.json` は保存時に 600 になるが、すでにあるディレクトリの権限は変わらない。既存のディレクトリを使うなら、`chmod 700` で自分だけが使えるようにする（権限が効くのは POSIX だけ。詳細は[認証](../guide/authentication.md)の「ファイルベースのセッション」）

2. MCP クライアントに、開発用のサーバーを普段のサーバーとは別の名前で登録する（Claude Code なら `.mcp.json`）。登録したら、クライアントを起動し直すか、サーバーに接続し直す

   ```json
   {
     "mcpServers": {
       "note-mcp-dev": {
         "command": "bun",
         "args": ["--no-env-file", "<リポジトリのパス>/src/main.ts"],
         "env": {
           "USE_FILE_SESSION": "1",
           "NOTE_MCP_DATA_DIR": "<開発用のデータディレクトリ>"
         }
       }
     }
   }
   ```

   同じ 2 つの変数を設定した [Investigator モードのサーバー](../api/investigator.md)があれば、それを使ってもかまいません。

3. `note-mcp-dev` の `note_login` を呼び、開いたブラウザで開発用アカウントにログインする（300 秒以内）。**`USE_FILE_SESSION=1` の無い普段のサーバーで呼ぶと、キーリングのセッションが開発用アカウントのもので上書きされる**ので、サーバーの名前を確かめてから呼ぶ
4. `note-mcp-dev` の `note_check_auth` を呼び、`認証済みです。ユーザー名: <開発用アカウントのユーザー名>` が返ることと、データディレクトリに `session.json` ができたことを確かめる
5. e2e を走らせる。最初は、記事を作らずに note.com の記事一覧を読むテスト 2 件で確かめられる

   ```bash
   NOTE_MCP_E2E_DEV_USER=<開発用アカウントのユーザー名> scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t note_list_articles
   ```

**別のアカウントでログインした場合**: `note_login` は、ログインしたアカウントが開発用かを確かめずに保存します。手順 4 のユーザー名が違っていたら、ほかのツールを使わずに `note-mcp-dev` の `note_logout` で `session.json` を削除し、手順 3 からやり直します。

- `note_logout` を挟まずに `note_login` を呼ぶと、note.com が受け付ける限り、別のアカウントの保存済みのセッションがそのまま使われ、ログインのページは開かない。Chrome が無く Playwright の Chromium で開くときだけは、保存済みの cookie がブラウザに入り、別のアカウントのままログイン済みと判定される
- `note_set_username` でユーザー名を合わせない。書き換わるのは保存された名前だけで、cookie は別のアカウントのまま残り、持ち主の確認が通ってしまう
- 削除せずに `scripts/run_e2e_dev.sh` を走らせても、ユーザー名が `NOTE_MCP_E2E_DEV_USER` と違うので終了コード 2 で止まる

**セッションが note.com 側で無効になった場合**も、`note_logout` のあとに手順 3 と 4 を行います。保存するセッションには有効期限が入らないため、e2e は無効になったことを事前に検出できず、note.com へのリクエストが失敗して初めて分かります。`note_check_auth` は note.com に問い合わせるので、走らせる前に確認できます。

#### 自動ログインの認証情報（任意）

上の手順でセッションを作れば、`NOTE_USERNAME` と `NOTE_PASSWORD` は要りません。使うのは `realSession()` の自動ログイン（[セッションの取得](#セッションの取得)）で、`note_login` は読みません。

設定する場合は、**開発用アカウントの認証情報に限ります**。持ち主の確認はログインのあとに行うため、本番アカウントのものを書くと、保存はされなくても、本番アカウントへのログインが実際に行われます。

```bash
# .env（開発用アカウントのものだけを書く）
NOTE_USERNAME=<開発用アカウントのログイン名>
NOTE_PASSWORD=<開発用アカウントのパスワード>
```

> [!IMPORTANT]
> `.env` ファイルは git にコミットしないでください。`.gitignore` で除外されています。

`scripts/run_e2e_dev.sh` は Bun を `--no-env-file` で動かすので、`.env` を読みません。次の dotenvx などで、環境変数として渡します。

#### dotenvxの使用

[dotenvx](https://dotenvx.com/) を使うと、環境変数を暗号化して管理できます。

```bash
# dotenvxのインストール
npm install -g @dotenvx/dotenvx

# .envを暗号化
dotenvx encrypt

# テスト実行時に復号化
NOTE_MCP_E2E_DEV_USER=<開発用アカウントのユーザー名> dotenvx run -- scripts/run_e2e_dev.sh <開発用のデータディレクトリ>
```

### セッションの取得

E2Eテストの `realSession()`（`tests/e2e/helpers/setup.ts`）は、次の優先順位でセッションを取得します。

1. **保存済みセッション**: 有効期限内のセッションがあれば使用
2. **自動ログイン**: 環境変数（`NOTE_USERNAME`, `NOTE_PASSWORD`）が両方あれば自動ログイン
3. **手動ログイン**: どちらかが無ければ手動ログイン待機（300秒タイムアウト）

2 と 3 でログインしたセッションは、持ち主が `NOTE_MCP_E2E_DEV_USER` のアカウントのときだけ保存します。別のアカウントでログインした場合は、保存せずに終了コード 2 で止まり、保存済みのセッションは書き換わりません。

`scripts/run_e2e_dev.sh` から走らせたときは、ふつう 1 で決まり、2 と 3 には進みません。スクリプトはセッションのファイルが無いとテストの前に止まり、保存されたセッションは有効期限を持たず、期限切れと判定されないからです。

持ち主の確認は、次の 3 か所で行います。

| 場所 | 時点 | 違うとき |
|------|------|----------|
| `scripts/run_e2e_dev.sh` | `bun test` の前（保存済みのセッション） | 終了コード 2 |
| `setUpE2e()` の `requireDevUser` | 最初の e2e テストの前（保存済みのセッション） | 終了コード 2 |
| `loginDevSession` | 2 と 3 のログインの後、保存の前 | 保存せずに終了コード 2 |

`NOTE_USERNAME` と `NOTE_PASSWORD` がどのアカウントのものかは、ログインの前には確かめません。

CI では e2e を走らせないので、`NOTE_USERNAME` と `NOTE_PASSWORD` も、セッションも CI に置きません（[CI環境](#ci環境)）。

#### ログインに失敗したときの動作

2 と 3 のログインが失敗すると（自動ログイン中の reCAPTCHA・2FA などの `LoginError`、Playwright のエラー、タイムアウト）、`realSession()` は `DevSessionError` を送出します。`realSession()` を使うテストはどれも失敗し、`scripts/run_e2e_dev.sh` は終了コード 1 で終わります。ログインを試すのは、1 回の実行で 1 回だけです。

```
DevSessionError: 開発用アカウント（<ユーザー名>）のセッションを取れませんでした: RECAPTCHA_DETECTED: reCAPTCHAが検出されました。…
```

この場合は、エラーメッセージの案内どおり、[開発用アカウントのセッションの作成](#開発用アカウントのセッションの作成)の手順でセッションを作り直してください（保存済みのセッションがあれば `note_logout` が先）。セッションのファイルが無いまま `scripts/run_e2e_dev.sh` を走らせ直しても、スクリプトはブラウザを開く前に終了コード 2 で止まります。`loginWithBrowser` を直接呼んでもセッションは保存されません。`LoginError` のエラーコードは[認証ガイド](../guide/authentication.md#loginerror-のエラーコード)にあります。

e2e では skip を使いません。skip は終了コードを 0 のままにするため、全件 skip でも `scripts/run_e2e_dev.sh` が成功で終わり、note.com の変化に気づけなくなるからです。`tests/e2e/` で `test`・`it`・`describe` の `skip`・`skipIf`・`if`・`todo`・`todoIf` を書くと、ast-grep の規則 `rules/no-skip-in-e2e-ts.yml` が `bun run rules` を失敗させます。

### E2Eテストの実行

e2e は `scripts/run_e2e_dev.sh` から走らせます（次の節）。データディレクトリの後ろに書いた引数は、そのまま `bun test` に渡ります。スクリプトは `bun test` に `./tests/e2e` を必ず渡すので、パスを足しても絞り込めません。絞り込みは `-t` で行います。テストの名前にはファイルの名前（`mcp_tools`・`embed_api` など）が入っているので、ファイルの名前でも絞り込めます。以下の例では、`NOTE_MCP_E2E_DEV_USER` を export 済みとします。

```bash
# すべてのE2Eテストを実行
scripts/run_e2e_dev.sh <開発用のデータディレクトリ>

# 特定のファイルのテストを実行
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t markdown_conversion

# 最初の失敗で止める
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> --bail
```

### 開発用アカウントでの実行

e2e は開発用アカウントで、開発者が手動で走らせます。いつ・どのくらいの頻度で走らせるかは、開発者が決めます（変換や API まわりを変えたとき、note.com の変化が疑われるときなど）。本番のセッション（キーリング）は CI にも、自動の実行にも置きません。

`scripts/run_e2e_dev.sh` は、開発用のデータディレクトリにあるファイルのセッションで e2e を走らせます。セッションのユーザーが `NOTE_MCP_E2E_DEV_USER` と違うとき、データディレクトリかユーザー名が指定されていないときは、走らせずに終了コード 2 で止まります。

```bash
NOTE_MCP_E2E_DEV_USER=<開発用アカウントのユーザー名> scripts/run_e2e_dev.sh <開発用のデータディレクトリ>
```

出力は `<データディレクトリ>/e2e-logs/e2e-<日時>.log` にも残ります。終了コードは `bun test` のものです。絞り込みに合う e2e が 1 件も無いときも、終了コード 1 で失敗します。Ctrl-C で止めると、作った下書きを削除してから終了コード 130 で終わります。

スクリプトを通さずに走らせた場合にも、本番のアカウントに届かないよう、次の保護があります。

- `NOTE_MCP_RUN_E2E=1` が無いと、e2e のテストはどれも始まる前に失敗する
- `NOTE_MCP_RUN_E2E=1` を付けて `tests/e2e/` 以外のテストも同じ実行に含めると、そのテストが失敗する。付けた実行では `tests/isolation.ts` の遮断が働かないため
- `setUpE2e()` が、最初のテストの前に `USE_FILE_SESSION=1` と `NOTE_MCP_E2E_DEV_USER` を求め、保存済みのセッションの持ち主を照合する。ブラウザでログインした場合は、ログイン後のセッションも照合する。条件を満たさなければ、終了コード 2 で全体を止める

`setUpE2e()` は、e2e の各テストファイルが先頭で呼びます。例外は、アカウントを使わない `tests/e2e/investigator.test.ts` だけです。新しいファイルで呼び忘れると、`tests/unit/e2e_opt_in.test.ts` が失敗します。

note.com への負担を抑えるため、テストの間は 0.5 秒待ちます。秒数は `NOTE_MCP_E2E_DELAY` で変えられます。

### テスト記事のライフサイクル

E2Eテストは次の流れで記事を扱います。

1. **作成**: タイトルが `[E2E-TEST-{timestamp}] <ラベル>` の下書きを作る。`tests/e2e/helpers/drafts.ts` の `createTestDraft()`・`createUpdatedDraft(body)`・`createWithTool(name, args)` を使う
2. **検証**: ツールが返す文字列、note.com に保存された本文の HTML（`drafts.ts` の `getArticleHtml`）、プレビューの HTML のどれかで確かめる（どれを見るかはテストによって異なる）
3. **削除**: テストが終わると、失敗したときも、次のテストの前に削除する（ベストエフォート）。上の関数で作った下書きは自動で登録される。別の方法で作ったら、`deleteAfterTest(session, key)` で登録する

e2e が作る下書きのタイトルは、すべて `tests/e2e/helpers/titles.ts` の `e2eTitle(label)` で作ります（Markdown ファイルの front matter や H1 に書くタイトルも同じ）。そのため、タイトルが `[E2E-TEST-`（`E2E_TEST_PREFIX`）で始まる下書きが、e2e の作った下書きのすべてです。`tests/e2e/` で `[E2E-TEST` を含む文字列を直接書くと、ast-grep の規則 `rules/no-literal-e2e-title-ts.yml` が `bun run rules` を失敗させます。

### Markdown変換テスト

`tests/e2e/markdown_conversion.test.ts` は、下書きのプレビューで次の要素を検証します。

| 要素 | 入力例 | 検証内容 |
|------|--------|----------|
| 見出しH2 | `## 見出し` | `<h2>`要素として変換される |
| 見出しH3 | `### 見出し` | `<h3>`要素として変換される |
| 打消し線 | `~~text~~` | `<s>`要素として変換される |
| 太字 | `**text**` | `<strong>`要素として変換される |
| コードブロック | ` ```code``` ` | `<pre><code>`要素として変換される |
| 中央配置 | `->text<-` | `text-align: center`スタイルが適用される |
| 右配置 | `->text` | `text-align: right`スタイルが適用される |
| 目次 | `[TOC]` | プレビューの目次に、記事の見出しへのリンクが並ぶ |
| 引用 | `> text` | `<blockquote>`要素として変換される |
| 箇条書き | `- text` | `<ul><li>`要素として変換される |
| 番号付き | `1. text` | `<ol><li>`要素として変換される |
| 区切り線 | `---` | `<hr>`要素として変換される |
| リンク | `[text](URL)` | `<a href="URL">`要素として変換される |

## ネットワークエラー時のリトライ

E2Eテストは外部サービス（note.com）に依存するため、一時的なネットワークエラーで失敗することがあります。`tests/e2e/helpers/retry.ts` の `withRetry` で包むと、一時的なエラーのときだけ、間を空けてやり直します。

### 基本的な使い方

```typescript
import { withRetry } from "./helpers/retry.ts";

// 一時的なエラーなら、最大3回まで試す
const article = await withRetry(() => createDraft(session, input));
```

### オプション

2 つ目の引数で渡します。

| オプション | 型 | デフォルト | 説明 |
|-----------|-----|-----------|------|
| `maxAttempts` | `number` | `3` | 最大試行回数 |
| `backoffSeconds` | `number` | `1` | 2 回目の試行までの待ち時間（秒）。そのあとは 2 倍ずつ延びる |
| `alsoRetry` | `(error: unknown) => boolean` | 何も加えない | 下の表のほかに、やり直すエラーを決める関数 |

既定では、1 回目の失敗のあとに 1 秒、2 回目の失敗のあとに 2 秒待ち、3 回目の失敗でそのエラーを送出します。

### リトライ対象のエラー

| エラー | 説明 |
|------|------|
| `TransportError`（`ReadTimeout`） | HTTP のタイムアウト |
| `TransportError`（`ConnectError`・`ReadError`） | 接続できない、応答の途中で切れた |
| Playwright のエラー（タイムアウト） | ブラウザ操作のタイムアウト |
| `NoteAPIError`（`rate_limited`） | note.com のリクエスト数の制限（HTTP 429） |
| `NoteAPIError`（HTTP 403 で、応答の本文に `Access denied` がある） | 一時的なアクセス拒否 |

### いつ使うべきか

**使うべき場面**：
- API 呼び出し（`createDraft`、`updateArticle` など）
- 画像のアップロード
- プレビューページの取得

**使わなくてよい場面**：
- ローカルファイル操作
- Markdown 変換（純粋な変換処理）

### ログ出力

やり直すと、ログに記録されます。

```
Attempt 1/3 failed: ReadTimeout: The request timed out. Retrying in 1.0s...
Attempt 2/3 failed: ReadTimeout: The request timed out. Retrying in 2.0s...
```

## MCPツールテスト

`tests/e2e/mcp_tools.test.ts` は、MCP ツールを呼び、開発用アカウントの note.com で動かす E2E テストです。どのまとまりがどのツールを呼ぶかは[テストのまとまり](#テストのまとまり)の表にあります。

### 対象外のツール

note-mcp の 18 個の MCP ツールのうち、次のツールは `mcp_tools.test.ts` では呼びません。

| ツール | e2e での扱い |
|---|---|
| `note_insert_attachment` | `tests/e2e/attachments.test.ts` が呼ぶ（[添付テスト](#添付テスト)） |
| `note_create_from_file` | `tests/e2e/create_from_file.test.ts` が呼ぶ（[ファイルベース記事作成テスト](#ファイルベース記事作成テスト)） |
| `note_login` | e2e では呼ばない。ブラウザでのログインが要る |
| `note_get_preview_html` | e2e では呼ばない。中で使う `getPreviewHtml`（`src/api/preview.ts`）は `tests/e2e/markdown_conversion.test.ts` が呼ぶ |
| `note_publish_article` | e2e では呼ばない。呼ぶと記事が公開される |
| `note_delete_all_drafts` | e2e では呼ばない。`confirm=true` で呼ぶと、アカウントのすべての下書きが削除される |

### MCPツールテストの実行

```bash
# すべてのMCPツールテストを実行
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t mcp_tools

# 認証のテストのみ
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t 'mcp_tools: the login'

# 記事の作成・取得・更新・削除のテストのみ
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t 'mcp_tools: the articles'

# 画像操作とプレビューのテストのみ
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t 'mcp_tools: images and the preview'
```

### テストのまとまり

各テストはセッションと下書きを自分で用意するので、実行の順序には依存しません。

| `describe` | 対象のツール |
|---|---|
| `mcp_tools: the login` | `note_check_auth`・`note_set_username`・`note_logout`（`note_login` はブラウザでのログインが要るので含まない） |
| `mcp_tools: the articles` | `note_list_articles`・`note_get_article`・`note_update_article`、作成から削除までを通すテストで `note_create_draft`・`note_delete_draft` |
| `mcp_tools: images and the preview` | `note_upload_eyecatch`・`note_upload_body_image`・`note_insert_body_image`・`note_show_preview` |

画像は `tests/e2e/helpers/images.ts` の `TEST_IMAGE_PATH`（100x100 の PNG）と `EYECATCH_IMAGE_PATH`（1280x670 の PNG）を使います。

### ツールの呼び出し

ツールは `tests/e2e/helpers/tools.ts` の `callTool` で呼びます。サーバーとクライアントをメモリーの中でつなぎ、MCP のクライアントと同じ経路でツールの文字列を受け取ります。

```typescript
const result = await callTool("note_check_auth");
```

ツールが失敗すると、`callTool` は `ToolError` を送出します。失敗を確かめるテストは、`tests/helpers/rejection.ts` の `toolError` で文言を受け取ります（送出しなければテストが失敗します）。

```typescript
const message = await toolError(() => callTool("note_set_username", { username: "invalid@user!name" }));
```

## ファイルベース記事作成テスト

`tests/e2e/create_from_file.test.ts` は、`note_create_from_file` を呼ぶ E2E テストです（13 件）。Markdown ファイルから下書きを作り、ツールが返す文字列を確かめます。目次・数式・画像を含む 4 件は、プレビューページの表示も確かめます。

### ファイルから作るテスト

| テスト | 検証内容 |
|---|---|
| `takes the title from the frontmatter` | YAML フロントマターの `title` をタイトルにして下書きを作る |
| `takes the title from the h1, …` | H1 をタイトルにして下書きを作る。note.com に保存された本文の HTML にタイトルが無く、残りの本文がある |
| `shows the table of contents of [TOC]` | プレビューの目次に見出しが並ぶ |
| `shows formulas in a sentence and …` | プレビューに、文中と独立した行の数式が KaTeX で描かれる |
| `of a file with a local image uploads the image` | ローカル画像 1 枚をアップロードする。プレビューに画像があり、`src` が `assets.st-note.com` を含む |
| `of a file with a local image does not upload the image …` | 同じファイルを `upload_images=false` で。返す文字列に `アップロードした画像` が無い |
| `keeps the link and the caption of an image, …` | リンクとキャプションの付いたローカル画像。保存された HTML が `figure > a > img` の形で、`note_get_article` の Markdown に画像とリンク先が残る |
| `shows a table of contents and an image` | `[TOC]` と画像 1 枚を含むファイルで、目次と画像の両方を確かめる |
| `uploads the eyecatch image of the frontmatter` | フロントマターの `eyecatch` にローカル画像。返す文字列に `アイキャッチ画像: アップロード完了` がある |
| `warns about a local image that does not exist` | 存在しない画像を参照する。下書きは作られ、返す文字列に `画像アップロード失敗: 1件` と、その画像の `ファイルが見つかりません` がある |
| `refuses a file that does not exist` | 存在しないパス。文言が `ファイルが見つかりません: <パス>` と一致する |
| `refuses a file without a title` | フロントマターにも H1 にもタイトルが無いファイル。文言が `ファイル解析エラー: タイトルが見つかりません: <パス>` と一致する |
| `asks for a login without a session` | セッションを消した状態で呼ぶ。文言が `セッションが無効です。note_loginでログインしてください。` と一致する。終わると元のセッションを保存し直す |

### プレビュー検証

`PreviewValidator` で、プレビューページの要素を検証します。

```typescript
import { openPreview } from "./helpers/preview_page.ts";
import { PreviewValidator } from "./helpers/preview_validator.ts";
import { expectValid } from "./helpers/validation.ts";

// ページは、遅くともテストの終わりに閉じる
const { page } = await openPreview(session, articleKey);
const validator = new PreviewValidator(page);

// 目次に並ぶはずの見出しを、記事に出る順に渡す
expectValid(await validator.validateToc(["Section 1", "Section 2", "Section 3"]));

// KaTeX で描かれた数式がある
expectValid(await validator.validateMath());

// この文字列を含む数式がある
expectValid(await validator.validateMath("E = mc"));
```

note.com は数式を KaTeX で描きます。`validateMath` は、`.katex` の要素（無ければ `nwc-formula` の要素）を 5 秒まで待ちます。

画像は `ImageValidator`（`tests/e2e/helpers/images.ts`）で検証します。

```typescript
const images = new ImageValidator(page);

// 1 枚以上ある
expectValid(await images.validateImageExists(1));
```

### ファイルベース記事作成テストの実行

```bash
# すべてのファイルベース記事作成テストを実行
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t create_from_file

# 数式のテストのみ
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t 'create_from_file shows formulas'
```

## 埋め込みテスト

`tests/e2e/embed_api.test.ts` は、埋め込みにする URL や株価記法を本文に入れて `note_create_draft` で下書きを作り、note.com に保存された本文の HTML に埋め込みの `figure` 要素があるかを確かめる E2E テストです（18 件）。プレビューを開くのは、最後の 1 件だけです。

| テスト | 本文に入れるもの | 検証内容 |
|---|---|---|
| `a paragraph becomes an embed`（単独の段落、11 件） | YouTube、twitter.com と x.com の投稿、note.com の記事、noteマネー（日本株・指数・投資信託）、`^5243`、`$GOOG`、`https://www.python.org/`、connpass のイベント | その URL（株価記法は noteマネーの URL）の `figure` が 1 つあり、`embedded-service` がそのサービスのもので、`embedded-content-key` がある。キー取得の失敗が無い |
| `… two URLs` | YouTube と twitter.com の URL を別の段落に | 両方の `figure` がある |
| `… stocks of Japan and the US below headings` | 見出しの下に `^5243` と `$GOOG` | 両方の `figure` がある |
| `… the dedicated services` | CodePen・Docswell・Vimeo・ニコニコ動画・SoundCloud・Spotify・Apple Podcasts・Bluesky の URL を 1 つずつ | 各 URL の `figure` が 1 つずつある |
| `no embed of an URL within a text` | 文中の YouTube の URL | 埋め込みが無く、URL が文字のまま残り、リンクにもならない |
| `no embed of a Markdown link` | `[テキスト](<YouTube の URL>)` | 埋め込みが無く、リンクのテキストが残る |
| `no embed of the notation of a stock in a code block` | コードブロックの中の `^5243` と `$GOOG` | 埋め込みが無く、`^5243`・`$GOOG` が残る |
| `the preview shows an embed` | 単独の段落の YouTube の URL | プレビューに `figure[embedded-service="youtube"]` が現れる（ブラウザを使う） |

[埋め込み機能](../features/embed.md)の対応サービスのうち、GitHub Gist・GitHub Repository・Zenn.dev・Qiita・Google Slides・SpeakerDeck の e2e はありません。

```bash
# すべての埋め込みテストを実行
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t embed_api
```

## 添付テスト

`tests/e2e/attachments.test.ts` は、小さいテキストファイルを `note_insert_attachment` で下書きに添付し、`note_get_article` の Markdown を `note_update_article` で保存し直しても添付の `figure` とそのキーが残ることを確かめる E2E テストです（1 件）。

1 回の実行で、ファイルのアップロードの回数を 1 回分使います。note.com のヘルプによると、無料会員がアップロードできるのは 1 日 10 回までです。e2e をすべて走らせたときも 1 回分使うので、同じ日に何度も走らせるときは、`-t '^(?!attachments )'` で外せます。

```bash
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t note_insert_attachment
```

## 調査機能のテスト

`tests/e2e/investigator.test.ts` は、PC の Chrome で通信の記録・分析・書き出しを通すテストです（10 件）。アカウントも note.com も使いませんが、ブラウザを起動するので `tests/e2e/` にあります。

```bash
scripts/run_e2e_dev.sh <開発用のデータディレクトリ> -t 'a capture with a real Chrome'
```

## E2Eテストのトラブルシューティング

### 認証エラー

`セッションが無効です` で失敗するときは、[開発用アカウントのセッションの作成](#開発用アカウントのセッションの作成)の手順で、`note_logout` のあとに `note_login` でセッションを作り直します。

### テスト記事が残る

タイトルが `[E2E-TEST-` で始まる下書きが残っているときは、note.com のダッシュボードから手で削除します。下書きは自動で削除しますが、プロセスを強制終了したときや、削除のリクエストが失敗したときは残ります。

### プレビュー検証の失敗

```
No element found matching: <h2> containing '見出し'
```

note.com の表示の形が変わった可能性があります。プレビューをブラウザで開いて目で確かめ、セレクタが今の DOM の構造と合っているかを調べます。

## カバレッジ

```bash
bun run test --coverage

# ほかのツールで読む形（coverage/lcov.info）で書き出す
bun run test --coverage --coverage-reporter=lcov
```

## CI環境

GitHub Actions では、main への push と pull request のたびに、Ubuntu と Windows で次を走らせます。

- biome・tsc・ast-grep による静的な検査
- ユニットテスト・統合テスト・契約テスト・ゴールデンテスト

Dependabot の PR は、依存の更新だけで、この検査が成功していれば、`dependabot-auto-merge.yml` が自動で `main` にマージします。

E2Eテストは CI では走りません。開発用アカウントで、開発者が `scripts/run_e2e_dev.sh` から走らせます（[開発用アカウントでの実行](#開発用アカウントでの実行)）。
