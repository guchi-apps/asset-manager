# 自動実行APIの認証

**いつ読むか**: AIDEなど別のアプリから呼ぶ `/api/*` の口を足すとき、呼び出し元の値を足す・止めるとき。

判定は `lib/automation-auth.ts` の `isAutomationAuthorizedShared(authorization, scope, route)` に集約している。
口は自分の操作（`scope`）を指定し、その操作を許可した値だけが通る。

| 共有トークン（issue-deck） | 利用元 | 通る操作 |
|---|---|---|
| `ASSET_MANAGER_AIDE_READ_SECRET` | AIDE | `read` |
| `ASSET_MANAGER_AIDE_WRITE_SECRET` | AIDE | `write`・`receipt-import` |
| `ASSET_MANAGER_CAR_CARE_IMPORT_SECRET` | car-care | `receipt-import`（`POST /api/receipts/import`）だけ |

- 共有トークンだけを読み、環境変数へは倒さない。未登録なら何も通らない
- 従来の値（`ASSET_MANAGER_ZAIM_SYNC_SECRET`・環境変数 `ZAIM_SYNC_SECRET`）は受け付けない（#2163）
- ローカルで口を叩くときは、環境変数 `AUTOMATION_DEV_SECRET` に任意の値を入れて開発サーバーを起動する
  （`docs/finance-api.md` の手順）。全操作で通るが、`NODE_ENV=development` 以外では読まない
- issue-deckの利用元ごとの鍵には、上の3つだけでなく、このアプリが読む共有トークン名をすべて登録する。
  一覧は `.github/secrets-manifest.tsv` の `SHARED_TOKEN_API_SECRET` のコメント（正は `lib/shared-token.ts` の `SHARED_TOKEN_NAMES`）

口を足したら `lib/automation-auth-routes.test.ts` の表へ足す（載っていないと失敗する）。

給与の下書き（`/api/salaries/agent/*`）・`/api/aide-data/*`・`/api/ai-usage` は、それぞれ専用の値で判定する。
