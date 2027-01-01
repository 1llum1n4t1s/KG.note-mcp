# Investigatorツールリファレンス

note-mcpのInvestigatorモードが提供する13のMCPツールのリファレンスです。

## 概要

InvestigatorツールはAIエージェントによるnote.com APIの調査を支援します。Playwrightで開いたブラウザのHTTPトラフィックを記録し、分析します。

### 必要な環境

Investigator は、このリポジトリを clone した環境から使う機能です。プロキシや証明書は要りません。

```bash
bun install
bun x playwright-core install chromium
```

### 有効化

Investigatorモードを有効にするには、環境変数を設定します：

```bash
export INVESTIGATOR_MODE=1
export APP_DATA_DIR=/path/to/captures  # キャプチャの保存先（必須）
export USE_FILE_SESSION=1              # セッションをファイルから読む（必須）
export NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>  # セッションのファイルの置き場所（必須）
```

`INVESTIGATOR_MODE=1` の代わりに `bun --no-env-file src/main.ts --investigator` で起動しても、同じく investigator モードになります。

`APP_DATA_DIR` はキャプチャのファイル（`capture_<UNIX 時刻>.jsonl`）を保存するディレクトリです。無ければ `investigator_start_capture` が作ります。未設定または空のときは、キャプチャを開始せずにエラーを返します。

### 手元で動かす

investigator はキーリングのセッションを読みません。手元のキーリングには本番のアカウントのセッションがあることがあり、それを読むと本番のアカウントでログインした状態でキャプチャが始まるためです。`USE_FILE_SESSION=1` と、空でない `NOTE_MCP_DATA_DIR` で、開発用アカウントのセッションのファイル（`<NOTE_MCP_DATA_DIR>/session.json`）を指してください。e2e と同じ開発用のデータディレクトリ（[開発用アカウントでの実行](../development/testing.md)）を使えます。

```bash
INVESTIGATOR_MODE=1 \
USE_FILE_SESSION=1 \
NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ> \
APP_DATA_DIR=<キャプチャの保存先> \
bun --no-env-file src/main.ts
```

- `USE_FILE_SESSION=1` と空でない `NOTE_MCP_DATA_DIR` がそろっていなければ、investigator モードの MCP サーバー（`--investigator` または `INVESTIGATOR_MODE=1`）は起動しません。エラーのメッセージに、足りない変数と設定の例が入ります。こうしておくと、`note_login` を含む `note_*` のツールも、ファイルのセッションだけを読み書きします
- `NOTE_MCP_DATA_DIR` のディレクトリやセッションのファイルがあるかは確認しません。セッションが見つからなければ、ログインしていない状態でキャプチャが始まります

`--http` を付けて起動するときの待ち受けるアドレスと注意は、[HTTPで起動する](../guide/http.md)を参照してください。

CLI の `capture`（`bun --no-env-file src/investigator/main.ts capture`）も、`--no-session` を付けない限り同じ 2 つの変数を求めます。足りなければ、ブラウザを起動せずに `❌ Error: ...` を出して終了コード 1 で終わります。

### Chromium のサンドボックス

キャプチャのブラウザは、Chromium のサンドボックスを有効にして起動します。任意の URL を開けるので、悪意のあるページから手元の PC を守るためです。WSL2 などでサンドボックスが使えず、ブラウザが起動しないときだけ、次の環境変数で無効にしてください。`1` 以外の値では無効になりません。MCP サーバーと CLI の `capture` の両方に効きます。

```bash
export NOTE_MCP_INVESTIGATOR_NO_SANDBOX=1
```

### ツール注釈

各ツールは、MCP のツール注釈で働きの種類を示します。種類の意味は [MCPツールリファレンス](reference.md)の先頭の表と同じです。

| 種類 | 注釈 | ツール |
|------|------|--------|
| 手元だけの読み取り | `readOnlyHint: true`、`openWorldHint: false` | `investigator_get_status`、`investigator_get_traffic`、`investigator_analyze` |
| ページの読み取り | `readOnlyHint: true` | `investigator_screenshot`、`investigator_get_page_content` |
| 開始だけ | `destructiveHint: false`、`idempotentHint: true` | `investigator_start_capture` |
| ページの操作 | `destructiveHint: true`、`idempotentHint: false` | `investigator_navigate`、`investigator_click`、`investigator_type`、`investigator_press_key`、`investigator_type_keys` |
| 手元の停止と上書き | `destructiveHint: true`、`idempotentHint: true`、`openWorldHint: false` | `investigator_stop_capture`、`investigator_export` |

ページの操作は、クリックやキーの入力で note.com の記事を保存・公開・削除することがあるので、`destructiveHint` が `true` です。

### 用途

- 未ドキュメントのAPIエンドポイント調査
- リクエスト/レスポンスパターンの分析
- 新機能実装前のAPI動作確認

---

## セッション管理ツール

### investigator_start_capture

キャプチャセッションを開始します。

```
note.comドメインのトラフィックキャプチャを開始してください
```

**パラメータ**

| 名前 | 型 | 必須 | デフォルト | 説明 |
|------|-----|------|------------|------|
| `domain` | string | はい | - | キャプチャ対象ドメイン（例: note.com）。note.com の API は `https://note.com/api/…` なので、`api.note.com` では記録されない |

**動作**

1. 記録先のファイルを作る
2. Playwright のブラウザを起動し、通信の記録を始める
3. `note_login` で保存したセッションがあれば、その Cookie をブラウザに設定（保存済みのセッションが無い・期限切れのときは、ログインしていない状態で開始）

記録するのは、ホスト名に `domain` の文字列がそのまま含まれる通信だけです。大文字・小文字は区別せず、`.` などの記号は正規表現の記号ではなくその文字として扱います（`note.com` なら `api.note.com` にも一致し、`notexcom` には一致しません）。

キャプチャは `$APP_DATA_DIR/capture_<UNIX 時刻>.jsonl` に保存されます（[記録ファイル](#記録ファイル)）。このファイルには秘密が入ります。ログイン中の cookie、`Authorization` ヘッダー、フォームで送ったパスワードを含む送信本文が、伏せずにそのまま残ります。人に渡したり、issue に貼ったりしないでください。ファイルの権限は umask にかかわらず 600（自分だけが読み書きできる）です。CLI の `capture` の `--output` も同じです。

- 同じ名前のファイルがあれば、新しいファイルに置き換えます。シンボリックリンクなら、リンクが通常のファイルに置き換わり、リンク先は変わりません。ブラウザの起動に失敗しても、前の内容は戻りません
- ファイルを作れなければ、ブラウザを起動せずに `Could not create the capture file <ファイル>: <理由>` のエラーを返します。このときは前のファイルが残ります
- `APP_DATA_DIR` のディレクトリと、以前に保存したキャプチャのファイルの権限は変えません。以前のファイルは `chmod 600` で狭めてください
- 600 の権限が効くのは POSIX（Linux、macOS）だけです

**戻り値**

```
Capture session started for domain: note.com
```

`APP_DATA_DIR` が未設定または空のときは、ブラウザを起動せずに次のエラーを返します。

```
Error: Failed to start capture session: APP_DATA_DIR が設定されていません。キャプチャの保存先のディレクトリを APP_DATA_DIR で指定してください
```

`USE_FILE_SESSION=1` と空でない `NOTE_MCP_DATA_DIR` がそろっていないときも、ブラウザを起動せずにエラーを返します（[手元で動かす](#手元で動かす)。通常は MCP サーバーの起動の時点で止まります）。

```
Error: Failed to start capture session: investigator はキーリングのセッションを読みません（本番のアカウントのセッションとの取り違えを防ぐため）。ファイルのセッションの置き場所を指定してください。未設定: USE_FILE_SESSION。例: USE_FILE_SESSION=1 NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>
```

ブラウザの起動や、保存済みのセッションの復元が途中で失敗したときは、それまでに起動したブラウザを終了してからエラーを返します。復元の失敗には、セッションのファイルを読めない、保存済みのセッションが壊れている、ブラウザに Cookie を設定できない、があります。失敗したセッションは残らないので、次の `investigator_start_capture` で新しく開始できます。起動中に呼び出しが取り消されたときも、ブラウザを閉じてから取り消しを伝えます。保存済みのセッションが壊れているときは、`note_logout` で削除してから `note_login` でログインし直してください（`note_login` だけでは同じエラーで止まります）。

既にキャプチャのセッションがあるときは、次のようになります。

- 同じ `domain` で動いていれば、そのセッションをそのまま使い、上と同じ文言を返します
- `domain` が違えば、セッションを変えずにエラーを返します
- 記録が途中で止まっている、ブラウザが閉じている、ツールが操作するタブ（最初のタブ）が閉じている、そのタブがクラッシュした（`The browser tab the tools act on has crashed`）、のどれかなら、その理由をエラーで返します

```
Error: Failed to start capture session: A capture session is already running for domain: note.com. Call investigator_stop_capture before starting another one.
Error: Failed to start capture session: The existing capture session is not running: The browser is closed. Call investigator_stop_capture, then start again.
```

どちらのエラーでも、`investigator_stop_capture` で止めてから開始し直してください。

---

### investigator_stop_capture

キャプチャセッションを停止します。

```
キャプチャセッションを停止してください
```

**パラメータ**

なし

**動作**

1. 進行中の通信と、そのリダイレクト先が終わるのを最大 3 秒待つ。それでも終わらない通信（ストリーミングなど）は、分かっている分と、残りを記録できなかったことを書く。ページが応答しないときは、さらに最大 4 秒かかる
2. ブラウザを閉じる
3. 記録ファイルを閉じ、セッションを終了

記録はキャプチャ中に `$APP_DATA_DIR/capture_<UNIX 時刻>.jsonl` へ書き込んでおり、停止後もこのファイルは残ります。停止するとセッションが無くなるので、`investigator_get_traffic`・`investigator_analyze`・`investigator_export` などは `Error: No active capture session. Start one first.` を返します。トラフィックの取得や書き出しは停止する前に行ってください。停止した後のファイルは、CLI の `analyze`・`export` で読めます。

**戻り値**

```
Capture session stopped
```

記録が途中で止まっていたときと、最後の通信を書き込めなかったときは、終了させたうえで次のエラーを返します。

```
Error: Capture session stopped. The recording stopped during the capture: <理由> (traffic after that is not recorded; <ファイル> holds the traffic before it)
```

ブラウザの終了などに失敗したときも、ツールのエラーになります。どれかに失敗しても残りは終了させ、最初の失敗を返します（2 つ目以降の失敗はログに残します）。このときもセッションは終了したものとして扱うので、次の `investigator_start_capture` で新しく開始できます。

**MCP サーバーの停止時**

キャプチャ中に MCP サーバーが止まると（クライアントが stdio を閉じたとき、HTTP サーバーの停止、SIGTERM、Ctrl-C（SIGINT）、端末を閉じたとき（SIGHUP）、Windows の Ctrl-Break）、`investigator_stop_capture` と同じように記録を書き終えてブラウザを閉じます。強制終了（SIGKILL）のときは閉じませんが、終わった通信はその時点までファイルに残ります。

---

### investigator_get_status

現在のキャプチャセッション状態を取得します。

```
キャプチャセッションの状態を確認してください
```

**パラメータ**

なし

**戻り値**

```json
{
  "active": true,
  "domain": "note.com",
  "output_file": "/path/to/captures/capture_1796215476.jsonl",
  "recording": true
}
```

`output_file` はキャプチャのファイル、`recording` は通信を記録しているか（ブラウザが動いていて、ファイルに書けているか）です。`active` はセッションがあるかを表し、ブラウザや記録が終わっていても、`investigator_stop_capture` で止めるまでは `true` です。セッションが無いときは `{"active": false}` の形だけを返します。

---

## ブラウザ操作ツール

### investigator_navigate

指定URLに移動します。

```
https://note.com に移動してください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `url` | string | はい | 移動先URL |

**動作**

ブラウザを指定URLに移動させます。トラフィックは自動的にキャプチャされます。

**戻り値**

```
Navigated to https://note.com, title: note｜つくる、つながる、とどける。
```

---

### investigator_click

セレクタで指定した要素をクリックします。

```
button.login-btn をクリックしてください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `selector` | string | はい | CSSセレクタ |

**動作**

CSSセレクタを使用してページ上の要素を特定し、クリックします。クリックにより発生するHTTPリクエストはキャプチャされます。

**戻り値**

```
Clicked button.login-btn
```

---

### investigator_type

指定要素にテキストを入力します。

```
input[name="email"] に test@example.com を入力してください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `selector` | string | はい | CSSセレクタ |
| `text` | string | はい | 入力テキスト |

**動作**

Playwright の `fill` で、入力欄にテキスト全体を一度に入力します。タイトルの `textarea` などに使えます。キーごとの入力が要る要素（本文の `div.ProseMirror` など）には `investigator_type_keys` を使います。`fill` が ProseMirror のエディタに効くかは未確認です。

**戻り値**

```
Typed text into input[name="email"]
```

---

### investigator_press_key

今フォーカスがある要素でキーを押します。

```
Shift+Enter を押してください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `key` | string | はい | キー。Playwright の `keyboard.press` の書き方（例: `Enter`、`Shift+Enter`、`Backspace`） |

**動作**

Playwright の `page.keyboard.press(key)` でキーを押します。押す先は今フォーカスがある要素なので、先に `investigator_click` で要素を選びます。押したことで発生する HTTP リクエストはキャプチャされます。Playwright が知らないキーを渡すと、Playwright のエラーがそのままツールのエラーになります（`... Unknown key: "..."`）。

**戻り値**

```
Pressed Shift+Enter
```

---

### investigator_type_keys

今フォーカスがある要素へ、テキストをキーで 1 文字ずつ入力します。

```
本文に「テスト記事」と打ち込んでください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `text` | string | はい | 入力テキスト |

**動作**

Playwright の `page.keyboard.type(text)` で、1 文字ずつキーの入力として送ります。ProseMirror のエディタ（note.com の本文の `div.ProseMirror`）のように、キーごとの入力が要る要素に使います。先に `investigator_click` で要素にフォーカスを移します。改行は `investigator_press_key` で `Enter` や `Shift+Enter` を押し分けます。

**戻り値**

戻り値の数は `text` の文字数（Unicode のコードポイントの数）です。

```
Typed 5 character(s) key by key
```

---

### investigator_screenshot

現在のページのスクリーンショットを取得します。

```
現在のページのスクリーンショットを取得してください
```

**パラメータ**

なし

**戻り値**

PNG の画像 1 つを、MCP の画像（`ImageContent`、MIME タイプは `image/png`）で返します。撮るのは表示中の範囲だけで、スクロールしないと見えない部分は含みません。

---

### investigator_get_page_content

現在のページのHTMLを取得します。

```
現在のページのHTMLを取得してください
```

**パラメータ**

なし

**戻り値**

ページの完全なHTMLソースを返します。

---

## トラフィック分析ツール

### investigator_get_traffic

キャプチャしたトラフィック一覧を取得します。

```
キャプチャしたトラフィックを表示してください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `pattern` | string | いいえ | URLパターンでフィルタ（正規表現） |

**戻り値**

サーバーに送ったリクエストとその応答を 1 件として、終わった順に `method`・`url`・`status`（応答のステータスコード）を返します。応答が無く失敗したリクエストの `status` は 0 です。応答が始まってから失敗したリクエストも 1 件で、`status` は応答のステータスコードです。

```json
[
  {
    "method": "GET",
    "url": "https://note.com/api/v3/notes/n7379c02632c9",
    "status": 200
  },
  {
    "method": "POST",
    "url": "https://note.com/api/v1/text_notes",
    "status": 201
  },
  {
    "method": "GET",
    "url": "https://note.com/api/v3/notes/n7379c02632c9",
    "status": 200
  }
]
```

`url` は切り詰めずに全体を返し、`pattern` は URL 全体から探します（JavaScript の正規表現。大文字・小文字を区別します）。対象のメソッドは GET・POST・PUT・DELETE・PATCH で、WebSocket は接続につき 1 件です（`GET` と `wss://` の URL、`status` は 101）。まだ終わっていないリクエストと、ブラウザのキャッシュや Service Worker が答えてサーバーに送らなかったリクエストは含みません。出どころが分からないもの（キャッシュが答えたリダイレクトや、PDF の表示用ページの分の 2 件目など、`served_from` の無い記録）は含みます。除いたものも、CLI の `analyze`・`export` では見られます。

キャプチャの途中でも呼べます。終わったリクエストの記録を書き終えてから返します。

キャプチャしたトラフィックが無いときは `[]` を返します。次のどれかのときは、空のリストや途中までの一覧ではなく `Error: <内容>` を返します。

- ディスクに空きが無いなどで、記録が途中で止まった（`Error: The recording stopped during the capture: <理由> ...`）。それまでの通信は、エラーに書かれたファイルに残っています。CLI の `analyze` と `export` で読めます
- キャプチャのファイルが無い（`Error: Capture file not found: <ファイル>`）
- ファイルを開けない、または壊れている（`Error: Failed reading <ファイル>: <エラーの種類>: <理由>`）
- 最後の行が途中で切れている（`Error: The last line of <ファイル> is cut: ...`）。読めた件数も伝えます

`investigator_analyze`・`investigator_export` も同じエラーを返します。

---

### investigator_analyze

特定パターンのトラフィックを詳細分析します。

```
/v3/notes パターンのトラフィックを分析してください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `pattern` | string | はい | URLパターン（正規表現） |
| `method` | string | いいえ | HTTPメソッドでフィルタ |

**戻り値**

パターンに一致したリクエストの数と、URL ごとの件数（多い順）を返します。`method` を指定すると `Method filter` の行が加わり、そのメソッドのリクエストだけを数えます。

```
Traffic Analysis for pattern: /api/
  Total requests: 3

Requests by URL:
  [2x] https://note.com/api/v3/notes/n7379c02632c9
  [1x] https://note.com/api/v1/text_notes
```

一致するリクエストが無いときは `No traffic matching pattern: <パターン>` を返します。

---

### investigator_export

キャプチャデータをJSONファイルにエクスポートします。

```
トラフィックを /tmp/capture.json にエクスポートしてください
```

**パラメータ**

| 名前 | 型 | 必須 | 説明 |
|------|-----|------|------|
| `output_path` | string | はい | 出力ファイルパス |

**戻り値**

```
Exported 42 requests to /tmp/capture.json
```

書き出すのは `investigator_get_traffic` と同じ `method`・`url`・`status` です。出力先のディレクトリが無ければ作ります。URL にトークンが入ることがあるので、ファイルは umask にかかわらず 600 で保存します。同じディレクトリの一時ファイルに書いてから置き換えるので、シンボリックリンクは通常のファイルに置き換わり、`/dev/stdout` は指定できません。ヘッダーと本文も書き出すには、CLI の `export` を使います。

リポジトリの中に書き出すときは、git の対象外になる `traffic.json` か `<名前>.traffic.json` の名前にしてください。

---

## 記録ファイル

記録ファイルは、1 行に 1 件の JSON（JSON Lines、UTF-8）です。先頭の行は形式の版です。通信が終わるたびに 1 行を書き足すので、途中で落ちても、それまでに終わった通信は残ります。

```json
{"format":"note-mcp-capture","version":1}
{"id":1,"kind":"http","started_at":"2026-12-31T00:00:00.000Z","finished_at":"2026-12-31T00:00:00.120Z","request":{"method":"GET","url":"https://note.com/api/v3/notes/n7379c02632c9","headers":[["Host","note.com"]],"body":"","body_encoding":"text"},"served_from":"network","response":{"status_code":200,"reason":"OK","headers":[["Content-Type","application/json"]],"body":"{}","body_encoding":"text"}}
```

| 項目 | 内容 |
|------|------|
| `id` | リクエストが始まった順の番号。行は終わった順なので、番号の順とは限らない |
| `kind` | `http` か `websocket` |
| `started_at`、`finished_at` | 始まった時刻と終わった時刻（UTC）。停止した時点で終わっていなければ、`finished_at` は無い |
| `redirected_from` | リダイレクトで生じたリクエストなら、元のリクエストの `id` と `url` |
| `served_from` | 応答の出どころ。`network`（サーバー）、`cache`（ブラウザのキャッシュ）、`service_worker`。分からなければ無い |
| `request`、`response` | メソッド・URL・ステータスコード・ヘッダー・本文。応答が無ければ `response` は無い |
| `failure` | 失敗の理由（`net::ERR_...` など）。応答が始まってから失敗したときは `response` もある |
| `messages` | WebSocket のメッセージ（`from_client`、時刻、本文） |
| `body_missing`、`headers_missing`、`messages_missing` | 本文・ヘッダー・メッセージが全部そろっていると確かめられなかった理由。確かめられたときは無い |

- `headers` は `[名前, 値]` の配列で、同じ名前のヘッダーも 1 つずつ入ります
- `body_encoding` が `text` なら `body` は文字列、`base64` なら文字列として読めなかった本文（画像など）のバイト列です。どちらも gzip などを展開した後の内容です
- 本文・ヘッダー・メッセージは、全部そろっていると確かめられたときだけ、理由の項目なしで記録します。取れなかった本文は、空にせず `body` と `body_encoding` を `null` にして、`body_missing` に理由を書きます。一部だけ取れたときと、全部かどうか分からないときは、取れた分と理由の両方が入ります

### 全部そろっていると判断する条件

| 対象 | 空と記録する条件 | 全部と記録する条件 | それ以外 |
|------|------------------|--------------------|----------|
| 送信本文 | メソッドが GET か HEAD。または、実際に送ったヘッダーの `Content-Length` が 0 か、HTTP/1.1 で `Content-Length` も `Transfer-Encoding` も無い | 文字だけの本文。または、取れた長さが `Content-Length` と同じ | 取れた分か `null` と、`body_missing` |
| 応答の本文 | HEAD への応答、ステータスコードが 204 か 304、`Content-Length` が 0 | 失敗せずに終わり、取れた長さが `Content-Length` と同じ。圧縮されているか長さが無いときは、Chrome が終わりを確かめる形（`Content-Length` のある圧縮、`chunked`、HTTP/2、HTTP/3）で届いた。画面として開いた応答は、さらに、Chrome が自分の表示用のページに置き換えていないと分かる | 取れた分か `null` と、`body_missing` |
| リクエストのヘッダー | - | `Host` か `:authority` がある（Chrome が送るときに付ける） | 送る前に分かっていた分と、`headers_missing` |
| 応答のヘッダー | - | サーバーがこのリクエストに答え、Chrome がそのヘッダーを知らせた | ページに渡った分と、`headers_missing`（`Set-Cookie` などが抜ける） |
| WebSocket のヘッダーと応答 | - | 同じ URL の接続が記録の全体で 1 本だけで、Chrome がその接続のリクエストのヘッダーを知らせた | ヘッダーは空で `headers_missing`。`response` は無い |
| WebSocket のメッセージ | - | 接続を確かめられ、Playwright と Chrome が知らせた数が同じで、`Blob` かもしれない送信が無い | 取れたメッセージと、`messages_missing` |

ファイルや `Blob` を含む送信本文は、どのリクエストのものかを Chrome の情報（応答までの各時刻か、フォームの境界の文字列）で確かめられたときだけ記録します。同じ URL に並行して送っても、別のリクエストの本文は入りません。

画像・スクリプト・スタイルシート・フォントなどの応答の本文も、`Content-Length` があれば、応答までの各時刻で確かめられたときだけ記録します。記録のために同じ URL をもう一度取ることはありません。

普通の操作でも、次のものには理由が付きます。

- HTTP/2 で本文を付けずに送った DELETE と PATCH の送信本文（`Chrome does not tell whether a body was sent`）。Chrome は、本文が無いことと、ストリームで送ったことを区別して知らせません
- キャッシュか Service Worker が答えたリクエストのヘッダー
- キャッシュが答えた画像・スクリプト・スタイルシートなどの本文（`Content-Length` があるもの）。サーバーが答えたときのリクエストも記録していれば、本文はそちらに入ります
- サーバーが 304 で答え、キャッシュの内容がページに渡った応答のヘッダー。キャッシュのヘッダーと 304 のヘッダーの両方を記録します

最後の行が途中で切れているとき（書いている途中で落ちたとき）、CLI の `analyze`・`export` は読めた分を出し、切れていることを stderr に表示して、終了コード 1 で終わります。

Python 版の note-mcp が書いた `.flow` ファイルは読めません。

### 記録されないものと、違って見えるもの

Chrome 159 と Playwright 1.66 で確かめた内容です（「未確認」と書いたものを除く）。

| 通信 | 記録 |
|------|------|
| Service Worker が送った通信と、Service Worker が答えた通信 | 記録される。Service Worker が送った通信は本文を取れないことがある（`body_missing`）。Service Worker が答えた本文は、`Content-Length` と同じ長さのときを除き、全部かどうか分からない |
| Worker の通信、別のタブ、iframe | 記録される。Worker のスクリプト、別のサイトの iframe が読み込んだ画像・スクリプトなどと、開いた直後の新しいタブが読み込んだ画像・スクリプトなどは、`Content-Length` があると本文を取れない（`body_missing`） |
| キャッシュが答えた通信 | 記録され、`served_from` が `cache` になる。キャッシュが答えたリダイレクトは、出どころを確かめられないので `served_from` が無い |
| 先読み（`<link rel="prefetch">`、speculation rules） | 記録される。本文は、`Content-Length` があると取れない（`body_missing`）。speculation rules で先読みした画面を開いたときも、その HTML は取れない。中身が要るときは、URL を直接開く |
| 画面や iframe で開いた PDF | `Content-Type` が無く中身が PDF のものも含め、本文は取れない（`body_missing`）。Chrome は、PDF の代わりに表示用のページを渡す。この表示用のページの分として、同じ URL で `served_from` の無い記録がもう 1 件増えることがある。fetch で読んだ PDF は記録される |
| ファイルとして保存される応答（`Content-Disposition: attachment`、ZIP、CSV など） | 画面や iframe で開いたときは、`failure` が `net::ERR_ABORTED` になり、本文は取れない（`body_missing`） |
| 本文が空のエラー応答（ステータスコードが 400 以上）を画面で開いたとき | Chrome が自分のエラーページを表示する。その内容は記録しない。`Content-Length` が 0 なら本文は空、そうでなければ `body_missing` が付く |
| WebSocket | 接続とメッセージが、閉じたときに記録される。接続に失敗したときは、応答のヘッダーとステータスコードの代わりに `failure` に理由が入る。Worker と別のサイトの iframe の接続、同じ URL に 2 回以上つないだときの接続は、ヘッダーと応答を取れない（`headers_missing`）。これらの接続では、空のメッセージも記録されない（`messages_missing`） |
| WebSocket で `Blob` を送ったメッセージ | 中身は取れない。Chrome が空のバイナリと同じように知らせるので、空のバイナリを送ったときも本文は `null` になり、`body_missing` と `messages_missing` が付く |
| CORS の事前確認（`OPTIONS`） | 記録される。応答の本文は取れない（204 と長さ 0 を除き `body_missing`）。別のサイトの iframe と、開いた直後のタブからのものは、記録されない |
| リダイレクトの応答 | ステータスコードとヘッダーは記録され、本文は取れない（長さ 0 を除き `body_missing`） |
| ファイル選択欄で選んだファイルを含むフォーム | テキストの欄と、ファイルの名前・種類は記録される。ファイルの中身は取れない（`body_missing`） |
| ファイル選択欄で選んだファイルを、フォームに入れずにそのまま送るリクエスト | 送信本文も応答の本文も取れない（`body_missing`）。ヘッダーとステータスコードは記録される |
| ページのスクリプトが作ったデータ（`Blob`、縮小した画像など）を含む送信本文 | 応答があれば、中身まで記録される |
| 応答が無いまま失敗・中断したリクエストと、停止した時点で応答が無いリクエストの、ファイルや `Blob` を含む本文 | フォームなら、応答があるときと同じように取れる。フォームに入れずに送ったものは取れない（`body_missing`） |
| 別のサイトの iframe、Worker、開いた直後のタブから送った、ファイルや `Blob` を含む本文 | 取れない（`body_missing`） |
| 大きい応答の本文 | Chrome が手放していると取れない（`body_missing`）。試した範囲では、11 MB は記録され、17 MB 以上は取れなかった。境目は一定とは限らない |
| UTF-8 以外の文字コードや、先頭に BOM があるテキストの応答 | Chrome が UTF-8 に変換し、BOM を除いた内容が入る。`Content-Length` があると、長さが変わるので `body_missing` が付く |
| 途中で切れた応答 | 取れた分が入り、`failure` と `body_missing` に理由が入る。fetch で読んだ応答は、取れた分も無いことが多い |
| 接続を閉じて終わりを示す HTTP/1.1 の応答（`Content-Length` も `chunked` も無いもの） | 途中で切れたかどうか分からないので、`body_missing` が付く |
| `Content-Length` の無い画像・動画・音声の応答 | Chrome が途中で読むのをやめることがあるので、`body_missing` が付く |
| HTTP/2 の応答を、サーバーがエラーなし（`RST_STREAM` の `NO_ERROR`）で途中で打ち切ったとき | Chrome が正常な終わりとして知らせるので、気付けない。圧縮されていない応答に `Content-Length` があれば、`body_missing` が付く |
| サーバーが gzip などを途中で切り、HTTP の終わり（`chunked` の終わり、圧縮後の長さどおりの `Content-Length`）は正しく送ったとき | HTTP としては完結しているので、展開できた分が、理由なしで入る |
| URL に名前とパスワードを入れた Basic 認証 | サーバーには 2 回届く（401 のあと、`Authorization` 付きで送り直す）が、記録は 1 件になる。ヘッダーは 1 回目のもので `Authorization` が無く、応答は 2 回目のもの |
| ページを離れるときの `navigator.sendBeacon` | 記録されない |
| ブラウザ自身の通信（favicon の取得、更新の確認など） | 記録されない |
| HTTP のバージョン、TLS の情報、HSTS による `http` から `https` への切り替え | バージョンと TLS は記録されない。HSTS は未確認 |

ページを移動したりタブを閉じたりすると、読み込みの途中だった応答の本文は取れません。最後の操作の応答が返ってから閉じてください。

---

## 典型的なワークフロー

### APIエンドポイント調査

1. 認証（保存済みのセッションが無い場合）：
   ```
   note_loginでログインしてください
   ```

   `note_login` は別のブラウザを使うので、キャプチャを開始した後に実行しても、開いているキャプチャのブラウザはログインしません。開始した後でログインが必要になったら、`investigator_stop_capture` で止め、`note_login` の後に開始し直してください。

2. セッション開始：
   ```
   note.comのキャプチャを開始してください
   ```

3. 対象ページに移動：
   ```
   https://note.com/your_username/n/n1234567890ab に移動してください
   ```

4. 操作を実行：
   ```
   button.like-btn をクリックしてください
   ```

5. トラフィックを分析：
   ```
   /v3/notes パターンのトラフィックを分析してください
   ```

6. 結果をエクスポート：
   ```
   トラフィックを ./notes.traffic.json にエクスポートしてください
   ```

7. セッション停止：
   ```
   キャプチャを停止してください
   ```

## エラーレスポンス

ツールの失敗は、どれも `isError: true` の結果になります。`Error: ...` の文言も通常の結果ではありません。キャプチャのセッションが無いときの `investigator_get_status`（`active` が `false`）と、一致するリクエストが無いときの `investigator_analyze`・`investigator_get_traffic` は、通常の結果です。

セッションが開始されていない場合：

```
Error: No active capture session. Start one first.
```

Playwright の操作がタイムアウトした場合（`investigator_navigate`・`investigator_click`・`investigator_type`。`investigator_press_key`・`investigator_type_keys` が使う `keyboard.press`・`keyboard.type` にはタイムアウトがありません）：

```
Error: Navigation to https://... timed out.
```

ツールが `Error: ...` の文言にしない失敗（Playwright の操作の失敗など）は、[MCPツールリファレンス](reference.md)の「エラーレスポンス」と同じ形で返ります。
