# LLMの提供元・モデルの足し方（Issue #1715）

LLMを呼ぶ箇所は、提供元を知らない共通の入口 `lib/llm/client.ts` を通る。呼び出し側が指定するのは
**用途**だけで、モデルと提供元は一覧から決まる。

| ファイル | 持つもの |
|---|---|
| `lib/llm/models.ts` | 提供元・モデル（ID・表示名・単価）・用途（既定モデルと上書き用の環境変数）の一覧。型・選択肢（`listLlmModels`）・費用の見積もり（`estimateLlmCostUsd`）はここから導く |
| `lib/llm/types.ts` | 提供元に依らない入力・出力・エラーと、提供元の実装が満たす型（`GenerateAdapter`・`ChoiceAdapter`） |
| `lib/llm/client.ts` | 入口（`generateStructured`・`chooseOne`・`isLlmConfigured`・`llmCredentialName`）と使用量の記録 |
| `lib/llm/providers/<提供元>.ts` | その提供元の通信。呼び出し側から直接 import しない |

呼び方は2種類（`LlmCapability`）。

- `generate`: 文章を JSON Schema で構造化して返す（レシート解析・配分アドバイス・分類ルールの提案）。いまは Anthropic API
- `choice`: 渡した選択肢から1つ選ぶ（家計簿の明細・定期払いのカテゴリ分類）。いまは TypeSafe System One（Jev）

| 用途 | 呼び方 | 既定モデル | 上書き |
|---|---|---|---|
| `receipt` | generate | `claude-opus-5-6` | `ANTHROPIC_RECEIPT_MODEL` |
| `advice`（ライフプランの見積もりも使う） | generate | `claude-opus-5-6` | `ANTHROPIC_ADVICE_MODEL` |
| `rule-suggest` | generate | `claude-opus-5-6` | `ANTHROPIC_RULE_SUGGEST_MODEL` |
| `classify` | choice | `jev-latest` | なし |

## モデルを足す

1. `lib/llm/models.ts` の `LLM_MODELS` に1件足す（`provider`・`capability`・`label`・`price`）。単価は100万トークンあたりの
   米ドルで、提供元の公開値を確かめて書く。分からなければ `null`（0円にしない）
2. 既定にするなら、`LLM_PURPOSES` の `defaultModel` を差し替える。呼び方の合わないモデルは型エラーになる
3. 思考の深さを指定するモデルは `effort` も書く（Claude Opus 5.6 は思考を止められず `effort` で調整する）。
   無いモデルには送らない

環境変数の上書きは、一覧にあるモデルならその提供元を使う。**一覧に無いIDは、その用途の既定モデルの提供元へそのまま渡す。**

## 提供元を足す

1. `LLM_PROVIDERS` に1件足す（`label`・`capabilities`・`credentialName`）
2. `lib/llm/providers/<提供元>.ts` に `GenerateAdapter` か `ChoiceAdapter` を実装する
3. `lib/llm/client.ts` の `GENERATE_ADAPTERS` / `CHOICE_ADAPTERS` に登録する（**足すまで型エラーになる**）
4. その提供元のモデルを「モデルを足す」の手順で足す
5. 認証の値を足すときは `.env.local.example`・`.github/secrets-manifest.tsv`・`.github/workflows/deploy.yml` にも足す
   （自動マージ不可の変更）

呼び出し側（`lib/receipt-analysis.ts` など）は直さない。

実装で守ること。

- `generate` の失敗は `LlmRequestError`（`network` / `http`）で投げる。利用者向けの文言は呼び出し側が作る。
  HTTPを使わない提供元（CLIの起動など）を足すときは、`LlmRequestFailure` に種類を足し、`describeLlmFailure` にも分岐を書く
- 使用量（`usage`）は返すだけで、記録は入口が行う。`AiUsageTokens` の意味に直して返す
  （`inputTokens` はキャッシュに載らなかった分。`docs/ai-usage.md`）
- **`jsonSchema` は Claude の構造化出力が受け付ける範囲で書いてある**（配列に `maxItems` を付けない、null を許す enum は
  `anyOf`。CLAUDE.md の #397・#1041）。別の提供元が受け付ける範囲は違いうる（全項目の `required` を要求する等）。
  実装側で変換し、**実際のAPIへ1回は投げて確かめる**（単体テストは `fetch` をスタブするので分からない）
- 画像の入力（レシート解析）に対応しないモデルは、`receipt` の既定にできない。この制約は型では表していない
- システムプロンプトと文言は提供元を問わず同じものを渡す

## いま使っていないもの

画面にモデルを選ぶ欄も費用の表示も無い。`listLlmModels` と `estimateLlmCostUsd` は、足すときの正をここに置くために
用意してある。ops-dashboard へ返すのは従来どおりトークン数とモデルIDだけ（`docs/ai-usage.md`）。

画面の文言には「Claude」と書いた箇所が残っている（`components/rebalance/advice-panel.tsx` の説明など。
利用者から見た表示を変えないため）。用途の既定を別の提供元へ移すときは、あわせて見直す。
