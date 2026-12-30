# 自動実行APIの認証

**いつ読むか**: AIDEなど別のアプリから呼ぶ `/api/*` の口を足すとき、呼び出し元の値を足す・止めるとき。

判定は `lib/automation-auth.ts` の `isAutomationAuthorizedShared(authorization, scope, route)` に集約している。
口は自分の操作（`scope`）を指定し、その操作を許可した値だけが通る。

| 共有トークン（issue-deck） | 利用元 | 通る操作 |
|---|---|---|
| `ASSET_MANAGER_AIDE_READ_SECRET` | AIDE | `read` |
| `ASSET_MANAGER_AIDE_WRITE_SECRET` | AIDE | `write`・`receipt-import` |
| `ASSET_MANAGER_CAR_CARE_IMPORT_SECRET` | car-care | `receipt-import`（`POST /api/receipts/import`）だけ |
| `ASSET_MANAGER_ZAIM_SYNC_SECRET`（env `ZAIM_SYNC_SECRET`） | 切り替え前の呼び出し元 | すべて。切り替え後に受け付けを止める |

- 上3つは共有トークンだけを読み、環境変数へは倒さない。未登録なら何も通らない
- 従来の値で通った呼び出しは `[automation-auth] 従来の値で認証しました: <口>` をログへ残す。
  受け付けを止めるのは、呼び出し元を切り替えてこのログが出なくなったことを確かめてから
- ローカルで口を叩くときは `ZAIM_SYNC_SECRET` を使う（`docs/finance-api.md` の手順）
- issue-deckの利用元ごとの鍵で共有トークンを読む場合は、読める名前に上の4つを登録する

口を足したら `lib/automation-auth-routes.test.ts` の表へ足す（載っていないと失敗する）。

給与の下書き（`/api/salaries/agent/*`）・`/api/aide-data/*`・`/api/ai-usage` は、それぞれ専用の値で判定する。
