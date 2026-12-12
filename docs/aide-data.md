# AIDE向けの目録と取得（`/api/aide-data/*`。#1968）

チャット（Morrow・Claude）から、資産の集計をAIDEの汎用の読み取り道具（`list_data_sources`・`query_data`）で
聞けるようにする口。契約の正本は guchi-apps/aide の `docs/app-data-contract.md`。

| 口 | 中身 |
|---|---|
| `GET /api/aide-data/catalog` | 目録（`lib/aide-data/catalog.ts`） |
| `POST /api/aide-data/query` | 取得（`lib/aide-data/query.ts`。DB読み出しは `repository.ts`） |

- 認証は issue-deck の共有トークン `ASSET_MANAGER_AIDE_DATA_TOKEN` のBearer。環境変数へのフォールバックは無く、
  `ISSUE_DECK_URL`・`SHARED_TOKEN_API_SECRET` が無い環境では `503`
- 返す利用者は `/api/finance/*` と同じ `ZAIM_SYNC_USER_EMAIL` の1人
- **出すのは集計だけ。** 個々の取引の明細・レシート・Zaim連携の設定・運用の記録・利用者のメールやプロフィール・給与は出さない
- 値は画面と同じ関数を通す（`buildInvestmentsSummary`・`buildAllocationRows`・`loadFinanceAccounts`）

## 目録を直すとき

- `prisma/schema.prisma` に `model` を足したら、同じPRで `lib/aide-data/table-exposure.ts` に
  「出す情報名」か「出さない理由」を足す。足さないと `table-exposure.test.ts`（`npm test`）が落ちる
- 返す項目は `catalog.ts` の `fields` と `query.ts` の組み立てを両方直す。キーの一致は `aide-data.test.ts` が固定する
