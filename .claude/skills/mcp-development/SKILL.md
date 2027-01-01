---
name: mcp-development
description: MCPサーバー開発を支援します。プロトコル準拠、zodスキーマ設計、Playwright統合のベストプラクティスを提供します。
allowed-tools: Read Edit Write Glob Grep Bash
---

# MCP Development スキル

このスキルは、**Constitution Article 3: MCP Protocol Compliance** を支援し、MCPサーバー開発のベストプラクティスを提供します。

## 起動条件

以下の状況で起動します：

1. **MCPツール実装時**: 新しいMCPツールを追加する際
2. **スキーマ設計時**: 入出力スキーマを定義する際
3. **Playwright統合時**: ブラウザ自動化を実装する際
4. **セッション管理実装時**: 認証状態を管理する際
5. **エラーハンドリング設計時**: MCPエラーレスポンスを設計する際

## ツールの定義

ツールは `src/tools/` の `add…Tools` の中で、`ToolServer`（`src/tools/tool_server.ts`、`McpServer` の派生）の `addTextTool` に登録します。入力は zod のスキーマで検証され、`describe` の文が引数の説明としてクライアントに届きます。

```typescript
server.addTextTool(
  "note_get_article",
  {
    description: "記事の内容を取得します。",
    inputSchema: { article_id: z.string().describe("取得する記事のキー（例: n1234567890ab）") },
    annotations: READS,
  },
  requireSession(load, async (session, { article_id }) => {
    // 結果の文字列を返す
  }),
);
```

- 整数・真偽値・省略できる引数は `src/tools/arguments.ts` の `integer`・`flag`・`optionalText` を使う。文字列で送るクライアントがあるため
- すべての引数に `describe` で説明を付ける
- `annotations` は `src/tool_annotations.ts` の定数から選ぶ。クライアントは、これを見て呼ぶ前に利用者へ確認するかを決める。記事を消す・上書きするツールは `destructiveHint` が true のものを使う
- ログを標準出力に書かない。stdio では MCP の通信が壊れる。`src/logger.ts` の `getLogger` を使う（標準エラー出力に書く）

## エラーレスポンス

ツールの失敗は、文字列で返さずに `src/errors.ts` の `ToolError` を送出します。`ToolServer` は、その文言を変えずに `isError: true` の結果にします。

`src/decorators.ts` に、ツールを包む関数が 2 つあります。

| 関数 | すること |
|------|---------|
| `requireSession(loadSession, tool)` | セッションが無い・期限切れなら `ToolError` を送出し、あれば最初の引数に渡す |
| `handleApiError(name, tool)` | `NoteAPIError` を `ToolError("エラー [コード]: 説明")` に変え、ログに書く。`addTextTool` が自動で付けるので、ツールの側では書かない |

- 一部だけ失敗した結果（アップロードできなかった画像など）は、通常の結果として返し、失敗した項目を書き足す
- 失敗と通常の結果の区別は、`tests/unit/investigator_mcp_tools.test.ts` のように SDK の `Client` と `InMemoryTransport` で、`isError` と文言を確かめる

## note.com の応答

- 応答は `src/api/responses.ts` のスキーマと `parseResponse` で検証してから読む。必須の項目に既定値を付けない
- 新しいエンドポイントは、開発用アカウントの応答を `tests/fixtures/note_responses/` に記録し、スキーマとテストを先に書く

## Playwright統合

- 記事の操作には使わない。使うのは、ログイン、プレビュー、investigator だけ
- プレビューのページは `BrowserManager.getInstance()`（`src/browser/manager.ts`）から取る。開いているページがあれば、それを使い回す
- ブラウザの起動には同じファイルの `launchChromium` を使う。Chromium が入っていないとき、入れ方をエラーで示す
- 開いたものは `src/utils/cleanup.ts` の `closeAll` で閉じる。後片付けの失敗で、元のエラーを隠さない
- 長い待ちは `AbortSignal` で止められるようにする。保存の途中では止めない

## セッション管理

- 読み書きには `src/auth/session.ts` の `SessionManager` を使う。OS の資格情報ストア（`Bun.secrets`）に保存し、`USE_FILE_SESSION=1` のときだけファイルに保存する
- Cookie と値を、ログとエラーに書かない
- 壊れたセッションは、未ログインと区別してエラーにする

## 実装チェックリスト

### MCPツール作成時

- [ ] zodスキーマで入力を定義
- [ ] `describe` で説明を付与
- [ ] ツール定義に `description` と `annotations` を記載
- [ ] 失敗は `ToolError` を送出（文字列で返さない）

### Playwright統合時

- [ ] 作業ウィンドウを再利用
- [ ] 後片付けを実装
- [ ] エラー時のリカバリを考慮

### セッション管理時

- [ ] OSのセキュアストレージを使用
- [ ] 期限切れ時のエラーメッセージを明確に
- [ ] 再認証フローを提供

## 参考リソース

- MCP Protocol仕様: https://modelcontextprotocol.io/
- zod: https://zod.dev/
- Playwright: https://playwright.dev/docs/intro
- Bun: https://bun.sh/docs

## 注意事項

- note.comの非公式APIを使用するため、仕様変更で動作しなくなる可能性あり
- レート制限を遵守（目安: 10リクエスト/分）
- 自己責任・無保証での公開を前提
