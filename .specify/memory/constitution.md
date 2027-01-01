<!--
Sync Impact Report
===================
Version Change: 1.1.0 → 2.0.0
Reason: The project moved from Python to TypeScript and Bun. MAJOR: Articles 9 and 10 are redefined for TypeScript.

Modified Sections:
- Article 1: the example of a test file name
- Article 3: the input is validated with zod schemas, not Pydantic models
- Article 5: the commands of the quality checks (Biome, tsc, ast-grep)
- Article 6: the example
- Article 9: Python Type Safety Mandate → TypeScript Type Safety Mandate
- Article 10: Python Docstring Standards → TSDoc Standards
- Compliance Review: the names of Articles 9 and 10

Updated Files:
- CLAUDE.md
- AGENTS.md
- .claude/skills/code-quality-gate/SKILL.md
- .claude/skills/constitution-checker/SKILL.md
- .claude/skills/mcp-development/SKILL.md
- .claude/skills/tdd-workflow/SKILL.md
- .github/workflows/dependency-validation.yml
-->

# note-mcp Constitution

## Core Principles

### Article 1: Test-First Imperative

**これは非交渉的である**: すべての実装は厳密なTDD（テスト駆動開発）に従わなければならない（MUST）。

**実装コードを書く前に**:
1. ユニットテストを作成しなければならない（MUST）
2. テストをユーザーに承認してもらわなければならない（MUST）
3. テストが失敗する（Redフェーズ）ことを確認しなければならない（MUST）

**テスト構成の原則**:
1. テストコードは機能毎に作成しなければならない（MUST）
2. 1つの機能に対して1つのテストファイルを対応させなければならない（MUST）
3. テストファイル名は対象機能を明確に反映させなければならない（MUST）
   - 例: `session.test.ts` ← `session.ts`
4. 機能が複雑な場合は、サブ機能毎に `describe` で分離すべきである（SHOULD）

**理由**: AIによる「動くけど正しくない」コード生成を防ぐ

### Article 2: Documentation Integrity

**これは非交渉的である**: すべての実装は、ドキュメント仕様との完全な整合性を保たなければならない（MUST）。

**必須要件**:
1. 実装前の仕様確認を必ず実施しなければならない（MUST）
2. ドキュメント変更時はユーザー承認を取得しなければならない（MUST）
3. ドキュメント更新完了後に実装着手しなければならない（MUST）
4. 仕様が曖昧な場合は実装を停止し、明確化を要求しなければならない（MUST）

**仕様の所在**: 仕様とは、`docs/` の文書と、対象の issue の本文・コメントを指す。

**実施プロトコル**:
- **仕様曖昧性検出**: 複数解釈可能な記述を特定し報告する
- **仕様確認チェックリスト**: 実装前に仕様書の該当セクションを必ず確認する

**理由**: AIによる仕様誤認識・独自解釈を防ぎ、意図した通りの実装を保証

### Article 3: MCP Protocol Compliance

すべてのMCPサーバー実装は、Model Context Protocol仕様に準拠しなければならない（MUST）。

**必須要件**:
1. MCPツールは明確なスキーマ定義を持たなければならない（MUST）
2. 入力パラメータはzodスキーマで検証しなければならない（MUST）
3. エラーレスポンスは適切なMCPエラー形式で返さなければならない（MUST）
4. 認証状態はセッション管理で適切に維持しなければならない（MUST）

**Playwrightブラウザ管理**:
- ブラウザインスタンスは適切にライフサイクル管理しなければならない（MUST）
- 作業ウィンドウの再利用を優先すべきである（SHOULD）
- セッション情報はOSのセキュアストレージに保存しなければならない（MUST）

**理由**: MCPプロトコル準拠により、Claude等のAIアシスタントとの安定した連携を保証

### Article 4: Simplicity

**最小プロジェクト構造**:
- 初期実装では最大3プロジェクトまでとしなければならない（MUST）
- 追加プロジェクトには文書化された正当な理由が必要である（MUST）

**フレームワーク信頼の原則**:
- フレームワークの機能を直接使用しなければならない（MUST）
- 不必要なラッパーを作成してはならない（MUST NOT）

**理由**: 過剰設計と不必要な複雑さを防ぐ。「車輪の再発明」を回避し、標準的なパターンを活用

## Quality Assurance & Constraints

### Article 5: Code Quality Standards

**これは非交渉的である**: すべてのコードは、品質基準に完全に準拠しなければならない（MUST）。
いかなる理由があっても品質基準の例外化を認めない。

**必須要件**:
- 品質基準の完全遵守が必要である（MUST）
- コミット前の品質チェックが必須である（MUST）
- 時間制約、進捗圧力、緊急性を理由とした品質妥協は禁止である（MUST NOT）
- リンター、フォーマッター、型チェッカーの全エラーを解消しなければならない（MUST）

**実施プロトコル**:
- **コミット前**: `bun run check`（Biome、tsc、ast-grep）を実行する
- **CI/CD**: すべての品質チェック（Biome、tsc、ast-grep）をパイプラインで自動実行する
- **品質基準違反時**: 作業を完全停止し、修正完了まで次工程に進まない

**理由**: 技術的負債の蓄積を防ぎ、長期的な保守性とコード品質を保証

### Article 6: Data Accuracy Mandate

**これは非交渉的である**: すべてのデータは、明示的なソースから取得しなければならない（MUST）。
推測、フォールバック、ハードコードは一切認めない。

**必須要件**:

1. **一次データの推測禁止**
   - マジックナンバーや固定文字列の直接埋め込みを禁止する（MUST NOT）
   - 環境依存値の埋め込みを禁止する（MUST NOT）
   - 認証情報・APIキーのコード内保存を禁止する（MUST NOT）

2. **暗黙的フォールバック禁止**
   - データ取得失敗時の自動デフォルト値割り当てを禁止する（MUST NOT）
   - エラーを隠蔽する自動補完を禁止する（MUST NOT）
   - 推測に基づく値の生成を禁止する（MUST NOT）

3. **設定値ハードコード禁止**
   - すべての固定値は名前付き定数として定義しなければならない（MUST）
   - 設定値は専用の設定モジュールで一元管理しなければならない（MUST）
   - 環境固有値は環境変数または設定ファイルで管理しなければならない（MUST）

**実装例**:

```typescript
// 悪い例（禁止）
await fetch(url, { signal: AbortSignal.timeout(30_000) }); // ハードコードされた値
const title = article.title ?? "default"; // 暗黙的フォールバック

// 良い例（推奨）
const DEFAULT_TIMEOUT_MS = 30_000; // 名前付き定数
await fetch(url, { signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) });
if (article.title === undefined) throw new Error("Required data is missing: title"); // 明示的エラー処理
```

**理由**: データの正確性とトレーサビリティを保証し、潜在的なバグを防ぐ

### Article 7: DRY Principle

**これは非交渉的である**: すべての実装において、コードの重複を避けなければならない（MUST）。
Don't Repeat Yourself - 同じ知識を複数の場所で表現してはならない（MUST NOT）。

**必須要件**:

1. **実装前の事前調査必須**
   - 既存の実装を必ず検索・確認しなければならない（MUST）（Glob, Grepツールの活用）
   - 類似機能の存在を確認しなければならない（MUST）
   - 再利用可能なコンポーネントを特定しなければならない（MUST）

2. **共通パターンの認識必須**
   - 3回以上の繰り返しパターンを抽出しなければならない（MUST）
   - 同一ロジックの関数化・モジュール化を行わなければならない（MUST）
   - 設定駆動アプローチを検討すべきである（SHOULD）

3. **重複検出時の強制停止**
   - 重複実装を検出した場合は作業を停止しなければならない（MUST）
   - 既存実装の拡張可能性を評価しなければならない（MUST）
   - リファクタリング計画を立案し、ユーザー承認を取得しなければならない（MUST）

**理由**: コードの保守性を向上させ、バグの混入リスクを低減

### Article 8: Refactoring Policy

既存のコードに問題がある場合、新しいバージョンを作成するのではなく、
既存のコードを直接修正しなければならない（MUST）。

**必須要件**:

1. **既存クラス修正優先**
   - V2、V3などのバージョン付きクラス作成を禁止する（MUST NOT）
   - 既存クラスの直接修正を優先しなければならない（MUST）
   - 後方互換性よりも設計の正しさを優先しなければならない（MUST）

2. **破壊的変更の推奨条件**
   - アーキテクチャが改善される場合（SHOULD）
   - 技術的負債を解消できる場合（SHOULD）
   - 長期的な保守性が向上する場合（SHOULD）
   - コードの一貫性が保たれる場合（SHOULD）

3. **リファクタリング前チェックリスト**
   - 影響範囲を特定しなければならない（MUST）（依存関係の分析）
   - テストカバレッジを確認しなければならない（MUST）（既存テストの実行）
   - 段階的移行計画を立案すべきである（SHOULD）（必要な場合）
   - ドキュメントの更新計画を立案しなければならない（MUST）

**理由**: 技術的負債の蓄積を防ぎ、コードベースの一貫性と品質を維持

## Project Standards

### Article 9: TypeScript Type Safety Mandate

**これは非交渉的である**: すべてのTypeScriptコードは、包括的な型注釈と静的型チェックを必須とする（MUST）。
型安全性を犠牲にしたコードは一切許可しない。

**必須要件**:

1. **型注釈の強制**
   - すべての関数・メソッドの引数に型注釈を付与しなければならない（MUST）
   - すべての関数・メソッドの戻り値に型注釈を付与しなければならない（MUST）
   - クラスのフィールドに、初期値から型が決まらない限り型注釈を付与しなければならない（MUST）
   - モジュールの変数に、初期値から型が決まらない限り型注釈を付与しなければならない（MUST）

2. **tsc静的型チェック必須**
   - すべてのTypeScriptファイルで`tsc --noEmit`（`strict`）による型チェックを実行しなければならない（MUST）
   - 型チェックエラーが存在する状態でのコミットを禁止する（MUST NOT）
   - `@ts-ignore`・`@ts-expect-error`・`biome-ignore`コメントの使用を最小限に抑えなければならない（MUST）

3. **型注釈品質基準**
   - `any`型と非nullアサーション（`!`）の使用を避け、具体的な型を指定しなければならない（MUST）
   - 外部から来る値は`unknown`で受け、zodスキーマか型ガードで検証してから使わなければならない（MUST）
   - 型エイリアスと`interface`を適切に使用して複雑な型を簡潔に表現すべきである（SHOULD）

**実装例**:

```typescript
// 良い例（推奨）
import { z } from "zod";

const articleInputSchema = z.object({
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()).optional(),
});

type ArticleInput = z.infer<typeof articleInputSchema>;

/** 下書きを作成し、記事IDを返す */
async function createDraft(input: ArticleInput): Promise<string> {
  // ...
}

// 悪い例（禁止）
function createDraft(input: any) {
  return input;
}
```

**理由**: 静的型チェックによりバグの早期発見、コード可読性向上、リファクタリング安全性を保証

### Article 10: TSDoc Standards

すべてのTypeScriptコードには、TSDoc形式による簡潔なドキュメントを強く推奨する（SHOULD）。
高品質なドキュメントはコード品質と保守性を大幅に向上させる。

**推奨要件**:

1. **TSDoc推奨対象**
   - 公開（`export`）する関数・クラスにTSDocを記述すべきである（SHOULD）
   - 公開するクラスのメソッドと`interface`の項目のうち、名前と型から分からないものにTSDocを記述すべきである（SHOULD）
   - 複雑な非公開の関数（10行以上）にもTSDocを記述すべきである（SHOULD）
   - コードから分からない制約と設計の理由を記述すべきである（SHOULD）

2. **TSDoc形式推奨**
   - `/** ... */`の最初の文に、何をするかを記述すべきである（SHOULD）
   - タグ（`@param`、`@returns`、`@throws`等）は正確なスペルと書式を使用すべきである（SHOULD）
   - 型はTypeScriptの型注釈で示し、TSDocに繰り返すべきではない（SHOULD NOT）

**理由**: 統一されたドキュメント形式により、コードの理解性、保守性を向上

### Article 11: Naming Convention Compliance

**これは非交渉的である**: すべてのブランチ名、コミットメッセージ、ディレクトリ名は、標準化された命名規則に従わなければならない（MUST）。

**参照**: 命名規則の詳細は `.claude/git-conventions.md` で定義される。

**原則**:
- 一貫性: プロジェクト全体で統一された命名を使用する
- 識別性: 名前から目的が明確にわかる
- トレーサビリティ: issueとの関連付けが可能

**理由**: プロジェクトの一貫性と識別性を保証

## Governance

### Amendment Procedure

この憲法の改正は、以下のプロセスに従わなければならない（MUST）:

1. **改正提案**: 文書化された改正案を作成し、変更理由を明記する
2. **影響分析**: 憲法を参照するファイル（`CLAUDE.md`、`.claude/` の文書とスキル）への影響を評価する
3. **承認**: プロジェクトオーナーまたは指定された承認者の承認を取得する
4. **移行計画**: 既存コードへの影響がある場合、段階的移行計画を立案する
5. **バージョン更新**: セマンティックバージョニングに従ってバージョンを更新する

### Versioning Policy

憲法のバージョンは、セマンティックバージョニング（MAJOR.MINOR.PATCH）に従う:

- **MAJOR**: 後方互換性のないガバナンス/原則の削除または再定義
- **MINOR**: 新しい原則/セクションの追加または重要な拡張ガイダンス
- **PATCH**: 明確化、文言修正、誤字修正、非セマンティックな改善

### Compliance Review

すべてのプルリクエストとコードレビューは、この憲法への準拠を検証しなければならない（MUST）。

**必須チェック項目**:
- テストファーストが遵守されているか（Article 1）
- ドキュメントとの整合性が保たれているか（Article 2）
- MCPプロトコルに準拠しているか（Article 3）
- コード品質基準に準拠しているか（Article 5）
- DRY原則に違反していないか（Article 7）
- TypeScript型安全性基準を満たしているか（Article 9）

**推奨チェック項目**:
- TSDoc標準が適用されているか（Article 10）

**複雑性の正当化**: 憲法の原則に違反する複雑性は、明確に正当化されなければならない（MUST）。

**ランタイムガイダンス**: AI開発支援のランタイムガイダンスは、`CLAUDE.md`（プロジェクトルート）で管理される。

### Application Principles

この憲法のすべてのArticleは、以下の原則に基づいて適用される:

1. **非交渉的遵守**: 「これは非交渉的である」と明記されたArticleは、いかなる理由があっても例外を認めない
2. **優先順位**: Articleの番号順ではなく、プロジェクトの目的に応じて適切に適用する
3. **相互補完**: Core PrinciplesとQuality Assuranceは、相互に補完し合う関係にある
4. **継続的改善**: この憲法自体も、プロジェクトの成長に合わせて進化させる

---

**Version**: 2.0.0 | **Ratified**: 2025-12-20 | **Last Amended**: 2027-01-01
