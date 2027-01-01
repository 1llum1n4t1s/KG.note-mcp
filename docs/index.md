# note-mcp ドキュメント

note.com記事管理用MCPサーバーのドキュメントです。

## 概要

note-mcpは、AIアシスタント（Claude Code、Claude Desktop、Antigravity CLI等）からnote.comの記事を直接作成・編集・公開するためのMCPサーバーです。

### 主な機能

- 記事の作成・取得・更新・公開・一覧取得
- 下書きの削除
- 画像のアップロード・挿入
- ファイルの添付
- プレビューの表示・HTMLの取得
- セキュアな認証管理
- 数式・目次・埋め込み・テキスト配置の記法のサポート
- API調査ツール（Investigatorモード）

## ドキュメント

### ガイド

- [クイックスタート](quickstart.md): インストール、MCPクライアントの設定、最初の記事
- [認証](guide/authentication.md)
- [記事操作](guide/articles.md)
- [画像](guide/images.md)
- [ファイルの添付](guide/attachments.md)
- [ブラウザ](guide/browser.md)
- [HTTPで起動する](guide/http.md)

### リファレンス

- [MCPツール](api/reference.md)
- [Investigatorツール](api/investigator.md)

### 機能詳細

- [数式](features/math.md)
- [目次](features/toc.md)
- [埋め込み](features/embed.md)
- [リンク](features/link.md)
- [テキスト配置](features/text-align.md)

### 開発者向け

- [アーキテクチャ](development/architecture.md)
- [テスト](development/testing.md)
- [トラブルシューティング](development/troubleshooting.md)
- [開発への参加](development/contributing.md)

## クイックスタート

### インストール

クローンせずに GitHub の最新版を直接使う方法は、[クイックスタートガイド](quickstart.md#最新版を直接使う)にあります。ここでは、クローンして使う方法を示します。

```bash
git clone https://github.com/1llum1n4t1s/KG.note-mcp.git
cd KG.note-mcp
bun install

# プレビューと、Chrome の無い PC でのログインに使うブラウザ
bun x playwright-core install chromium
```

### MCPクライアントの設定

MCPクライアントの設定ファイルに以下を追加します。`/path/to/KG.note-mcp` は、クローンしたリポジトリの絶対パスに置き換えます。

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

クライアントごとの設定ファイルの場所と書き方の違いは、[クイックスタートガイド](quickstart.md)を参照してください。

### 最初の記事を作成

```
1. note_login でログイン
2. note_create_draft でタイトルと本文を指定して下書き作成
3. note_publish_article で公開
```

詳細は[クイックスタートガイド](quickstart.md)を参照してください。

## リンク

- [GitHub リポジトリ](https://github.com/1llum1n4t1s/KG.note-mcp)
- [派生元の drillan/note-mcp（Python）](https://github.com/drillan/note-mcp)
- [note.com](https://note.com/)
