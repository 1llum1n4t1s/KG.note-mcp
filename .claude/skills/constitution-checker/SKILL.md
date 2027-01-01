---
name: constitution-checker
description: プロジェクト憲法への準拠を検証します。実装完了時やPR作成時に全Articleをチェックし、違反がないことを確認します。
allowed-tools: Read Glob Grep Bash
---

# Constitution Checker スキル

このスキルは、`.specify/memory/constitution.md` で定義されたプロジェクト憲法への準拠を検証します。

## 起動条件

以下の状況で起動します：

1. **実装完了時**: 機能実装が完了し、コミット前にチェックが必要な場合
2. **PR作成前**: プルリクエストを作成する前の最終チェック
3. **コードレビュー時**: 他者のコードをレビューする際
4. **明示的な依頼**: ユーザーが憲法準拠チェックを依頼した場合

## チェック項目

### 非交渉的原則（例外なし）

#### Article 1: Test-First Imperative

- [ ] テストファイルが実装ファイルより先に作成されているか
- [ ] テストファイルと実装ファイルが対応しているか（`src/auth/session.ts` と `tests/unit/session.test.ts` など）
- [ ] テストが失敗状態（Red）から開始されているか

#### Article 5: Code Quality Standards

- [ ] Biome（lint と整形）がエラーなしで通過するか
- [ ] tsc がエラーなしで通過するか
- [ ] ast-grep の規則と、その検査が通過するか

```bash
# 品質チェックの実行
bun run check
```

#### Article 6: Data Accuracy Mandate

- [ ] マジックナンバーが直接埋め込まれていないか
- [ ] ハードコードされた文字列がないか
- [ ] 暗黙的なフォールバック（`?? "default"` 等）がないか

```bash
# ハードコード・既定値の検出（ヒューリスティック）
rg -n '\b(30|60|100)(_?000)?\b' -g '*.ts' src/
rg -n '(\?\?|\|\|) ["0-9]' -g '*.ts' src/
```

note.com の応答を読む場所の `?? 既定値` は、ast-grep の `no-default-get-ts` が止めます。

#### Article 7: DRY Principle

- [ ] 同一ロジックが複数箇所に存在しないか
- [ ] 類似コードが3回以上繰り返されていないか

#### Article 9: TypeScript Type Safety Mandate

- [ ] すべての関数の引数と戻り値に型注釈があるか
- [ ] `any`・非 null アサーション（`!`）を使っていないか（Biome が止める）
- [ ] `@ts-ignore`・`@ts-expect-error`・`biome-ignore` を足していないか

```bash
# 型・lint の検査の抑止を検出
rg -n '@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore' -g '*.ts' src/ tests/
```

#### Article 11: Naming Convention Compliance

- [ ] ブランチ名、コミットメッセージ、worktree のディレクトリ名が `.claude/git-conventions.md` に従っているか

### 推奨チェック項目

#### Article 2: Documentation Integrity

- [ ] 実装が仕様と一致しているか
- [ ] ドキュメントが最新の状態か

#### Article 3: MCP Protocol Compliance

- [ ] MCPツールにスキーマ定義があるか
- [ ] 入力がzodスキーマで検証されているか
- [ ] エラーレスポンスが適切な形式か

#### Article 10: TSDoc Standards

- [ ] 公開する関数とクラスにTSDocがあるか
- [ ] コードから分からない制約と理由を書いているか

## 実行プロセス

### 1. 自動チェック実行

```bash
# 全品質チェック
bun run check

# テスト実行（e2e を除く）
bun run test
```

### 2. 手動チェック項目の確認

自動化できない項目を目視確認：
- コードの重複
- 仕様との整合性
- 適切な抽象化

### 3. レポート生成

チェック結果を以下の形式で報告：

```
## Constitution Compliance Report

### 非交渉的原則
- [✓] Article 1: Test-First Imperative
- [✓] Article 5: Code Quality Standards
- [✓] Article 6: Data Accuracy Mandate
- [✓] Article 7: DRY Principle
- [✓] Article 9: TypeScript Type Safety Mandate
- [✓] Article 11: Naming Convention Compliance

### 推奨項目
- [✓] Article 2: Documentation Integrity
- [✓] Article 3: MCP Protocol Compliance
- [✓] Article 10: TSDoc Standards

### 総合判定: PASS / FAIL
```

## 違反検出時の対応

1. **作業を停止**: 違反が解消されるまで次工程に進まない
2. **違反内容を報告**: 具体的な違反箇所と修正方法を提示
3. **修正を支援**: 必要に応じて修正コードを提案
4. **再チェック**: 修正後に再度チェックを実行

## 注意事項

- 非交渉的原則（Article 1, 5, 6, 7, 9, 11）は例外なく遵守が必要
- 時間制約、緊急性を理由とした例外は認められない
- すべてのチェック項目がPASSするまでコミット・PRは行わない
