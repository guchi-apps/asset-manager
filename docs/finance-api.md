# 金融情報の読み取りAPI（`/api/finance/*`）

Issue #1960。モローのチャットから「口座の残高」「投資資産の増減」「定期払いの支払い割合」「クレジットカードと還元率」を
聞けるようにするための、読み取り専用のAPI。

## 経路

```
モローのチャット ──MCP──▶ AIDE（MCPツール） ──HTTP + Bearer──▶ asset-manager `/api/finance/*`
```

- モローは自分ではデータを持たず、接続先MCP（AIDE）のツールで読む（morrow の `src/lib/mcp/presets.ts`）
- AIDE は既存の `list_subscriptions`・`list_card_withdrawals` と同じ形で asset-manager を呼ぶ
- **全部をまとめて返す1本にはしていない。** 聞かれた内容に必要なものだけをチャットへ渡すため、種類ごとに4本に分けてある
- 口座の残高は**家計簿の値**（初期残高＋取引の積み上げ）。Zaimの残高は AIDE の `get_balances` が別に返す

## 認証

`/api/subscriptions` と同じ。`Authorization: Bearer <ZAIM_SYNC_SECRET>`（共有トークン `ASSET_MANAGER_ZAIM_SYNC_SECRET` を優先）、
対象ユーザーは `ZAIM_SYNC_USER_EMAIL` の1人。実装は `lib/finance-api-auth.ts`。
呼び出し元・操作ごとの値は `docs/automation-auth.md`。

`lib/public-paths.ts` には4本を**1本ずつ**足してある（接頭辞では外さない。#1899）。`/api/finance/` の下に別のルートを足しても
公開にはならないので、外から読ませるなら同じように1本ずつ足す。

## API

金額は円の整数、割合は小数1桁の%（全体が0なら0）。集計は `lib/finance-summary.ts`（純関数）、DB読み出しは `lib/finance-summary-service.ts`。

| パス | 返すもの | クエリ |
|---|---|---|
| `GET /api/finance/accounts` | 非表示を除く口座ごとの金額と用途ごとの合計、ポイント口座の残高（pt） | `purpose`（`INVESTMENT`・`SAVINGS`・`LIVING`・`EMERGENCY`・`CREDIT_CARD`・`LIABILITY`） |
| `GET /api/finance/investments` | 投資資産の評価額・取得原価・評価損益と、損益額の増減（全体・アセット別） | なし |
| `GET /api/finance/subscriptions/breakdown` | 定期払いの月額合計と、支払い方法別・ラベル別・契約別の月額と割合 | `limit`（契約別の件数。既定10・最大50） |
| `GET /api/finance/credit-cards` | カード・基本還元率と、直近の利用額とその割合 | `days`（利用額を数える日数。今日を含む。既定30・最大366） |

### 値の意味

- **口座の金額（`amountJpy`）** は、証券・投資の口座で中身の資産を結び付けていればその評価額（口座タブと同じ
  `resolveAccountValuation`）、それ以外は家計簿の残高。カードの口座はマイナスになる。用途が未設定の口座は種類から決める
  （`suggestPurposeForKind`）。**口座タブと一致しない口座がある。** 口座タブは、上の評価額で出す口座以外にZaimの残高が
  取れていればそれを表示するが、このAPIは家計簿の残高を返す
- **ポイント口座（`pointAccounts`）** は種類が「ポイント」の口座。口座タブと同じく円の `accounts`・`byPurpose` には入れず、
  残高を `points`（pt。自動計算で付与済みの分を含み、付与予定は含まない）で返す。`unit` は `point` か `mile`。`purpose` で絞ったときは空になる。
  Zaim由来のポイント・マイルは含まない
- **投資の増減（`changes`）** は投資資産 ＞ サマリーの「損益 1日前比・7日前比・30日前比」と同じ値。評価額の記録は日次で揃わない
  ため、「1日前」はその日の記録が無ければ直前の記録と比べる（`sincePreviousRecordJpy`）。比べる記録が無ければ `null`
- **投資の内訳（`categories`）** は、非表示・現金扱いのアセットを `id: null` の「その他（非表示・現金）」1行にまとめ、
  評価額と割合はその合計。増減が無くても、評価額があれば行を出す
- **定期払い** は解約済みを除く。ドル建てでレートが取れなかった契約は合計に入れず `unconvertedNames` に名前だけ返す。
  ラベルは1契約に複数付くので、`byLabel` の割合は足すと100%を超えることがある
- **カードの利用額** はカードを紐付けた家計簿の口座から支払った支出（`EXPENSE`）の合計。集計から外した取引と、同じ支払いか
  確認待ち（`MATCH_PENDING`）の取引は数えない。**同じ口座に複数のカードを紐付けていると、口座の利用額をカードごとに分けられない**
  ため、それぞれに同じ額が入り `sharedAccount: true` になる（合計・割合・平均還元率では口座ごとに1回だけ数える）。
  カード番号は下4桁だけを返す

## ローカルでの確かめ方

`.env.local` の `ZAIM_SYNC_SECRET`・`ZAIM_SYNC_USER_EMAIL` は空で、`scripts/with-local-env.sh` が読み込むため、
`ZAIM_SYNC_SECRET=… npm run dev` のように前に付けても**空で上書きされる**。ラッパーの後ろで渡す。

```bash
PATH=$PWD/node_modules/.bin:$PATH bash scripts/with-local-env.sh \
  env ZAIM_SYNC_SECRET=<任意の値> ZAIM_SYNC_USER_EMAIL=<ローカルDBのユーザーのメール> bash scripts/next-dev.sh
curl -H "Authorization: Bearer <任意の値>" http://localhost:<ポート>/api/finance/accounts
```

止めるときは `lsof -ti :<ポート>`（Linux・macOS共通）で `next-server` のPIDを引いて、そのPIDを `kill` する（`npm run dev` の親だけを
止めても `next-server` が残る）。
