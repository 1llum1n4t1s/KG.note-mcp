# トラブルシューティング

note-mcpで発生する可能性のある問題と解決方法を説明します。

ツールの失敗は、`isError: true` の結果として返ります。「症状」に書いた文言は、その結果のテキストに入ります。詳細は[MCPツールリファレンス](../api/reference.md)の「エラーレスポンス」にあります。

## 認証関連

### セッションが無効です

**症状**:
```
セッションが無効です。note_loginでログインしてください。
```

**原因**:
- セッション情報が保存されていない
- 保存済みのセッションの有効期限（`expires_at`）が切れている。`note_login` が保存するセッションには有効期限が入らないので、note.com が Cookie を受け付けなくなったときは、この文言ではなく `エラー [not_authenticated]: …` になる

**解決方法**:
```
note_loginを実行してください
```

### 保存済みのセッションが壊れている

**症状**:
```
エラー [session_corrupted]: 保存済みのセッションが壊れています（...）: ...。note_logoutで削除してから、note_loginでログインし直してください。
```

**原因**:
- セッションファイルやキーリングの値が壊れている、または読めない

**解決方法**:
```
note_logoutを実行してから、note_loginを実行してください
```

### ログインがタイムアウトする

**症状**:
```
Error calling tool 'note_login': Login not completed within 300 seconds
```

**原因**:
- 5分以内にログイン操作が完了しなかった

**解決方法**:
```
# タイムアウトを延長してログイン
note_login(timeout=600)
```

### ログイン後にユーザー情報を取得できない

**症状**:
```
エラー [not_authenticated]: ユーザー情報の取得に失敗しました: ユーザーが見つかりません
エラー [api_error]: ユーザー情報の取得に失敗しました（HTTP 500）
```

**原因**:
- `not_authenticated`: ログインの後に読み取った cookie を、note.com がログインしていないものとして扱った。手動ログインの途中と、保存済みのセッションが受け付けられないときは、このエラーにせずログインを待つ
- `api_error`: note.com がエラーを返した
- `api_error`: note.com のユーザー情報の API（`GET /api/v1/current_user`）の応答が変わった（メッセージに「応答が想定と違います」と項目名が出る）

**解決方法**:
```
note_loginをもう一度実行し、ブラウザでログインを最後まで済ませてください
```

それでも同じエラーになり、メッセージに「応答が想定と違います」と出る場合は、note.com 側の変更です。下記「note.com の応答が想定と違う」を参照してください。

## ブラウザ関連

### ブラウザが起動しない

**症状**:
```
Playwright の Chromium が入っていません。次のコマンドで入れてください: bun x playwright-core install chromium
```

**原因**:
- Playwright の Chromium が入っていない。プレビューと Investigator は、PC に Chrome があってもこの Chromium を使う

**解決方法**（リポジトリのフォルダーで実行）:
```bash
bun x playwright-core install chromium
```

Linux環境では追加の依存ライブラリが必要な場合があります：

```bash
bun x playwright-core install-deps chromium
```

### タイムアウトエラー

**症状**:
```
Error calling tool 'note_show_preview': Preview page load timed out: https://note.com/preview/n1234567890ab
```

**原因**:
- ネットワーク遅延
- ページの読み込みが遅い

**解決方法**:
- 安定したネットワーク環境で再試行
- 再度同じ操作を実行

### Headlessモードで問題が発生する

**症状**:
- プレビュー表示が期待どおりに動かない

**原因**:
- headlessモードとheadedモードで動作が異なる場合がある。プレビュー表示は既定で headless で動く（ログインは常に headed）

**解決方法**:
```bash
# MCPサーバーを起動する前に設定し、headedモードに切り替える
export NOTE_MCP_TEST_HEADLESS=false
```

## API関連

### 記事の取得に失敗

**症状**:
```
エラー [article_not_found]: Resource not found.
```

**原因**:
- 記事キーが間違っている
- 記事が削除された
- アクセス権限がない

**解決方法**:
```
# 記事一覧で正しいキーを確認
note_list_articles(status="all")
```

### note.com の応答が想定と違う

**症状**:
```
エラー [api_error]: 記事の取得の応答が想定と違います（note.com の仕様が変わった可能性があります）: data.key: Invalid input: expected string, received undefined
```

**原因**:
- note.com の API の応答の形が変わった。`data.key` の部分が、欠けた・型の違う項目のパス

**解決方法**:
- 利用者の操作では直りません。[問題の報告](#問題の報告)の手順で、メッセージ全体を添えて報告してください
- 開発者は、開発用アカウントで応答を記録し直し、`src/api/responses.ts` のスキーマと `tests/fixtures/note_responses/` を合わせます（[アーキテクチャ](architecture.md)の「応答の検証（契約層）」）

### 画像アップロードに失敗

**症状**:
```
エラー [invalid_input]: File not found: /path/to/image.jpg
```

**原因**:
- ファイルパスが間違っている
- ファイルが存在しない

**解決方法**:
- 絶対パスを使用
- ファイルの存在を確認

**症状**:
```
エラー [invalid_input]: Invalid file format: .bmp. Allowed formats: .gif, .jpeg, .jpg, .png
```

**原因**:
- サポートされていない画像形式

**解決方法**:
- JPEG、PNG、GIF形式に変換

**症状**:
```
エラー [invalid_input]: File size (15000000 bytes) exceeds maximum allowed size (10485760 bytes)
```

**原因**:
- ファイルサイズが10MBを超えている

**解決方法**:
- 画像を圧縮して10MB以下にする

## 環境関連

### keyringエラー

**症状**:
```
Failed to load session from keyring: …
```

**原因**:
- OSのキーリングを使えない。Linux では、libsecret が入っていないか、キーリング（Secret Service）が動いていない

**解決方法**:

エラーの `Setup instructions:` の手順に従ってください（[認証](../guide/authentication.md#linuxでの設定)）。画面のないサーバーなど、キーリングを用意できない環境では、セッションをファイルに保存します。

```bash
# ファイルベースセッションを使用
export USE_FILE_SESSION=1
```

セッションファイルは `NOTE_MCP_DATA_DIR` のディレクトリ（未設定か空なら `~/.note-mcp`）に保存されます。

### Investigatorモードが有効にならない

**症状**:
- investigator_* ツールが表示されない

**原因**:
- 環境変数が設定されていない

**解決方法**:
```bash
export INVESTIGATOR_MODE=1
```

### Investigatorモードのサーバーが起動しない

**症状**:
```
CaptureError: investigator はキーリングのセッションを読みません（…）。ファイルのセッションの置き場所を指定してください。未設定: …
```

**原因**:
- `USE_FILE_SESSION=1` と、空でない `NOTE_MCP_DATA_DIR` がそろっていない（Investigatorモードは本番のセッションとの取り違えを防ぐため、キーリングを読まない）

**解決方法**:
```bash
export USE_FILE_SESSION=1
export NOTE_MCP_DATA_DIR=<開発用のデータディレクトリ>
```

詳細は[Investigatorツールリファレンス](../api/investigator.md)の「手元で動かす」を参照してください。

### キャプチャを開始できない（APP_DATA_DIR）

**症状**:
```
Error: Failed to start capture session: APP_DATA_DIR が設定されていません。…
```

**原因**:
- キャプチャの保存先を決める環境変数 `APP_DATA_DIR` が設定されていない、または空

**解決方法**:
```bash
export APP_DATA_DIR=/path/to/captures
```

## ログの確認

ログは標準エラー出力に、警告とエラーだけが出ます。レベルや出力先を変える設定はありません。ファイルに残すときは、標準エラー出力をリダイレクトしてください。MCP クライアントから起動したサーバーのログは、クライアントが保存していることがあります。

ログには、パスワード・cookie の値・メールアドレス・URL のクエリを出しません。

開発中に debug と info も見たいときは、`src/logger.ts` の `setLogSink` で出力先を差し替えます。

```typescript
import { setLogSink } from "./src/logger.ts";

setLogSink(({ level, logger, text }) => process.stderr.write(`${level} ${logger}: ${text}\n`));
```

## 問題の報告

解決できない問題がある場合は、GitHubのIssueで報告してください：

1. 発生した問題の説明
2. 再現手順
3. エラーメッセージ（全文）
4. 環境情報（OS、Bun のバージョン）
