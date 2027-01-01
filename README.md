# note-mcp

note.com記事管理用MCPサーバー。AIアシスタント（Claude Code, Claude Desktop, Antigravity CLI等）から直接note.comの記事を作成・編集・公開できます。

> [!WARNING]
> このプロジェクトはnote.comの非公式APIを使用しています。詳細は[DISCLAIMER.md](DISCLAIMER.md)を参照してください。

[drillan/note-mcp](https://github.com/drillan/note-mcp) の派生版です。元の Python の実装を、TypeScript と [Bun](https://bun.com/) で書き直しました。元の版から移るときは、[Python版からの移り方](#python版からの移り方)を参照してください。

## Features

- 🔐 **ブラウザ認証**: PCに入っているChromeでnote.comにログインし、セッションを安全に保存
- 📝 **記事作成**: Markdownで記事を作成し、下書きとして保存
- 📖 **記事取得**: 既存記事の内容（タイトル、本文、タグ等）を取得
- ✏️ **記事編集**: 既存記事の更新（取得→編集→保存のワークフロー）
- 🚀 **記事公開**: 下書きを1回の操作で公開
- 🗑️ **記事削除**: 下書き記事の削除（単体・一括）、2段階確認で誤操作防止
- 🖼️ **画像アップロード**: アイキャッチ画像・記事内埋め込み画像のアップロード
  - アイキャッチ画像: 記事のサムネイル用
  - 本文用画像: S3直接アップロードでアイキャッチに影響なし
- 📎 **ファイルの添付**: 読者がダウンロードできるファイルを記事に添付
- 📋 **記事一覧**: 自分の記事一覧の取得
- 👁️ **プレビュー**: API経由で高速な記事プレビュー表示・HTML取得
- 🔄 **Markdown→HTML変換**: 自動的にnote.com互換のHTML形式に変換
- 📐 **数式サポート**: KaTeX互換の数式記法（`$${...}$$`）に対応
- 📑 **目次サポート**: `[TOC]`記法で見出しから目次を自動生成
- 🔗 **埋め込みサポート**: 外部URLを記事に埋め込み（外部記事のリッチプレビュー表示）

## Installation

[Bun](https://bun.com/docs/installation) 1.5 以降を入れてから、次のどちらかの方法で使います。

### 最新版を直接使う（クローン不要）

GitHub の最新版を、Bun が取得して起動します。先にターミナルで次のコマンドを実行します。

```bash
# サーバーを取得して、起動できるか確かめる（使い方が表示される）
bun x github:1llum1n4t1s/KG.note-mcp --help

# プレビューと、Chrome の無い PC でのログインに使うブラウザ
bun x playwright-core install chromium
```

MCPクライアントの設定ファイルに、以下を追加します。[Toolport](https://toolport.app/) などの画面で登録するときは、同じ `command`・`args`・`env` を入力します。

```json
{
  "mcpServers": {
    "note-mcp": {
      "command": "bun",
      "args": ["x", "github:1llum1n4t1s/KG.note-mcp"],
      "env": { "BUN_OPTIONS": "--no-env-file" }
    }
  }
}
```

新しい版は、およそ 1 日に 1 回、起動したときに自動で取得されます。詳細は[クイックスタートガイド](docs/quickstart.md#最新版を直接使う)を参照してください。

### クローンして使う

使う版を自分で決めるときと、コードを変えるときの方法です。更新は `git pull` と `bun install` で行います。

```bash
git clone https://github.com/1llum1n4t1s/KG.note-mcp.git
cd KG.note-mcp
bun install

# プレビューと、Chrome の無い PC でのログインに使うブラウザ
bun x playwright-core install chromium
```

## Configuration

クローンして使うときは、MCPクライアントの設定ファイルに以下を追加します。詳細は[クイックスタートガイド](docs/quickstart.md#設定)を参照してください。

### 基本設定

```json
{
  "mcpServers": {
    "note-mcp": {
      "command": "bun",
      "args": ["--no-env-file", "/path/to/KG.note-mcp/src/main.ts"]
    }
  }
}
```

> [!NOTE]
> `/path/to/KG.note-mcp` は、クローンしたリポジトリの絶対パスに置き換えてください。`--no-env-file` は、MCPクライアントが開いているフォルダーの `.env` で、サーバーの設定が変わらないようにするためのものです。

VS Code (Copilot)、Grok Build（旧 Cursor）、Codex CLI、Antigravity CLI では、この例と書き方が違います。各MCPクライアント（Claude Code, Claude Desktop, VS Code, Grok Build（旧 Cursor）, Devin Desktop（旧 Windsurf）, Codex CLI, Gemini CLI, Antigravity CLI）の設定ファイルの場所と詳細は[MCPクライアント別の設定](docs/quickstart.md#mcpクライアント別の設定ファイル)を参照してください。

## Usage

### 1. ログイン

```
note.comにログインしてください
```

ブラウザが起動し、note.comのログインページが表示されます。手動でログインを完了すると、セッション情報がOSのセキュアストレージに保存されます。

### 2. 記事作成

```
以下の内容でnote.comに下書きを作成してください:

タイトル: AIと記事を書く
本文:
# はじめに
AIアシスタントと一緒に記事を書いてみましょう。
```

### 3. 画像アップロード

#### アイキャッチ（見出し）画像

```
記事ID 12345678 に /path/to/eyecatch.png をアイキャッチ画像としてアップロードしてください
```

アイキャッチ画像は記事のサムネイルとして表示されます。

#### 記事内埋め込み画像

```
記事 n1234567890ab に /path/to/inline.png を本文用画像としてアップロードし、記事に埋め込んでください
```

`note_upload_body_image`は、アップロードした画像のURLを返します。そのURLをMarkdownの画像記法（`![代替テキスト](画像URL)`）で記事本文に書くと、画像を埋め込めます。アップロードと本文への挿入をまとめて行うときは、`note_insert_body_image`を使います。同じ記事に何枚も続けて挿入できます。

**キャプション付き画像**:

画像にキャプション（説明文）を追加するには、Markdownのtitle属性を使用します:

```markdown
![代替テキスト](画像URL "キャプションテキスト")
```

例:
```markdown
![スクリーンショット](https://assets.st-note.com/... "図1: システム構成図")
```

キャプションはnote.comのエディタで画像の下に表示されます。

**リンク付き画像**:

画像をクリックしたときの移動先は、画像だけの段落をリンクにして指定します:

```markdown
[![代替テキスト](画像URL "キャプションテキスト")](リンク先URL)
```

> [!NOTE]
> 本文用画像はS3への直接アップロードを使用するため、アイキャッチ画像には影響しません。

### 4. 引用と出典

引用ブロックに出典（引用元）を追加できます。Markdownの引用記法で、`— `（emダッシュ + スペース）で始まる行を出典として認識します。

**基本的な出典**:

```markdown
> 知識は力なり
> — フランシス・ベーコン
```

**出典にURLを追加**:

```markdown
> 知識は力なり
> — フランシス・ベーコン (https://ja.wikipedia.org/wiki/知識は力なり)
```

出典のURLはリンクに変換されます。出典行がない場合は、従来通り引用のみが表示されます。

> [!TIP]
> 複数行の引用にも対応しています。出典は引用ブロックの最後の行に記述してください。

### 5. 記事編集（推奨ワークフロー）

既存記事を編集するときは、先に内容を取得します:

```
記事ID ne1c111d2073c の内容を取得してください
```

取得した内容を確認後、編集を依頼:

```
取得した記事の末尾に「まとめ」セクションを追加してください
```

AIが既存の内容を把握した上で編集します。

### 6. 記事公開

```
下書きを公開してください
```

> [!NOTE]
> 有料記事の価格と有料部分の区切りは保てません。有料記事の編集と公開には、note.comのエディタを使ってください（`note_publish_article`は公開せずにエラーを返します）。

### 7. 下書き記事の削除

#### 単体削除

```
記事 n1234567890ab を削除してください
```

2段階確認フロー:
1. 最初の呼び出しで削除対象の確認が表示されます
2. 確認後、再度呼び出すと実際に削除されます

#### 一括削除

```
すべての下書き記事を削除してください
```

同様に2段階確認フローで、まず削除対象一覧が表示され、確認後に一括削除が実行されます。

> [!WARNING]
> 削除は取り消しできません。公開済みの記事は削除できず、一括削除の対象にもなりません（安全のため）。

### 8. 数式の使用

note.comの数式記法をMarkdownで使用できます。

**インライン数式**（文中に埋め込む）:

```markdown
ピタゴラスの定理は $${a^2 + b^2 = c^2}$$ で表されます。
```

**独立した行の数式**（単独の段落に書く。表示はインラインの大きさ）:

```markdown
二次方程式の解の公式：

$${x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}}$$
```

> [!NOTE]
> 数式はKaTeX記法に準拠しています。詳細は[数式機能ドキュメント](docs/features/math.md)を参照してください。

### 9. 目次の挿入

記事内に目次を自動生成できます。

```markdown
# 記事タイトル

[TOC]

## はじめに
導入文...

## 本論
メインコンテンツ...

### サブセクション
詳細...

## まとめ
結論...
```

`[TOC]`を記述した位置に、見出し（H2・H3）から自動生成された目次が挿入されます。

> [!NOTE]
> 詳細は[目次機能ドキュメント](docs/features/toc.md)を参照してください。

### 10. 記事プレビュー

下書き記事のプレビューを表示できます。

**ブラウザでプレビュー表示**:

```
記事 n1234567890ab のプレビューを表示してください
```

ブラウザが起動し、プレビューページを開きます。既定では headless で開くため、画面には何も表示されません。ウィンドウを表示するには、サーバーの環境変数に `NOTE_MCP_TEST_HEADLESS=false` を設定します。API経由でアクセストークンを取得するため、高速に表示されます。

**HTMLとして取得**:

```
記事 n1234567890ab のプレビューHTMLを取得してください
```

プレビューページのHTMLが文字列として返されます。E2Eテストやコンテンツ検証に使用できます。

> [!NOTE]
> プレビューは自分の記事のみ表示可能です。HTMLの取得では、認証エラー（401・403）のときに1回、502・503・504のときに最大3回、自動でやり直します。ブラウザでの表示ではやり直しません。

### 11. 外部コンテンツの埋め込み

URLを単独の行に記述すると、埋め込みになります。YouTubeやSpotifyなどは専用の埋め込みに、それ以外のURLは記事カードになります。

```markdown
# 参考サイト

https://www.python.org/

上記のサイトでは...
```

埋め込みではなくリンクにするときは、`<https://www.python.org/>` と書きます。

> [!NOTE]
> 詳細は[埋め込み機能ドキュメント](docs/features/embed.md)を参照してください。

## MCP Tools

| Tool | Description |
|------|-------------|
| `note_login` | ブラウザでnote.comにログイン |
| `note_check_auth` | 認証状態を確認 |
| `note_logout` | ログアウト（セッションを削除し、プレビュー用のブラウザを閉じる） |
| `note_set_username` | 保存済みのセッションのユーザー名を設定 |
| `note_create_draft` | 下書き記事を作成 |
| `note_create_from_file` | Markdownファイルから下書き記事を作成（ローカル画像・アイキャッチ画像をアップロード） |
| `note_get_article` | 記事内容を取得（タイトル、本文、タグ、ステータス等） |
| `note_update_article` | 記事を更新（先にnote_get_articleで内容取得を推奨） |
| `note_publish_article` | 記事を公開 |
| `note_list_articles` | 記事一覧を取得 |
| `note_delete_draft` | 下書き記事を削除（2段階確認） |
| `note_delete_all_drafts` | すべての下書き記事を一括削除（2段階確認） |
| `note_upload_eyecatch` | アイキャッチ（見出し）画像をアップロード |
| `note_upload_body_image` | 記事本文用の埋め込み画像をアップロード |
| `note_insert_body_image` | 記事本文に画像を直接挿入 |
| `note_insert_attachment` | 記事本文の末尾にファイル（PDF、ZIPなど）を[添付](docs/guide/attachments.md) |
| `note_show_preview` | ブラウザで記事プレビューを表示（API経由で高速） |
| `note_get_preview_html` | 記事プレビューのHTMLを取得 |

## Security

### 認証情報の保存

セッション情報（Cookie、ユーザーID等）はOSのセキュアストレージに暗号化して保存されます：

| OS | 保存先 |
|----|--------|
| macOS | Keychain |
| Windows | Credential Manager |
| Linux | Secret Service（GNOME Keyring など） |

保存される情報：
- 認証Cookie（`_note_session_v5`等）
- ユーザーID・ユーザー名
- セッション作成日時

### セキュリティ特性

- **OS暗号化**: 各OSのネイティブ暗号化機能を使用
- **ユーザー分離**: ログインユーザーのみがアクセス可能
- **自動管理**: `note_login`で保存、`note_logout`で削除

### Linux での追加設定

Linuxでは、libsecretとSecret Serviceを提供するキーリングが必要です：

```bash
# Ubuntu/Debian
sudo apt install libsecret-1-0 gnome-keyring
```

## Requirements

- [Bun](https://bun.com/) 1.5 以降
- デスクトップ環境（ログインのときにブラウザのウィンドウを開くため）
- Google Chrome、または Playwright の Chromium（`bun x playwright-core install chromium`）。プレビューには Chromium が必要
- note.comアカウント

## API調査（Investigator）

note.com の API を調べる Investigator モードは、ブラウザの通信を記録し、分析するためのツールを MCP サーバーに加えます。ブラウザのウィンドウは手元のデスクトップに開きます。

```bash
INVESTIGATOR_MODE=1 \
USE_FILE_SESSION=1 \
NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ> \
APP_DATA_DIR=<キャプチャの保存先> \
bun --no-env-file src/main.ts
```

Investigator はキーリングのセッションを読みません。`USE_FILE_SESSION=1` と空でない `NOTE_MCP_DATA_DIR`（開発用アカウントのセッションのファイルの置き場所）がそろっていなければ起動しません。詳細は [Investigatorツールリファレンス](docs/api/investigator.md) の「手元で動かす」を参照してください。

## Development

```bash
# Install dependencies
bun install

# Run tests except tests/e2e (a plain "bun test" includes it and fails)
bun run test

# Run the linter, the type checker and the ast-grep rules (rules/)
bun run check

# Run E2E tests on the dev account (see docs/development/testing.md)
NOTE_MCP_E2E_DEV_USER=<dev account> scripts/run_e2e_dev.sh <dev data dir>
```

E2Eテストの詳細は[テストガイド](docs/development/testing.md)を参照してください。

## Python版からの移り方

元の [drillan/note-mcp](https://github.com/drillan/note-mcp) と、MCPツールの名前・引数・結果はほぼ同じです。移るときに必要な作業は次の 2 つです。

1. MCPクライアントの設定を、[Configuration](#configuration) の例に置き換える
2. `note_login` で一度ログインし直す。キーリングの保存先が別の名前（`note-mcp-bun`）になり、Python版の保存したセッションは読まない。`USE_FILE_SESSION=1` の `session.json` はそのまま使える

Python版のセッション（キーリングの `note-mcp`）は、消さずに残します。使わなくなったら、Python版で `note_logout` を呼んで削除してください。

使えなくなるもの:

- Python のコードからの呼び出し（`import note_mcp`）と、`uv pip install` でのインストール
- `fastmcp run` での起動と、`FASTMCP_` で始まる環境変数（HTTP で起動するときの `FASTMCP_HTTP_ALLOWED_HOSTS` と `FASTMCP_HTTP_ALLOWED_ORIGINS` は使える）
- Investigator が記録した `.flow` ファイルの読み込み。新しい記録は `.jsonl` になる

ほかの違いは [CHANGELOG.md](CHANGELOG.md) にあります。

## Changelog

バージョンごとの変更は [CHANGELOG.md](CHANGELOG.md) を参照してください。

## License

MIT License

## Disclaimer

このプロジェクトはnote.comとは無関係の非公式ツールです。詳細は[DISCLAIMER.md](DISCLAIMER.md)を参照してください。
