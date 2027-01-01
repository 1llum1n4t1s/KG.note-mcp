# アーキテクチャ

note-mcpの内部アーキテクチャと主要コンポーネントについて説明します。

## 全体構造

```
src/
├── main.ts              # 起動（cli.ts を呼び、終了コードで終わる）
├── cli.ts               # 引数、stdio・HTTP の開始、シグナルと終了時の後始末
├── ending_signals.ts    # サーバーを終わらせるシグナル
├── server.ts            # MCP サーバーの組み立てと、終了時に閉じるものの一覧
├── http_server.ts       # HTTP での待ち受け（/mcp）
├── http_guard.ts        # Host と Origin の検査
├── decorators.ts        # セッションの確認と、失敗の ToolError への変換
├── tool_annotations.ts  # MCP のツール注釈
├── errors.ts            # エラーの型とコード
├── http.ts              # HTTP の送受信（sendRequest）
├── logger.ts            # 標準エラー出力へのログ
├── models.ts            # データモデル
├── version.ts           # package.json のバージョン
├── tools/               # MCP ツール
│   ├── tool_server.ts   # ツールの登録と呼び出し、失敗の結果の組み立て
│   ├── running_writes.ts # 実行中の、読み取りだけではないツールの終わりを待つ
│   ├── arguments.ts     # 整数・真偽値などの引数のスキーマ
│   ├── argument_errors.ts # 引数が合わないときの文言
│   ├── account.ts       # ログイン・ログアウト・認証の確認
│   ├── articles.ts      # 記事の作成・取得・更新
│   ├── draft_from_file.ts # Markdown ファイルからの下書きの作成
│   ├── publishing.ts    # 公開
│   ├── listing.ts       # 一覧
│   ├── deletion.ts      # 下書きの削除
│   ├── uploads.ts       # 画像と添付
│   ├── previews.ts      # プレビュー
│   ├── markdown_file.ts # Markdown ファイルの読み取りの失敗を ToolError にする
│   └── failed_embeds.ts # 登録できなかった埋め込みの案内
├── api/                 # note.com API通信（各モジュールの担当は「api/ の構成」）
├── auth/                # 認証・セッション管理
│   ├── session.ts       # セッションマネージャー
│   ├── secret_store.ts  # OS の資格情報ストア（Windows では分けて保存する）
│   ├── file_session.ts  # ファイルベースセッション
│   └── browser.ts       # ブラウザログイン
├── browser/             # ブラウザ操作（ログイン・プレビュー用）
│   ├── chrome.ts        # 手動ログイン用の Chrome（起動・終了）
│   ├── chrome_limits.ts # 手動ログイン用の Chrome の待ち時間
│   ├── devtools.ts      # Chrome の DevTools への接続と終了の判定
│   ├── login_directory.ts # 手動ログイン用の一時フォルダーと、使用中を示すロック
│   ├── config.ts        # headless の設定
│   ├── cookies.ts       # 保存した Cookie を Playwright の形にする
│   ├── manager.ts       # ブラウザライフサイクル管理
│   └── preview.ts       # プレビュー表示
├── utils/               # ユーティリティ
│   ├── cleanup.ts       # 複数のリソースを閉じる（1 つの失敗で残りを開いたままにしない）
│   ├── lock.ts          # プロセスの中の排他（呼んだ順に 1 つずつ）
│   ├── process_lock.ts  # プロセスの間の排他（ファイルの SQLite のロック）
│   ├── wait.ts          # 時間の上限とキャンセルのある待ち
│   ├── markdown_to_html.ts # Markdown→HTML変換
│   ├── markdown_parser.ts # markdown-it の設定と note.com の記法（目次・配置・埋め込みの行・数式など）
│   ├── markdown_standard.ts # markdown-it の標準の規則の取り出し
│   ├── markdown_text.ts # 数式の記法、記号のエスケープ、画像の大きさ
│   ├── cjk_emphasis.ts  # 日本語などの文字の隣の太字・打ち消し線の判定
│   ├── html_to_markdown.ts # HTML→Markdown変換
│   ├── html_figures.ts  # figure（画像・埋め込み・引用・添付）の変換
│   ├── html_lists.ts    # リストの変換
│   ├── html_line_breaks.ts # HTML の改行の扱い
│   ├── html_text_blocks.ts # 段落と見出しの変換
│   ├── html_structure.ts # HTML のブロックの判定
│   ├── html_tags.ts     # タグと属性の読み取り
│   ├── converted_blocks.ts # 変換済みのブロックを置き換える目印
│   ├── inline_html.ts   # 段落などの中の HTML の読み取り
│   ├── inline_markdown.ts # 段落などの中身の Markdown（記号のエスケープ）
│   ├── character_references.ts # 文字参照
│   ├── table_of_contents.ts # 本文に目次の要素があるかの判定
│   ├── file_parser.ts   # Markdownファイル解析（題名・ローカル画像）
│   ├── frontmatter.ts   # フロントマターの解析
│   ├── markdown_file_error.ts # Markdown ファイルのエラーの型
│   ├── files.ts         # ファイルが無いかの判定（アクセスできないファイルは「無い」としない）
│   ├── private_file.ts  # 権限 600 のファイルへの置き換え（セッション・キャプチャ・export の JSON）
│   ├── content_type.ts  # ファイル名からの MIME タイプの判定
│   ├── code_points.ts   # 文字数（コードポイント）の数え方
│   ├── quoted.ts        # エラーが案内するツールの呼び出しに入れる文字列
│   ├── urls.ts          # エラーとログに出す URL からクエリとフラグメントを除く
│   └── whitespace.ts    # 変換で落としてよい空白の定義（半角の空白・タブ・改行だけ）
└── investigator/        # API調査ツール
    ├── main.ts          # CLIエントリーポイント
    ├── cli.ts           # CLIコマンド定義
    ├── mcp_tools.ts     # MCPツール定義
    ├── core.ts          # キャプチャセッション
    ├── recorder.ts      # ブラウザの通信の記録
    ├── devtools_tap.ts  # Playwright が知らせない通信を DevTools から受け取る
    ├── tapped_bodies.ts # Playwright が元のまま渡さない送信本文と応答の本文を、どの要求のものか確かめて渡す
    ├── evidence.ts      # 本文・ヘッダー・メッセージが完全か空かを、証拠から判定する
    ├── capture_file.ts  # キャプチャのファイル（.jsonl）の読み書き
    ├── capture_body.ts  # ヘッダーと本文の記録の形
    ├── capture_error.ts # 利用者が直せる失敗の型
    ├── entry_text.ts    # 記録の表示
    └── filters.ts       # ドメインなどでの絞り込み
```

import に循環はありません。検査は `tests/unit/source_structure.test.ts` にあります。

## コンポーネント詳細

### MCPサーバー

`@modelcontextprotocol/sdk` の `McpServer` を継承した `ToolServer`（`src/tools/tool_server.ts`）にツールを登録します。引数は zod のスキーマで検証し、知らない引数は受け付けません。

```typescript
server.addTextTool(
  "note_get_article",
  {
    description: "記事の内容を取得します。",
    inputSchema: { article_id: z.string().describe("取得する記事のキー（例: n1234567890ab）") },
    annotations: READS,
  },
  requireSession(load, async (session, { article_id }) => {
    // ...
  }),
);
```

ツールの失敗は、文字列で返さずに `src/errors.ts` の `ToolError` を送出します。`ToolServer` は、その文言を変えずに `isError: true` の結果にします。セッションが無いか期限切れのときは `decorators.ts` の `requireSession` が `ToolError` を送出し、`NoteAPIError` は `addTextTool` の中の `handleApiError` が `ToolError` に変換します。一部だけ失敗した結果（登録できなかった埋め込み、アップロードできなかった画像など）は、通常の結果として返します。

stdio では 1 つのサーバーを使い続けます。HTTP ではリクエストごとに `createServer()` でサーバーを作ります。`notifications/cancelled` は別の POST で届くので、`http_server.ts` がプロセスに 1 つの表（セッション ID と要求の ID）で、実行中のサーバーに渡します。ブラウザなど、ツールが開いたものはサーバーではなくプロセスに属します。

### 認証システム

セッション情報は、`Bun.secrets` で OS の資格情報ストアに保存します。サービス名は `note-mcp-bun` です。

```
SessionManager
├── save()             # セッションを保存
├── load()             # セッションを読み込み（無ければ null）
├── clear()            # セッション削除
└── update()           # 保存済みのセッションを読んで書き換える
```

Windows の資格情報マネージャーは 1 件に 2,560 バイトまでしか保存できないため、長いセッションは `secret_store.ts` が分けて保存します。一部が欠けているときは、壊れたセッション（`session_corrupted`）として扱います。分けて保存する Windows では、複数のサーバーの保存と削除が重ならないように、`~/.note-mcp/keyring.lock` を `process_lock.ts` で押さえて 1 つずつ行います。

`USE_FILE_SESSION=1`のときはファイルベースストレージを使用します。開発用アカウントのe2e（`scripts/run_e2e_dev.sh`）とInvestigatorモードが使い、キーリング（本番のセッションがあることがある）を読みません。セッションファイルの保存先は`NOTE_MCP_DATA_DIR`で、未設定か空なら`~/.note-mcp`です（Investigatorモードは空を受け付けません）。

### API通信

`NoteAPIClient`（`src/api/client.ts`）で note.com の API と通信します。画像のアップロード先、プレビューのページ、ログイン中のユーザー情報、Chrome の DevTools には、`src/http.ts` の `sendRequest` を使います。`fetch` を直接呼ぶのは `src/http.ts` だけです。

`sendRequest` は `fetch` の失敗を `TransportError` に変え、送る前の失敗かどうか（`notSent`）を区別します。時間の上限は、応答が止まっている時間で 30 秒です。Bun は送信中の時間も「止まっている」と数えるので、本文が大きいときは、1 Mbit/s で送る時間を足します（50 MiB で約 7 分半。125,000 バイトより小さい本文では足しません）。Bun が時間切れに気付くのは、最大 4 秒遅れます。

送る前の失敗とするのは、送った後には起きないものだけです。接続の拒否、名前解決の失敗、証明書の誤り、プロキシがトンネルを開かなかったとき、URL やヘッダーの誤りが当たります。TLS のほかのエラーとネットワークの到達不能は、送った後にも起きるので、届いたか分からない失敗として扱います。

何かを変えるリクエストが失敗したとき、実行された可能性があるかは `mayHaveTakenEffect`（`src/api/client.ts`）で決めます。送る前の失敗、HTTP 4xx、note.com の理由の文がある応答、`result` が `false` の応答は「実行されていない」、それ以外（通信の失敗、理由のない 5xx、3xx、読めない 2xx）は「分からない」です。下書きの作成と公開だけは、理由の文がある 5xx も「分からない」とします。誤って「実行されていない」と伝えると、下書きが二重にできるか、公開中の記事を未公開と思わせるためです。操作ごとの扱いは `tests/unit/write_outcomes.test.ts` にあります。

#### `api/` の構成

1 つのエンドポイントを呼ぶ箇所は 1 つだけです。note.com 側で URL や応答が変わったとき、直す箇所が 1 か所で済みます。

| モジュール | 担当 | 呼ぶエンドポイント |
|---|---|---|
| `client.ts` | 認証付きの送受信、HTTP エラーの変換 | — |
| `multipart.ts` | ファイルを送る本文の組み立て | — |
| `responses.ts` | 応答のスキーマと検証（下記） | — |
| `note_ids.ts` | 記事キーと数字の ID の判定・変換、記事の取得 | GET `/v3/notes/{key}` |
| `article_lock.ts` | 記事ごとの排他（本文の読み取りから保存まで） | — |
| `articles.ts` | 記事の作成・更新・取得 | POST `/v1/text_notes`、POST `/v1/text_notes/draft_save` |
| `publishing.ts` | 公開（新しい記事は `articles.ts` で下書きを作ってから公開する） | PUT `/v1/text_notes/{id}` |
| `listing.ts` | 記事の一覧 | GET `/v2/note_list/contents` |
| `deletion.ts` | 下書きの削除 | DELETE `/v1/notes/n/{key}` |
| `preview.ts` | プレビュー用のトークンと HTML | POST `/v2/notes/{key}/access_tokens` |
| `images.ts` | 画像のアップロードと本文への挿入 | POST `/v1/image_upload/note_eyecatch`、POST `/v3/images/upload/presigned_post` |
| `local_file.ts` | 送るファイルの読み取り（読めない理由をエラーにする） | — |
| `attachments.ts` | ファイルのアップロードと本文への添付 | POST `/v2/attachments/upload` |
| `embed_urls.ts` | 埋め込みの URL の判定と `<figure>` の生成・検出 | — |
| `embeds.ts` | 埋め込みのキーの取得 | POST `/v1/embed`、GET `/v2/embed_by_external_api` |

`api/` の各モジュールが import する `api/` のモジュールは、次のものだけです。

| モジュール | import する `api/` のモジュール |
|---|---|
| `responses.ts`・`article_lock.ts`・`local_file.ts`・`multipart.ts`・`embed_urls.ts` | なし |
| `client.ts` | `multipart.ts`、`responses.ts` |
| `note_ids.ts`・`listing.ts` | `client.ts`、`responses.ts` |
| `embeds.ts` | `client.ts`、`embed_urls.ts`、`responses.ts` |
| `preview.ts` | `client.ts`、`note_ids.ts`、`responses.ts` |
| `articles.ts` | `article_lock.ts`、`client.ts`、`embed_urls.ts`、`embeds.ts`、`note_ids.ts`、`responses.ts` |
| `publishing.ts` | `article_lock.ts`、`articles.ts`、`client.ts`、`embeds.ts`、`note_ids.ts`、`responses.ts` |
| `images.ts` | `articles.ts`、`client.ts`、`local_file.ts`、`multipart.ts`、`note_ids.ts`、`responses.ts` |
| `attachments.ts` | `articles.ts`、`client.ts`、`local_file.ts`、`responses.ts` |
| `deletion.ts` | `article_lock.ts`、`client.ts`、`listing.ts`、`note_ids.ts`、`responses.ts` |

- `utils/` が import する `api/` のモジュールは `embed_urls.ts` だけです。変換は URL の判定だけを使い、通信はしません
- `api/` では、動的な import（`import()`）を使いません
- 記事キー（例: `n1234567890ab`）と数字の ID の判定は `note_ids.ts` にだけ置きます。GET `/v3/notes/{key}` は記事キーしか受け付けないので、数字の ID を渡すと `invalid_input` になります

この表と 3 つの規則も、`tests/unit/source_structure.test.ts` で検査しています。import を変えるときは、テストと表を一緒に直してください。

次のエンドポイントは、調べたときに使えませんでした。

| エンドポイント | 用途 | 結果 |
|---|---|---|
| GET `/api/v1/stats/pv` | ユーザー情報の取得 | HTTP 400（`filter is missing`、2026-11-30） |
| GET `/api/v2/self` | ユーザー情報の取得 | HTTP 404（2026-11-30） |
| DELETE `/api/v3/notes/{id}` | 記事の削除 | HTTP 404（測定の記録なし） |
| DELETE `/api/v1/text_notes/{id}` | 記事の削除 | HTTP 405（測定の記録なし） |

「測定の記録なし」の 2 件は、2026-01-13 に作った調査メモの記載です。測定の日時と方法は残っていません。

ユーザー情報は、GET `/api/v1/current_user` から取得します。`/api/v2/current_user` も使えますが、メールアドレスも返すので使いません。

#### 応答の検証（契約層）

note.com の応答は、読む前に `api/responses.ts` のスキーマで検証します。note.com 側で応答の形が変わると、どこを直せばよいかが分かるエラーで止まります。

- エンドポイントごとに zod のスキーマがあります（`noteDetailResponse`、`noteListResponse`、`presignedPostResponse` など）。スキーマの項目は、開発用アカウントで記録した応答（`tests/fixtures/note_responses/`）に合わせています
- 必須の項目には既定値を付けません。欠けていれば、`parseResponse` が操作名と項目のパス（例: `data.notes.1.key`）を含む `NoteAPIError` を送出します
- 未知の項目は無視します。note.com が項目を足しても壊れません
- note.com のエラー（`{"error": {"message": ...}}` または `{"error": "..."}`）は、HTTP 200 で返っても、4xx・5xx の本文に入っていても、そのメッセージをエラーに含めます
- `{"data": {"error": "..."}}` のメッセージは、`NoteAPIClient` が受けた 4xx・5xx の本文に入っているときだけエラーに含めます（添付のアップロードの上限で、HTTP 500 と一緒に返りました）。成功の応答では、`data.error` が結果の項目かもしれないので、エラーとして扱いません
- 応答を検証せずに `項目 ?? 既定値` で読む書き方はしません。既定値で読み進めると、note.com の変化に気付けないためです

新しいエンドポイントを使うときは、開発用アカウントで応答を記録して fixture に加え、スキーマとそのテスト（`tests/unit/responses.test.ts`）を先に書きます。

### ブラウザ操作

ブラウザを使う操作は、**ログイン**、**プレビュー表示**、**Investigatorモード**に限定されています。
コンテンツ操作（記事作成・更新・画像挿入等）はすべてAPI経由で行われます。

```
BrowserManager（プロセスに 1 つ）
├── getInstance()      # シングルトンの取得
├── getPage()          # ページ取得（なければブラウザを起動）
├── runLogin()         # ログインが終わるまで、ほかの操作にブラウザを渡さない
├── closeForLogout()   # ログアウトのときに閉じる（開いている途中のプレビューも止める）
└── close()            # ブラウザを閉じる（失敗は例外）
```

プレビューはブラウザとページを使い回します。2 つ目のプレビューは、1 つ目の表示が終わるまで待ちます。

#### 終了時の後始末

サーバーが終わるときは、`server.ts` の `exitCloseSteps()` が返す順に、手動ログイン用の Chrome（一時プロファイルの削除を含む）、プレビューのブラウザ、Investigator のキャプチャを閉じます。Investigator モードでないときも呼びますが、セッションが無ければ何もしません。

`cli.ts` は、クライアントが標準入力を閉じたか、終了のシグナルを受けたときに、次の順に進めます。

1. サーバーを止める。ログインのような長い待ちは、ツールに渡した `signal` で中断する
2. `exitCloseSteps()` の後始末をする
3. 読み取りだけではないツール（`readOnlyHint` が `true` ではないもの）の実行が残っていれば、終わるのを待つ（`tools/running_writes.ts`）。保存を途中で切らないため。30 秒で終わらなければ、ツールの名前と、変更されたか分からないことをログに書いて終わる

終了のシグナルは `ending_signals.ts` が決めます。

- SIGINT と SIGTERM
- SIGHUP。端末を閉じたときに届きます。Windows では、コンソールを閉じたときに Bun が SIGHUP として知らせます。Linux で SIGHUP を無視する設定（`nohup`）で起動したときは、その設定を保って動き続けます。macOS では無視する設定を調べられないため、`nohup` で起動しても SIGHUP で終わります
- Windows の Ctrl-Break（SIGBREAK）

終わり方は、次のとおりです。

- シグナルのときは、後始末の失敗をログに残し、POSIX では同じシグナルを自分に送り直して終わります（終了コードは SIGHUP で 129、SIGINT で 130、SIGTERM で 143）。Windows では同じ番号の終了コード（Ctrl-Break は 149）で終わります
- 最初のシグナルで受け取る処理を外すので、後始末や保存を待っている途中でも、2 回目のシグナルですぐに終わります
- シグナルでないときは、後始末に失敗するか、保存が 30 秒で終わらないと、終了コード 1 で終わります
- Windows でコンソールを閉じたときは、約 5 秒で Windows がサーバーを強制終了します（Windows 11 で計測）。それまでに終わらない後始末と保存は、途中で切れます
- Windows でほかのプロセスに強制終了されたときは、後始末は走りません。手動ログイン用の Chrome は Bun の子プロセスなので一緒に終わり、残った一時フォルダーは次のログインが消します

閉じる処理は `utils/cleanup.ts` の `closeAll` で順に実行します。途中で失敗しても残りを閉じ、最初の失敗を送出し、2 つ目以降はその例外の注記に足します。1 つの手順の上限は 30 秒で、超えた手順は失敗として扱って次へ進みます。入れ子の `closeAll` の手順には、それぞれ 30 秒の上限があります。

ほかの処理が失敗した後の片付けも `closeAll` です。元の例外を渡すと、片付けの失敗は送出せず、元の例外の注記 `<片付けの内容> also failed: <例外の型>: <内容>` とログ（`<片付けの内容> failed`）に残します。呼び出し側は元の例外を送出し直します。同期の片付けが 1 つだけのときは `closeNotingFailure` を使います。

#### 手動ログイン用の Chrome

`browser/chrome.ts` は、PC に入っている Chrome を、一時プロファイルと `--remote-debugging-port=0` を付けた通常のプロセスとして起動します。ポートは Chrome が選び、プロファイル直下の `DevToolsActivePort` に書きます（1 行目がポート、2 行目が `/devtools/browser/<乱数>`）。

- 接続先は覚えておかず、使うたびにこのファイルから読みます。Windows の Chrome は、更新の適用や管理者権限の放棄のために自分を起動し直すことがあり、そのとき新しいポートを書くためです
- 接続できなくなっただけでは「閉じた」とみなさず、新しい接続先を 5 秒待ちます。利用者が閉じたときも、起動し直すときも、プロセスは終了コード 0 で終わり、古い接続先がファイルに残るので、新しい接続先が続くかどうかでしか区別できないためです（新しい接続先は、古いプロセスが終わってから 0.3 秒以内に書かれました。Windows 11 の Chrome 159 で確認、2027-01-01）。起動し直す直前と直後は開いているページがないので、ページがないときも同じだけ待ちます
- ファイルは Chrome が終わっても残ります（Windows 11 の Chrome 159 で確認、2027-01-01）。古い値かどうかは、そのポートの `/json/version` が返す接続先と、乱数まで一致するかで見分けます。一致しない相手には接続しないので、同じポートを使い始めたほかのブラウザは閉じません
- 起動し直した Chrome は `Browser.close` で閉じます。接続の失敗や時間切れだけでは終わったとみなさず、ポートを確かめ直します。起動し直す直前の Chrome は `Browser.close` で閉じても起動し直すので、閉じる時点で開いているページがなかったときは、閉じた後も新しい接続先を待ちます。全体が 9 秒で終わらなければ `TimeoutError` にし、プロファイルを残して次のログインに任せます

一時フォルダーは `login_directory.ts` が扱います。名前は `note-mcp-bun-login-` で始まり、中に `profile`（Chrome のプロファイル）と `owner`（使用中を示すファイル）があります。

- ログインの間、サーバーは `owner` を SQLite の排他ロックで押さえます。ロックはサーバーがどう終わっても OS が外すので、次のログインは、ロックを取れたフォルダーだけを残り物として片付けます。同時に動くほかのサーバーのログインは消しません
- サーバーが強制終了されて残った Chrome も、次のログインが `DevToolsActivePort` から見つけて閉じます。プロファイルを消すときは、このファイルを最後に消します。消せずに残ったとき、その次のログインでも見つけられるようにするためです
- 一時フォルダーにあるリンク（シンボリックリンクと、Windows のジャンクション）はたどりません。`note-mcp-bun-login-*` がリンクなら触らず、その中にあるリンクは、リンクだけを消します。ほかのユーザーのフォルダーにも触りません
- Python 版の note-mcp が残した `note-mcp-login-*` は片付けません。Python 版のサーバーが使っているかどうかを、このロックでは見分けられないためです

### Markdown変換

note.comエディタ（ProseMirror）向けにMarkdownをHTMLに変換します。

```typescript
import { markdownToHtml } from "./src/utils/markdown_to_html.ts";

const html = markdownToHtml("# タイトル\n本文");
```

逆の変換は `src/utils/html_to_markdown.ts` の `htmlToMarkdown` です。どちらの規則も `tests/golden/` で固定しています（[ゴールデンテスト](testing.md#ゴールデンテスト)）。

#### 目次（TOC）機能

`[TOC]`記法はnote.comのネイティブ目次機能に変換されます。

```
Markdown入力: [TOC]
    ↓
HTML変換: <table-of-contents> 要素
    ↓
API経由で記事に保存・公開（index: true）
```

note.comは、保存と公開のリクエストの `index` が `true` のときだけ目次を表示します。`index` の値は、送る本文に `<table-of-contents>` 要素があるかで決めます。判定は `utils/table_of_contents.ts` の `hasTableOfContents` にあり、保存（`api/articles.ts`）と公開（`api/publishing.ts`）の両方が使います。

詳しくは[目次機能](../features/toc.md)を参照してください。

#### 埋め込み（Embed）機能

URLだけの行は、API経由でnote.comの埋め込みになります。サービスは `api/embed_urls.ts` の `getEmbedService` がURLから決め、専用のサービスに該当しないURLは `external-article`（記事カード）にします。

```
Markdown入力: https://www.youtube.com/watch?v=NMHcEDcympM
    ↓
URL検出: サービスを判定
    ↓
HTML変換: 仮のキーを持つfigure要素を生成
    ↓
キーの取得: note.comにURLを登録し、仮のキーを置き換え（api/embeds.ts）
    ↓
API経由で記事に保存
```

詳しくは[埋め込み機能](../features/embed.md)を参照してください。

#### リンク（Link）機能

Markdown記法 `[text](url)` はAPI経由でHTMLリンクに変換されます。

```
Markdown入力: [テキスト](https://www.python.org/)
    ↓
HTML変換: <a href="https://www.python.org/">テキスト</a>
    ↓
API経由で記事に保存
```

### Investigatorモード

`INVESTIGATOR_MODE=1`で有効になるAPI調査機能です。Playwright で開いたブラウザの通信を、プロキシを使わずに記録します。

```
CaptureSessionManager      # キャプチャのセッションを 1 つだけ持つ
├── getOrCreate()          # キャプチャ開始（同じ domain で動いていれば、そのセッションを返す）
├── getActiveSession()     # 今のセッション（無ければ null）
├── getStatus()            # セッションの状態
└── close()                # キャプチャ停止

CaptureSession             # ブラウザと記録
├── navigate() など        # ブラウザの操作
├── getTraffic()           # トラフィック取得
├── analyzeTraffic()       # パターン分析
└── exportTraffic()        # JSON への書き出し
```

- `TrafficRecorder`（`recorder.ts`）が、ブラウザの通信を 1 件ずつ、終わった時点で `.jsonl` のファイルに書きます。Playwright が知らせない CORS のプリフライトと、ファイルを含む本文は、`DevToolsTap` が DevTools から受け取ります
- 止めるときは、進行中の通信を最大 3 秒待ってから、分かっている範囲を書いて閉じます。閉じる順は、記録、ブラウザ、ファイルです
- 書き込みに失敗すると記録はそこで止まり、以降のツールの呼び出しと停止がその理由をエラーで返します

ファイルの形式と、記録できないものは[Investigatorツールリファレンス](../api/investigator.md)にあります。

## データフロー

### 記事作成フロー

```
ユーザー入力 (Markdown)
    ↓
markdownToHtml() で変換
    ↓
note.com API
    ↓
note.com サーバー
```

### 認証フロー

```
note_login の呼び出し
    ↓
保存済みのセッションが有効ならそれを使い、無効ならChromeを一時プロファイルで起動（browser/chrome.ts。Chromeがなければ Chromium）
    ↓
ユーザーが手動ログイン
    ↓
認証Cookie取得
    ↓
GET /api/v1/current_user でユーザーの ID と urlname を取得
    ↓
OS の資格情報ストアに保存
```

## 依存関係

| パッケージ | 用途 |
|-----------|------|
| @modelcontextprotocol/sdk | MCPプロトコル実装 |
| zod | 引数・応答・設定の検証 |
| playwright-core | ブラウザ操作と通信の記録 |
| markdown-it | Markdown解析 |
| entities | HTML の文字参照の変換 |
| yaml | フロントマターの解析 |

HTTP（`fetch`）、資格情報ストア（`Bun.secrets`）、SQLite（`bun:sqlite`）、テスト（`bun:test`）は Bun の標準機能を使います。開発用の依存は、TypeScript、Biome、ast-grep と型定義だけです。

## 設計方針

### シンプルさ優先

- 最小限の抽象化
- 必要な機能のみ実装
- 明確なエラーメッセージ

### 再利用性

- BrowserManagerのシングルトンパターン
- 共通のMarkdown変換ユーティリティ
- 統一されたセッション管理

### テスタビリティ

- 非同期処理はasync/awaitで統一
- 依存性注入パターンの活用
- モック可能なインターフェース
