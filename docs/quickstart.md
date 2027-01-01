# クイックスタート

このガイドでは、note-mcpのインストールから最初の記事作成までを説明します。

## インストール

[Bun](https://bun.com/docs/installation) 1.5 以降を入れてから、次のどちらかの方法で使います。

- [最新版を直接使う](#最新版を直接使う): クローンは要らず、更新も自動です
- [クローンして使う](#クローンして使う): 使う版を自分で決めるときと、コードを変えるときの方法です

Linux では、どちらの方法でも、セッションの保存に使うパッケージも入れます（[認証ガイド](guide/authentication.md#linuxでの設定)）。

### 最新版を直接使う

先にターミナルで次のコマンドを実行します。1 つ目は初回の取得に時間がかかります。済ませておくと、MCPクライアントからの最初の起動が時間切れになりにくくなります。

```bash
# サーバーを取得して、起動できるか確かめる（使い方が表示される）
bun x github:1llum1n4t1s/KG.note-mcp --help

# プレビューと、Chrome の無い PC でのログインに使うブラウザ
bun x playwright-core install chromium
```

MCPクライアントの設定ファイルに、以下を追加します。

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

- `env` の `BUN_OPTIONS` は省かないでください。Bun は起動したフォルダーの `.env` を自動で読むため、省くと、MCPクライアントが開いているプロジェクトの `.env` でサーバーの設定が変わることがあります。この方法では、`args` に `--no-env-file` を書いても効きません（Windows 11 の Bun 1.5.0 で確認）。
- `note-mcp` とだけ書かないでください。npm にある同じ名前の別のパッケージが起動します。
- 取得するのは、`main` ブランチの最新です。取得してからおよそ 1 日は同じ版を使い、その後の起動で新しい版に切り替わります。切り替わる起動は、いつもより時間がかかります。
- 更新の後にプレビューのブラウザが起動しなくなったら、2 つ目のコマンドをもう一度実行します。
- 下の「設定」の各クライアントの例では、`args` をこの例のものに置き換え、`env` を足します。Codex CLI の TOML では `env = { BUN_OPTIONS = "--no-env-file" }` と書きます。

[Toolport](https://toolport.app/) などの画面で登録するときは、次の値を入力します。

| 項目 | 値 |
|------|-----|
| 名前 | `note-mcp` |
| 種類 | `stdio` |
| コマンド | `bun`（見つからないときは絶対パス） |
| 引数 | `x` と `github:1llum1n4t1s/KG.note-mcp` の 2 つ |
| 環境変数 | `BUN_OPTIONS` に `--no-env-file` |

### クローンして使う

次のコマンドを実行します。更新は、リポジトリのフォルダーで `git pull` と `bun install` を実行します。

```bash
# リポジトリをクローン
git clone https://github.com/1llum1n4t1s/KG.note-mcp.git
cd KG.note-mcp

# 依存関係のインストール
bun install

# プレビュー用のブラウザのインストール
bun x playwright-core install chromium
```

最後のコマンドが入れる Chromium は、プレビューの表示と、PC に Chrome が無いときのログインに使います。Chrome が入っていれば、ログインと記事の操作だけなら無くても動きます。

## 設定

クローンして使うときは、MCPクライアントの設定ファイルに以下を追加します。`/path/to/KG.note-mcp` は、クローンしたリポジトリの絶対パスに置き換えてください。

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

この例は、多くのクライアントに共通です。設定ファイルの場所と、この例との違いは、下の「MCPクライアント別の設定ファイル」の表に示します。

`--no-env-file` は省かないでください。Bun は起動したフォルダーの `.env` を自動で読むため、省くと、MCPクライアントが開いているプロジェクトの `.env` でサーバーの設定が変わることがあります。サーバーの環境変数は、クライアントの設定の `env` に書きます。

`bun` が見つからずに起動できないときは、`command` に `bun` の絶対パス（macOS・Linux は `which bun`、Windows は `where.exe bun` で分かる）を書きます。デスクトップアプリは、ターミナルと違う `PATH` で起動することがあるためです。

### MCPクライアント別の設定ファイル

| クライアント | 設定ファイル | 共通の例との違い |
|-------------|-------------|-----------------|
| Claude Code | `~/.claude.json`（グローバル）または `.mcp.json`（プロジェクト） | なし |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) | なし |
| | `%APPDATA%\Claude\claude_desktop_config.json` (Windows) | |
| | `~/.config/Claude/claude_desktop_config.json` (Linux) | |
| VS Code (Copilot) | `~/.copilot/mcp-config.json` または `.mcp.json` | `type` と `tools` を足す（下の例） |
| VS Code (Cline) | Cline の画面から開く設定ファイル | なし |
| Grok Build（旧 Cursor） | `~/.cursor/mcp.json`（全体）または `.cursor/mcp.json`（プロジェクト） | `"type": "stdio"` を足す |
| Devin Desktop（旧 Windsurf） | `~/.config/devin/mcp_config.json`（ユーザー。Windows では `%APPDATA%\devin\mcp_config.json`）または `.devin/mcp_config.json`（プロジェクト） | なし |
| Codex CLI | `~/.codex/config.toml`（ユーザー）または `.codex/config.toml`（信頼済みのプロジェクト） | TOML で書く（下の例） |
| Gemini CLI | `~/.gemini/settings.json`（ユーザー）または `.gemini/settings.json`（プロジェクト） | なし |
| Antigravity CLI | `~/.gemini/config/mcp_config.json`（全体）または `.agents/mcp_config.json`（ワークスペース） | `timeoutSeconds` を足す（下の例） |

- Claude Desktop の設定ファイルは、設定の「Developer」にある「Edit Config」で開きます。
- Cline の設定ファイルは、MCP Servers のアイコンから「Configure」タブの「Configure MCP Servers」を選んで開きます。
- Cursor は 2026 年 11 月に Grok Build へ名前が変わりました。設定ファイルの場所には `.cursor` が残っています。
- Windsurf は 2026 年 6 月に Devin Desktop へ名前が変わりました。
- Gemini CLI は、Gemini Code Assist Standard・Enterprise などの利用者向けです。無料の個人利用と Google AI Pro・Ultra での提供は、2026 年 6 月 18 日に Antigravity CLI へ移りました。詳細は [Gemini CLI の README](https://github.com/google-gemini/gemini-cli#readme)を参照してください。

### VS Code (Copilot)

`~/.copilot/mcp-config.json`（環境変数 `COPILOT_HOME` を設定しているときは `$COPILOT_HOME/mcp-config.json`）またはワークスペース直下の `.mcp.json` に追加：

```json
{
  "mcpServers": {
    "note-mcp": {
      "type": "stdio",
      "command": "bun",
      "args": ["--no-env-file", "/path/to/KG.note-mcp/src/main.ts"],
      "tools": ["*"]
    }
  }
}
```

`.vscode/mcp.json`（キーは `servers`）は、非推奨になった Local harness 用の形式です。詳細は [VS Code の公式文書](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)を参照してください。

### Codex CLI

`~/.codex/config.toml` または、信頼済みのプロジェクトの `.codex/config.toml` に追加：

```toml
[mcp_servers.note-mcp]
command = "bun"
args = ["--no-env-file", "/path/to/KG.note-mcp/src/main.ts"]
tool_timeout_sec = 360
```

`tool_timeout_sec` は、ツールの実行時間の上限（秒）です。Codex の既定値は 60 秒ですが、`note_login` は手動のログインを最長 300 秒（既定値）待つため、それより長くしています。詳細は [Codex の公式文書](https://learn.chatgpt.com/docs/extend/mcp)を参照してください。

### Antigravity CLI

`~/.gemini/config/mcp_config.json` またはワークスペースの `.agents/mcp_config.json` に追加：

```json
{
  "mcpServers": {
    "note-mcp": {
      "command": "bun",
      "args": ["--no-env-file", "/path/to/KG.note-mcp/src/main.ts"],
      "timeoutSeconds": 360
    }
  }
}
```

`timeoutSeconds` は、サーバーへの接続とツールの実行の両方に適用される上限（秒）です。既定値は接続が 300 秒、ツールの実行が 180 秒です。Codex CLI の例と同じ理由で、`note_login` が待つ時間より長くしています。詳細は [Antigravity の公式文書](https://antigravity.google/docs/mcp)を、Gemini CLI からの移行は[移行の案内](https://antigravity.google/docs/cli/gcli-migration)を参照してください。

## 最初のログイン

note-mcpを使用するには、まずnote.comにログインする必要があります。

```
note.comにログインしてください
```

ブラウザが起動し、note.comのログインページが表示されます。手動でログインを完了すると、セッション情報がOSのセキュアストレージに保存されます。

認証状態は、以下のように依頼すると確認できます：

```
認証状態を確認してください
```

詳細は[認証ガイド](guide/authentication.md)を参照してください。

## 最初の記事を作成

ログイン後、以下のように依頼すると記事の下書きを作成できます：

```
以下の内容でnote.comに下書きを作成してください:

タイトル: AIと記事を書く
本文:
# はじめに
AIアシスタントと一緒に記事を書いてみましょう。

## Markdownの活用
note-mcpはMarkdown形式をサポートしています。
- リスト
- **太字**
- ~~取り消し線~~

すべて自動的にnote.com形式に変換されます。
```

下書きが作成されると、記事IDと記事キーが表示されます。

## 次のステップ

- [認証ガイド](guide/authentication.md) - 認証フローの詳細
- [記事操作ガイド](guide/articles.md) - 記事の作成・編集・公開
- [画像ガイド](guide/images.md) - 画像のアップロード
- [APIリファレンス](api/reference.md) - 全MCPツールの詳細
