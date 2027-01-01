---
name: api-investigator
description: note.com APIの調査を支援します。Playwrightで開いたブラウザのHTTPトラフィックを記録・分析し、API動作を解明します。
allowed-tools: Read Edit Write Glob Grep Bash
---

# API Investigator スキル

このスキルは、note.com APIの動作を調査するための`investigator`モジュールの利用方法を提供します。

## 起動条件

以下の状況で起動します：

1. **API動作の調査時**: note.com APIのリクエスト/レスポンス形式を確認する際
2. **新機能の実装前調査**: 未知のAPIエンドポイントの動作を理解する必要がある際
3. **バグ調査時**: API通信に関連する問題を診断する際
4. **ProseMirrorエディタ調査時**: note.comのエディタDOM構造やイベントを調査する際
5. **認証フロー調査時**: ログイン・セッション管理の動作を確認する際

## 前提条件

このリポジトリを clone した環境から使います。Bun が要ります。プロキシや証明書は要りません。

```bash
bun install
bun x playwright-core install chromium
```

## 使用方法

### 1. トラフィックキャプチャ

セッションを復元するキャプチャ（`--no-session` なし）と investigator モードの MCP サーバーは、開発用アカウントのファイルのセッションを指す 2 つの環境変数を求めます。キーリング（本番のアカウントのセッションがあることがある）は読みません。

```bash
export USE_FILE_SESSION=1
export NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>  # e2e と同じディレクトリを使える
```

足りなければ、ブラウザを起動せずに、足りない変数と設定の例を出して終了コード 1 で終わります。ディレクトリやセッションのファイルが無いときは、ログインしていない状態で始まります。

```bash
# 基本的なキャプチャ（セッション自動復元）
bun --no-env-file src/investigator/main.ts capture

# ドメインフィルタ付きキャプチャ
bun --no-env-file src/investigator/main.ts capture --domain note.com

# 出力ファイル指定
bun --no-env-file src/investigator/main.ts capture -o my_capture.jsonl

# セッション復元なし（新規ログイン必要）
bun --no-env-file src/investigator/main.ts capture --no-session
```

### 2. キャプチャ分析

```bash
# 基本的な分析
bun --no-env-file src/investigator/main.ts analyze traffic.jsonl

# パターンで検索
bun --no-env-file src/investigator/main.ts analyze traffic.jsonl --pattern citation

# ドメインとメソッドでフィルタ
bun --no-env-file src/investigator/main.ts analyze traffic.jsonl --domain note.com --method POST
```

### 3. JSONエクスポート

```bash
# JSON形式でエクスポート
bun --no-env-file src/investigator/main.ts export traffic.jsonl -o api_calls.traffic.json

# ドメインフィルタ付きエクスポート
bun --no-env-file src/investigator/main.ts export traffic.jsonl --domain note.com
```

JSON には秘密が入ります（ログイン中の cookie、`Authorization` ヘッダー、パスワードを含む送信本文）。issue や PR に貼らないでください。リポジトリの中に書き出すときは、git の対象外になる `traffic.json`（既定）か `<名前>.traffic.json` の名前にしてください。

## セッション管理

### 自動セッション復元

`NOTE_MCP_DATA_DIR` のセッションのファイル（`session.json`）があれば、そのセッションのCookieが自動的にブラウザに注入されます。

```
captureコマンド実行
    ↓
USE_FILE_SESSION=1 と NOTE_MCP_DATA_DIR を確認（無ければエラーで終了）
    ↓
NOTE_MCP_DATA_DIR/session.json からCookie読み込み
    ↓
PlaywrightブラウザにCookie注入
    ↓
ログイン状態でキャプチャ開始
```

### セッションがない場合

1. ブラウザが開く
2. note.comに手動でログイン
3. 調査操作を実行
4. ブラウザを閉じてキャプチャ終了

## 調査ワークフロー例

### 例1: 引用（blockquote）出典APIの調査（実績あり）

```bash
# Step 1: note.comへのトラフィックをキャプチャ
bun --no-env-file src/investigator/main.ts capture -d note.com -o citation.jsonl

# ブラウザで:
# 1. 新規記事作成画面（/notes/new）を開く
# 2. 引用ブロックを追加
# 3. 出典を入力
# 4. 下書き保存
# 5. ブラウザを閉じる

# Step 2: draft_save APIを分析
bun --no-env-file src/investigator/main.ts analyze citation.jsonl --pattern draft_save

# Step 3: 詳細をJSONでエクスポート
bun --no-env-file src/investigator/main.ts export citation.jsonl -o citation.traffic.json

# Step 4: 本文を確認
bun -e '
for (const { request } of await Bun.file("citation.traffic.json").json()) {
  if (request.method === "POST" && request.url.includes("draft_save")) {
    console.log(JSON.stringify(JSON.parse(request.body), null, 2));
  }
}
'
```

#### 調査結果例（2024-12-30実施）

引用の出典はAPIで以下のHTML構造として送信されることが判明：

```html
<figure name="UUID" id="UUID">
  <blockquote>
    <p name="UUID" id="UUID">引用テキスト<br>改行も可能</p>
  </blockquote>
  <figcaption>出典URL（例: example.com）</figcaption>
</figure>
```

- `<figure>` で全体をラップ
- `<blockquote><p>` 内に引用テキスト
- `<figcaption>` に出典情報
- 改行は `<br>` タグ

### 例2: 画像アップロードAPIの調査

```bash
# アップロード関連のトラフィックをキャプチャ
bun --no-env-file src/investigator/main.ts capture -d note.com -o upload.jsonl

# ブラウザで画像をアップロード後、閉じる

# POSTリクエストのみ分析（--body でフォームの欄も表示）
bun --no-env-file src/investigator/main.ts analyze upload.jsonl --method POST --pattern upload --body
```

ファイル選択欄で選んだ画像をフォームで送ると、テキストの欄と、ファイルの名前・種類は記録されますが、画像の中身は取れません。本文には `(body may be incomplete: Chrome gave only 280 of 330 bytes)` のような理由が付きます。フォームに入れずに画像をそのまま送るリクエストは、送信本文も応答の本文も `body not recorded` になり、送り先・ヘッダー・ステータスコードだけが残ります。ページが縮小・変換した画像（`Blob`）は中身まで記録されますが、フォームに入れずに送って、応答が無いまま失敗・中断すると、送信本文は `body not recorded` になります。

### 例3: 新規ログインでの調査

```bash
# セッション復元なしでキャプチャ（認証フロー調査）
bun --no-env-file src/investigator/main.ts capture --no-session -o auth.jsonl

# ブラウザでログイン操作を実行

# 認証関連のリクエストを分析
bun --no-env-file src/investigator/main.ts analyze auth.jsonl --pattern "login|session|auth"
```

## CLIオプション一覧

### capture コマンド

| オプション | 短縮形 | デフォルト | 説明 |
|-----------|--------|-----------|------|
| `--output` | `-o` | `traffic.jsonl` | 出力ファイルパス |
| `--url` | `-u` | `https://note.com` | 初期表示URL |
| `--domain` | `-d` | なし | ホスト名に文字列がそのまま含まれる通信だけを保存（一致の規則は下の analyze を参照） |
| `--no-session` | - | `False` | セッション復元を無効化 |

出力ファイルには秘密（cookie、`Authorization` ヘッダー、パスワードを含む送信本文）が伏せずに入るので、umask にかかわらず 600 で作ります。同じ名前のファイルは新しいファイルに置き換えます。出力先のディレクトリが無ければ作ります。

キャプチャは、すべてのタブを閉じると終わります。最初のタブを閉じても、ほかのタブが開いていれば続きます。タブを閉じると、読み込みの途中だった応答の本文は取れないので、最後の操作の応答が返ってから閉じてください。終了コードは次のとおりです。

| 終わり方 | 終了コード |
|---------|-----------|
| すべてのタブを閉じた | 0 |
| 記録が途中で止まった、または最後の通信を書き込めなかった（ディスクの空き不足など。それまでの通信は出力ファイルに残る） | 1 |
| 起動に失敗した | 1 |
| Ctrl-C（SIGINT） | 130 |
| SIGTERM（Windows を除く） | 143 |
| 端末を閉じた（SIGHUP） | 129 |
| Windows の Ctrl-Break | 149 |

信号で終わるときも、記録を書き終え、ブラウザを終了させてから終わります。終了の処理が止まったら、同じ信号をもう一度送ると終わります（そのときはブラウザが残ることがあります）。

Chromium はサンドボックスを有効にして起動します。サンドボックスが使えず起動しない環境（一部の WSL2 など）でだけ、`NOTE_MCP_INVESTIGATOR_NO_SANDBOX=1` で無効にします。MCP ツールのキャプチャも同じです。

### analyze コマンド

| オプション | 短縮形 | 説明 |
|-----------|--------|------|
| `--pattern` | `-p` | 表示する文字列が JavaScript の正規表現に一致する通信だけを表示（大文字・小文字は区別しない） |
| `--domain` | `-d` | ホスト名に文字列がそのまま含まれる通信だけを表示 |
| `--method` | `-m` | メソッドが値と同じ通信だけを表示（大文字・小文字は区別しない） |
| `--body` | `-b` | リクエスト/レスポンスのヘッダーとボディを、切らずに表示 |

`--domain`・`--method`・`--pattern` を併用すると、すべてに一致する通信だけを表示します。`--domain` は capture・analyze・export で同じ規則です。ホスト名に文字列がそのまま含まれる通信に一致し、大文字・小文字は区別しません。`.` などの記号はその文字として扱います（`note.com` は `notexcom` に一致しません）。

`--method` は MCP ツールの `investigator_analyze` の `method` と同じ規則です。値は正規表現ではないので、`GET|POST` のように複数のメソッドは指定できません。

`--pattern` は 1 件ずつ照らします。一致した通信は全部の行を表示し、一致しない通信は 1 行も表示しません。照らす対象はその通信で表示する文字列です。`--body` が無ければリクエストの行と応答の行、あればヘッダーとボディも含みます。`^` と `$` は各行の先頭と末尾に一致します。複数の語のどれかに一致させるには `login|session|auth` と書きます（`\|` は `|` という文字に一致します）。正規表現が不正なときは `❌ Invalid --pattern ...` を表示して終了コード 1 で終わります。

```
GET https://note.com/api/v3/notes/n7379c02632c9
 << 200 OK 7b
```

`Found N matching request(s)` の N は、表示した通信の数です。URL は切らずに全部表示します。キャッシュや Service Worker が答えた通信には `(from cache)` などの印が付きます。失敗した通信には理由（`net::ERR_...`）、停止した時点で終わっていなかった通信には `not finished when the capture stopped` が出ます。本文の制御文字は `�` に置き換えます。元の内容は export で見られます。

ファイルを読めないときや壊れているときは、`❌ Failed reading <ファイル>: <エラーの種類>: <理由>` を表示して終了コード 1 で終わります。最後の行が途中で切れているときは、読めた分を表示し、切れていることを stderr に出して、終了コード 1 で終わります。

### export コマンド

| オプション | 短縮形 | デフォルト | 説明 |
|-----------|--------|-----------|------|
| `--output` | `-o` | `traffic.json` | 出力JSONファイル |
| `--domain` | `-d` | なし | ホスト名に文字列がそのまま含まれる通信だけを書き出す（analyze と同じ規則） |

JSON は、1 つの通信（リクエストとその応答）を 1 件とする配列です。

```json
{
  "id": 1,
  "kind": "http",
  "started_at": "2026-12-31T00:00:00.000Z",
  "finished_at": "2026-12-31T00:00:00.120Z",
  "request": {
    "method": "GET",
    "url": "https://note.com/api/v3/notes/n7379c02632c9",
    "headers": [["Accept", "application/json"]],
    "body": "",
    "body_encoding": "text"
  },
  "served_from": "network",
  "response": {
    "status_code": 200,
    "reason": "OK",
    "headers": [["Set-Cookie", "a=1"], ["Set-Cookie", "b=2"]],
    "body": "iVBORw0KGgo=",
    "body_encoding": "base64"
  }
}
```

- `headers` は `[名前, 値]` の配列です。同じ名前のヘッダーも、1 つずつ入ります
- `body_encoding` が `text` なら `body` は文字列、`base64` なら文字列として読めなかった本文（画像など）のバイト列です。どちらも gzip などを展開した後の内容です
- 本文を取れなかったときは、`body` と `body_encoding` が `null` になり、`body_missing` に理由が入ります。一部だけ取れたときと、全部かどうか分からないときは、取れた分と `body_missing` の両方が入ります。`body_missing` が無い本文は、HTTP の応答として全部そろっていると確かめたものです（サーバーが途中で切った内容を正しく終わらせたときは分かりません）
- ヘッダーと WebSocket のメッセージも同じで、そろっていると確かめられなければ `headers_missing`・`messages_missing` に理由が入ります。HTTP/2 の DELETE と PATCH の送信本文や、キャッシュが答えた通信のヘッダーと画像・スクリプトの本文、リンクで開いた直後の新しいタブの画像・スクリプトの本文など、普通の操作でも付くものがあります。新しいタブの本文が要るときは、開いた後に再読み込みします
- 画面で開いた PDF と、WebSocket で送った `Blob` の中身は取れません。PDF の中身が要るときは、ページの fetch で読みます
- 応答が無い通信には `response` がありません。失敗した通信には `failure` に理由が入ります

項目の一覧と、記録されない通信は、`docs/api/investigator.md` の「記録ファイル」にあります。

JSON はヘッダーと本文を全部含むので、umask にかかわらず 600 で保存します。同じディレクトリの一時ファイル（`<出力ファイル名>.` で始まる名前、権限 600）に書いてから置き換えるので、`/dev/stdout` は指定できません。キャプチャのファイルを読めないときや壊れているときは、analyze と同じエラーを表示して終了コード 1 で終わり、JSON は書きません（既にあるファイルも変えません）。最後の行が途中で切れているときは、読めた分を書いて、終了コード 1 で終わります。

## MCPツール（AI自律調査用）

AI（Claude Code/Claude Desktop）がMCPツールを直接呼び出してAPI調査を自律実行できます。
MCP サーバーとブラウザは、どちらも手元の PC で動きます。

```
Claude Code ──stdio──► Investigator MCP Server（bun --no-env-file src/main.ts、キャプチャを $APP_DATA_DIR に保存）
                          └─► Playwright の Chromium（手元のデスクトップにウィンドウを表示）
```

### 前提条件

次のコマンドと環境変数で起動します:

```bash
INVESTIGATOR_MODE=1 \
USE_FILE_SESSION=1 \
NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ> \
APP_DATA_DIR=<キャプチャの保存先> \
bun --no-env-file src/main.ts
```

`USE_FILE_SESSION=1` と空でない `NOTE_MCP_DATA_DIR` がそろっていなければ、サーバーは、足りない変数と設定の例をエラーに出して、起動しません。そろっていれば、`note_login` を含む `note_*` のツールもファイルのセッションだけを使います。

Claude Code に登録するときは、MCP の設定（例 `.mcp.json`）に stdio のサーバーとして書きます:

```json
{
  "mcpServers": {
    "note-investigator": {
      "command": "bun",
      "args": ["--no-env-file", "<リポジトリのパス>/src/main.ts"],
      "env": {
        "INVESTIGATOR_MODE": "1",
        "USE_FILE_SESSION": "1",
        "NOTE_MCP_DATA_DIR": "<開発用のデータディレクトリ>",
        "APP_DATA_DIR": "<キャプチャの保存先>"
      }
    }
  }
}
```

ツールの失敗（`Error: ...` の文言を含む）は、`isError: true` の結果になります。セッションが無いときの `investigator_get_status` と、一致するリクエストが無いときの `investigator_analyze`・`investigator_get_traffic` は、通常の結果です。

### キャプチャ制御ツール

#### investigator_start_capture

キャプチャセッションを開始します。

```
investigator_start_capture(domain: str) -> str
```

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|-----------|------|
| domain | str | - | キャプチャ対象ドメイン（例: "note.com"）。note.com の API は `https://note.com/api/…` なので、`api.note.com` では記録されない |

**戻り値**: セッション開始のメッセージ。同じ domain で動いているセッションがあれば、それを使います。domain が違うとき、またはブラウザか記録が終わっているときはエラーを返すので、`investigator_stop_capture` で止めてから開始します

#### investigator_stop_capture

キャプチャセッションを停止します。

```
investigator_stop_capture() -> str
```

進行中の通信が終わるのを最大 3 秒待ってから閉じます。記録が途中で止まっていたときと、最後の通信を書き込めなかったときは、閉じたうえでエラーを返します。

**戻り値**: セッション終了のメッセージ

#### investigator_get_status

現在のキャプチャセッション状態を取得します。

```
investigator_get_status() -> str
```

**戻り値**: セッション状態（JSON形式。`active`・`domain`・`output_file`・`recording`。セッションが無ければ `active` だけ）

### ブラウザ操作ツール

#### investigator_navigate

指定URLに移動します。

```
investigator_navigate(url: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| url | str | 移動先URL |

**戻り値**: ナビゲーション結果（成功/失敗、ページタイトル）

#### investigator_click

セレクタで指定した要素をクリックします。

```
investigator_click(selector: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| selector | str | CSSセレクタ |

**戻り値**: クリック結果（成功/失敗）

#### investigator_type

指定要素にテキストを入力します。

```
investigator_type(selector: str, text: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| selector | str | CSSセレクタ |
| text | str | 入力テキスト |

**戻り値**: 入力結果（成功/失敗）

Playwright の `fill` で丸ごと流し込みます。題の `textarea` などに使い、キーごとの入力が要る要素（本文の `div.ProseMirror`）には `investigator_type_keys` を使います。

#### investigator_press_key

今フォーカスがある要素でキーを押します（Playwright の `page.keyboard.press`）。

```
investigator_press_key(key: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| key | str | Playwright の書き方のキー（例: `Enter`、`Shift+Enter`、`Backspace`） |

**戻り値**: `Pressed <key>`。Playwright が知らないキーはツールのエラーになります

#### investigator_type_keys

今フォーカスがある要素へ、テキストをキーで 1 文字ずつ入力します（Playwright の `page.keyboard.type`）。

```
investigator_type_keys(text: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| text | str | 入力テキスト |

**戻り値**: `Typed <文字数> character(s) key by key`

#### investigator_screenshot

現在のページの、表示中の範囲のスクリーンショットを取得します。

```
investigator_screenshot() -> Image
```

**戻り値**: PNG の画像 1 つ（MCP の `ImageContent`）。モデルが画像として見られます

#### investigator_get_page_content

現在のページのHTMLを取得します。

```
investigator_get_page_content() -> str
```

**戻り値**: ページのHTMLコンテンツ

### トラフィック分析ツール

#### investigator_get_traffic

キャプチャしたトラフィック一覧を取得します。

```
investigator_get_traffic(pattern: str | None = None) -> str
```

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|-----------|------|
| pattern | str | None | URLパターンでフィルタ（正規表現） |

**戻り値**: トラフィック一覧（JSON形式）。サーバーに送ったリクエストとその応答が 1 件で、`status` は応答のステータスコード（応答が無く失敗したら 0）。`url` は切らず、`pattern` は URL 全体から探す（大文字・小文字を区別）。まだ終わっていないリクエストと、キャッシュや Service Worker が答えたリクエストは含まない。出どころが分からないもの（キャッシュが答えたリダイレクトなど）は含む。記録が途中で止まっていると、途中までの一覧ではなく `Error: The recording stopped ...` を返す

#### investigator_analyze

特定パターンのトラフィックを詳細分析します。

```
investigator_analyze(pattern: str, method: str | None = None) -> str
```

| パラメータ | 型 | デフォルト | 説明 |
|-----------|-----|-----------|------|
| pattern | str | - | URLパターン（正規表現） |
| method | str | None | HTTPメソッドでフィルタ |

**戻り値**: パターンに一致したリクエストの数と、URL ごとの件数（多い順）。`method` を指定すると、そのメソッドだけを数える。一致が無ければ `No traffic matching pattern: <パターン>`

#### investigator_export

キャプチャデータをJSONファイルにエクスポートします。

```
investigator_export(output_path: str) -> str
```

| パラメータ | 型 | 説明 |
|-----------|-----|------|
| output_path | str | 出力ファイルパス |

**戻り値**: エクスポート結果（ファイルパス、レコード数）。ファイルの権限は 600

### AI自律調査ワークフロー例

#### 例1: note.com記事作成APIの調査

```
# 1. キャプチャ開始
→ investigator_start_capture(domain="note.com")

# 2. note.comにアクセス
→ investigator_navigate("https://note.com/")

# 3. ログインボタンをクリック
→ investigator_click("button.login")

# 4. 認証情報を入力（セッション復元される場合は不要）
→ investigator_type("input[name=email]", "...")
→ investigator_type("input[name=password]", "...")
→ investigator_click("button[type=submit]")

# 5. 記事作成画面に移動
→ investigator_navigate("https://note.com/notes/new")

# 6. 記事内容を入力
→ investigator_click("textarea[placeholder=\"記事タイトル\"]")
→ investigator_type("textarea[placeholder=\"記事タイトル\"]", "テスト記事")
→ investigator_click("div.ProseMirror")
→ investigator_type_keys("1行目")
→ investigator_press_key("Shift+Enter")
→ investigator_type_keys("2行目")

# 7. 下書き保存（APIリクエスト発生）
→ investigator_click("button.save-draft")

# 8. draft_save APIを分析
→ investigator_analyze(pattern="draft_save", method="POST")

# 9. 結果をエクスポート
→ investigator_export(output_path="draft_save.traffic.json")

# 10. キャプチャ終了
→ investigator_stop_capture()
```

#### 例2: 画像アップロードAPIの調査

```
# 1. キャプチャ開始
→ investigator_start_capture(domain="note.com")

# 2. 記事編集画面に移動
→ investigator_navigate("https://note.com/notes/new")

# 3. 画像アップロードボタンをクリック（画像のファイルは、開いたブラウザで人が選ぶ）
→ investigator_click("button.upload-image")

# 4. POSTリクエストの送り先と件数を確認
→ investigator_analyze(pattern="upload", method="POST")

# 5. ステータスコードを確認
→ investigator_get_traffic(pattern="upload")

# 6. キャプチャ終了
→ investigator_stop_capture()
```

ヘッダーと本文は MCP のツールでは見られません。停止した後に、記録ファイル（開始後の `investigator_get_status` の `output_file`）を CLI の `analyze --body` か `export` で読みます。

### 技術的な注意事項

#### セッション管理

- キーリングは読まず、ファイルのセッションだけを使う（`USE_FILE_SESSION=1`、`NOTE_MCP_DATA_DIR` に `session.json`）。開発用アカウントのセッションを指す
- `NOTE_MCP_DATA_DIR` にセッションのファイルが無ければ、ログインしていない状態で始まる
- キャプチャは `APP_DATA_DIR` に `capture_<UNIX 時刻>.jsonl` として、権限 600 で保存。`APP_DATA_DIR` が未設定または空なら `investigator_start_capture` はエラーを返す

## トラブルシューティング

### ブラウザが起動しない

```bash
# Playwrightブラウザをインストール
bun x playwright-core install chromium
```

サンドボックスが使えない環境（一部の WSL2 など）では、`NOTE_MCP_INVESTIGATOR_NO_SANDBOX=1` を設定します。

### セッションが復元されない

1. `note_login` MCPツールでログインしてから、キャプチャを開始する（`note_login` は別のブラウザを使うので、開いているキャプチャのブラウザはログインしない）。保存済みのセッションが壊れているときは、先に `note_logout` で削除する
2. `note_check_auth` で認証状態を確認
3. それでも復元されない場合は `--no-session` で手動ログイン

## 関連Issue

- [#14](https://github.com/drillan/note-mcp/issues/14) - 引用（blockquote）の出典入力機能

## 注意事項

- キャプチャデータにはセッション情報が含まれる可能性があるため、共有時は注意
- note.comの利用規約に従い、調査目的での使用に留める
