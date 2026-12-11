# サブスク管理

サブスク管理アプリ（`guchi-apps/subscription-lists`）から、サブスク一覧・金額・更新日の機能を
移管したもの（Issue #491）。画面は `/subscriptions`、AIDE向けの読み出しは
`GET /api/subscriptions`。既存データは #492 で取り込み済みで、元のアプリの停止・撤去は
#493（実行手順は #543）で進めている。

**移していない機能**: 支払予定日のカレンダー、契約のタイムライン、クレジットカード台帳、
年間利用額ボーナスの進捗。Issue #491 で「不要」とされたため、モデルごと持ち込んでいない。
**ただし移行元の `CreditCard`（台帳）は 2026-08-19 に移行元で削除済み**（migration `remove_credit_card`）で、
移行元の「カード」画面（`/card`）の実体は年間利用額ボーナスの進捗（`BonusPeriod` / `BonusSpendEntry`）。
この記録は移行元のDBを消すと失われるため、撤去の前に要否を確かめる（#543の手順2）。

## データの持ち方

| モデル | 役割 |
|---|---|
| `Subscription` | 契約そのもの（名前・契約開始日／終了日・メモ）。支払い方法・料金の列は持たない |
| `SubscriptionPrice` | 料金の変更履歴。「いつから いくら」を複数持つ。プラン名（`planName`）と変更理由（`memo`）は別の欄 |
| `SubscriptionPaymentMethodHistory` | 支払い方法の変更履歴。「いつから どれ」を複数持つ（Issue #517） |
| `SubscriptionPaymentMethod` | 支払い方法の選択肢。引き落とし先の家計簿の口座（`ledgerAccountId` / `noZaimAccount`）もここに持つ（Issue #566・#878） |
| `SubscriptionLabel` / `SubscriptionLabelLink` | ラベルの辞書と、サブスクとの対応 |

### 区分は廃止した（Issue #1350）

`Subscription.category`（#512 で追加、サブスク・保険・税金・分割払いなど7区分）は、家計簿のカテゴリ（`ledgerCategoryId`）と
ラベルで区別できるため廃止した。`20261130120000_drop_subscription_category` が列を落とす。

- **集計は全契約の合計に一本化。** `SubscriptionSummary` の `monthlyTotalJpy` / `yearlyTotalJpy` / `activeCount` /
  `scheduledToEndCount` / `endedCount` は、解約済みを除いた全契約の値になった（**以前は区分=サブスクだけだったので値の意味が変わる**）。
  `fixedCost*` は同じ値を返す互換項目（`@deprecated`）。`byCategory` と、各契約の `category` / `categoryLabel` は API から無くなった
- 一覧最上部の区分チップ・区分バッジ・登録フォームの「区分」欄・AIの区分提案は無い。AIが提案するのは家計簿カテゴリだけ
- `POST`・`PATCH` に `category` を送っても黙って無視する（外部の呼び出し元を壊さないため）
- 「次の更新」は全契約から選ぶ

### 分割払いの支払回数と終了日（Issue #1126）

`Subscription.installmentCount` に総回数を持つ。**回数が入っている契約が分割払い**（区分が無くなった #1350 以降の判定。それまでは区分 `INSTALLMENT` のときだけ値を持った）。
物の購入（端末代など）を「月あたりいくら」だけで持つと、残り何回・残りいくらが分からないため。

- **終了日は保存せず、`toView` で導出する。** `getInstallmentProgress`（`lib/subscription-billing.ts`）が、契約開始日から
  料金履歴にもとづく請求日を回数ぶん数え、最終請求日・支払い済み回数・残り回数・残額・総額を返す（`SubscriptionView.installment`）。
  終了日を保存すると完済前に「解約予定」になり、`cancelPlanned` と二重管理になるため
- 契約状況は、**手入力の終了日があればそれを優先**。無ければ、最終請求日が今日より前なら `ENDED`（完済。合計から外れる）、
  それ以外は通常どおり `cancelPlanned` で決まる。`toView` が `effectiveEnd` を作り、状況・参照日・請求日の打ち切り
  （`source.endDate`）・`needsEndDate`・`isRenewalStopped` へ同じ値を渡す
- `SubscriptionView.endDate` は**生の値のまま**（編集フォーム・`PATCH` の土台。導出値を入れると保存時に固定されてしまう）
- 回数が未入力の分割払い（既存データ）は、従来どおりの表示で残り表示だけ出ない。画面の編集から回数を入れる
- 回数と終了日は同時に持てない（導出される終了日と食い違うため。`parseSubscriptionInput` が弾く）。画面は回数を入れると契約終了日の欄を出さない。API（`GET /api/subscriptions`）は `installmentCount` と
  `installment` を返し、`POST`・`PATCH` は `installmentCount` を受け取る

**移行**: `20261130120000_drop_subscription_category` は列を落とす前に、分割払い以外（`category <> 'INSTALLMENT'`）と手入力の終了日を持つ行の `installmentCount` を NULL にする（手入力の終了日が優先だった従来の扱いを保ち、回数と終了日が併存する行を作らない）。

### 金額は「いま いくら」ではなく「いつから いくら」で持つ

`Subscription` に金額の列は無く、`SubscriptionPrice` を最低1件持つ。値上げは**上書きではなく
履歴の追加**で表す（編集ダイアログに金額欄が無いのはこのため。追加は詳細ダイアログから行う）。
履歴の1件そのものの直し（入力ミス・プラン名の付け足し・適用開始日の修正）は、詳細ダイアログの行の
編集ボタンから行う。編集の中から削除もできるが、**料金は1件以上必要なので最後の1件は消せない**
（`deletePrice`）。適用開始日の重複は自分自身を除いて確認する（`updatePrice`）（Issue #525）。

表示に使う料金は `getCurrentPrice(prices, referenceDay)` が決める。`referenceDay` は通常は今日だが、
**解約済みのサブスクだけは契約終了日**を使う。今日で引くと、解約後に足した改定が過去の契約に
出てしまうため（`lib/subscription-service.ts` の `toView`）。

### 支払い方法も「いま どれ」ではなく「いつから どれ」で持つ（Issue #517）

料金と同じ理由・同じ形で、`Subscription` に支払い方法の列は無く、`SubscriptionPaymentMethodHistory`
を最低1件持つ。契約作成時に、契約開始日を適用開始日とする最初の履歴が自動で作られる
（`createSubscription`）。表示に使う支払い方法は `getCurrentEntry(paymentMethodHistory, referenceDay)`
（`getCurrentPrice` と同じ選び方を、`effectiveFrom` だけを見る汎用形にした関数）が決める。

**編集ダイアログには支払い方法の欄がそのまま残っている**（料金と違い、詳細ダイアログの履歴からしか
変更できない作りにはしていない）。ここで支払い方法を変えて保存すると、内部で「今日を適用開始日と
する履歴」を追加・更新する（`updateSubscription` → `recordPaymentMethodChangeIfNeeded`）。同じ日に
何度変えても、その日の履歴を書き換えるだけで重複エラーにはならない。過去に遡って直す・変更理由や
根拠を残すような変更は、詳細ダイアログの「支払い方法の変更履歴」から明示的に追加・編集する
（`addPaymentMethodHistory` / `updatePaymentMethodHistory` / `deletePaymentMethodHistory`。
`addPrice` / `updatePrice` / `deletePrice` と同型で、適用開始日の重複禁止・最後の1件は削除不可も同じ）。

支払い方法マスタ（`SubscriptionPaymentMethod`）の「使用中の件数」（`listPaymentMethods` の
`subscriptionCount`）は、履歴の行数ではなく**使っているサブスクの数**（同じサブスクが履歴を
何度も持っていても1件と数える）。削除できるかどうかの判定（`deletePaymentMethod`）も同じ考え方。

### 支払い方法は家計簿の口座そのもの（Issue #566・#878・#985）

サブスクの支払い方法は、**最終的に引き落とされる家計簿の口座**（`LedgerAccount`）から選ぶ。口座を通らない
請求書払い・給与天引きだけは「口座なし」の支払い方法として別に残す。画面は家計簿の明細フォームと同じく、
セレクターではなく「行をタップ→選択画面」（`components/subscriptions/payment-method-picker.tsx`）で、
「家計簿の口座」「口座を通らない」の2グループ。履歴（#517）の構造は変えていない。

- 表示中の口座ごとに `SubscriptionPaymentMethod` の行が1つ自動で作られる（`ensureAccountPaymentMethods`。
  `@@unique([userId, ledgerAccountId])`）。**口座に紐づく行の `name` は `acct:<口座id>` の内部キー**で、表示名は
  口座から引く（`paymentMethodDisplayName`）。口座名を変えれば表示も追従し、`@@unique([userId, name])` とも衝突しない
- 口座の行は名前の変更・削除ができない（無効化だけ）。非表示にした口座の行は選択肢から外れる
- 口座を消すとき（`deleteAccount`）、履歴で使われている口座の行があれば削除を止める。使われていなければ行ごと消す
- AIDE の API（`paymentMethodName`）は、**口座名**または口座なしの支払い方法の名前で解決する（`resolveActivePaymentMethodId`）。
  #985 より前の「iTunes」のような中継名は、移行で口座の行へ統合されて使えなくなった
- 旧来の「口座を決めていない」行（`UNSET`）は設定タブに残り、「口座を選ぶ」で口座を決めると、その口座の行へ履歴が
  まとまってこの行は消える（`setPaymentMethodAccountLink`）。自動では決めない
- マイグレーション `20261119120000_subscription_payment_method_by_account` が、同じ口座を指す行を1行に統合した

| 状態（`AccountLinkView.status`） | 列 | 意味 |
|---|---|---|
| `LINKED` | `ledgerAccountId` に値 | 家計簿の口座に引き落とされる |
| `NO_ACCOUNT` | `noZaimAccount = true` | 口座を通らない（給与天引き・請求書など）。列名は #566 の名残で、意味は「口座なし」 |
| `UNSET` | どちらも空 | まだ決めていない。設定タブに件数を出す |

- **口座は名前ではなく `LedgerAccount.id` で持つ。** 口座名は保存せず、表示のたびに `LedgerAccount` から引くので、
  家計簿で口座名を変えても紐づけは外れない。外部キーは張らない
- 選べるのは家計簿で非表示にしていない口座。いま選んでいる行が非表示の口座なら、その口座を選択肢に残して「非表示の口座」と示す
- **#878 までは Zaim の `account_id`（`ZaimAccount`）で持っていた。** `zaimAccountId` 列は移行元として残してあるが、
  アプリは読まない（紐づけを書き換えるときに null へ寄せる）。マイグレーション
  `20261113120000_subscription_ledger_account` が、`ZaimAccount.name` → 口座名の対応（`LedgerSourceAccountMapping`）
  → 同じ名前の家計簿の口座、の順で `ledgerAccountId` へ移した。移せなかった行（対応する口座が無い）は
  `UNSET` に見えるので、設定タブで選び直す
- 履歴ごとに口座が決まるので、引き落とし先のカードを変えたいときは、詳細ダイアログの「支払い方法の変更履歴」で
  適用開始日つきで切り替える
- 口座ごとの集計は `SubscriptionSummary.byAccount`（全契約・解約済みを除く・月額の大きい順）。
  `NO_ACCOUNT` と `UNSET` もそれぞれ1行にまとまる
- **#985 で方針を変えた。** 以前は「口座を主にして支払い方法をぶら下げる案」を、給与天引きなどが口座に属さず例外が要り
  履歴も作り直しになるとして採らなかった（自由名のマスタに口座を紐づけていた）。だが紐づけ忘れ（`UNSET`）と、
  中継名（iTunes）と口座のずれが残ったため、選択肢を口座にした。例外（口座なし）は支払い方法の行として残し、
  履歴の構造はそのまま使えている

### 日付は `Date` ではなく `YYYY-MM-DD` の文字列で持ち回る

契約開始日・支払日・適用開始日は時刻を持たない値で、`new Date("2026-09-11")` はUTCの0時として
解釈されるためJSTで表示すると `09:00` が付く（#443）。`lib/subscription-billing.ts` は
`DayKey`（`YYYY-MM-DD`）で計算し、DBとの境界だけで `toDayKey` / `fromDayKey` を通す。

**`@db.Date` の値は必ずUTCのgetterで読む。** `toDayKey` がそれを行っている。

## 金額が毎回変わる定期払い（Issue #1667）

電気・ガス・水道は `Subscription.variableAmount = true` にする（登録・編集の「金額は毎回変わる」）。分割払い（`installmentCount`）とは併用できない。

- 料金（`SubscriptionPrice.amount`）は**目安額**。見込み額は直近12か月に紐づけた確定済みの支出の1回あたり平均で、
  支払いが無い・ドル建てのときは目安額（`lib/subscription-estimate.ts`）。保存はせず、読み出しのたびに計算する
- `SubscriptionView.currentPrice.amount` は目安額のまま、表示・合計には `expectedAmount`（見込み額）を使う。
  新しく金額を出す箇所で `currentPrice.amount` を読むと目安額が出る
- 明細の候補は金額を見ず、契約名か過去に紐づけたお店が合い、支払日が近いもの。自動紐づけは、明細の名前が
  契約名を丸ごと含むときだけ（過去のお店は使わない。同じ会社の電気とガスを取り違えるため）。「明細を取り込む」は未チェックで出す
- API は `variableAmount` / `estimateBasis` / `lastPayment` を返し、`amount`・`monthlyAmount` は見込み額。
  `POST`・`PATCH` は `variableAmount` を受け取る（未指定なら変えない）。**請求額が `amount` と違っていても異常ではない**

## 次回の更新日の決め方

`getNextOccurrence` は、今日から1ヶ月ずつ最大3年先まで「その月に支払いがあるか」を見て、
最初に見つかった日を返す。次の3つを同時に満たす必要があるため、単純な加算では出せない。

- **間隔**: `billingInterval` が2以上なら、料金の適用開始月（年）から数えて周期の合う月だけ
- **月末クランプ**: `billingDay = 31` の2月は28日（閏年は29日）に繰り上がる（`clampToLastDayOfMonth`）
- **料金改定またぎ**: その日に有効だった料金の周期で判定する（改定で毎月→毎年に変えた場合など）

契約終了日を過ぎた日は返さないので、**解約予定のサブスクは残りの支払いを出し切ると `null` になる**。
解約済み（`ENDED`）は最初から計算しない。

**終了日が未入力の解約予定で、自動更新もしない契約（`renewalStopped`）も `null`。** `getNextOccurrence` は
終了日が無いと先へ先へ探して見つけてしまい、更新されない契約に存在しない請求日（例: さくらの
メールボックスの2027-01-25）が出ていた（#513）。`lib/subscription-service.ts` の `toView` が、
この契約だけ `getNextOccurrence` を通さない。月あたりの合計にはこれまでどおり含める（まだ払っている）。
**自動更新のままの解約予定（終了日未入力）は次回の更新日を出す**（#525）。解約の手続きが済むまで請求は
続くため。以前は終了日が未入力の解約予定をすべて「更新なし」にしていた。

## 契約状況

**「更新方法」と「解約予定か」は別々に持つ**（Issue #525）。`Subscription.autoRenew`（自動更新か）と
`Subscription.cancelPlanned`（解約予定・検討中を含む）は独立で、4通りの組み合わせがすべてある。
以前は `autoRenew` だけで「終了日が未定なら、更新しない＝解約予定」と決めていたため、
「解約しないが自動更新ではない」契約と「解約しようとしているが自動更新のまま」の契約を記録できなかった。

| 更新方法（`autoRenew`） | 今後の予定（`cancelPlanned`） | 一覧のバッジ |
|---|---|---|
| 自動更新 | 継続する | 自動更新中 |
| 自動更新しない | 継続する | 自動更新なし |
| 自動更新 | 解約予定 | 解約予定 ＋ 自動更新のまま（終了日が未入力のときだけ） |
| 自動更新しない | 解約予定 | 解約予定 |

`getContractStatus(endDate, cancelPlanned, today)` の3値。**自動更新かどうかは見ない**。

| 値 | 条件 | 合計への算入 |
|---|---|---|
| `ENDED`（解約済み） | 終了日が今日より前 | 含めない |
| `SCHEDULED_TO_END`（解約予定） | 終了日が今日以降、または終了日が未定で `cancelPlanned = true` | **含める**（まだ払っている） |
| `AUTO_RENEWING`（継続中） | 終了日が未定で `cancelPlanned = false` | 含める |

- **`AUTO_RENEWING` は名前が「自動更新中」のままだが、自動更新でない継続も含む。** `status` の値は
  AIDE向けAPIに出ているため改名していない。表示名は `getContractStatusLabel(status, autoRenew)` が
  出し分ける（継続中で `autoRenew = false` なら「自動更新なし」）
- **終了日が入っていれば `cancelPlanned` によらず解約予定。** 編集画面は、終了日が入っている間
  「今後の予定」を解約予定で固定して見せる
- **AIDE経由の作成で `cancelPlanned` を送らないときは、従来どおり「終了日が未定で `autoRenew = false`」を
  解約予定にする**（`parseSubscriptionInput`）。画面は必ず明示して送る
- **既存データの移行**（`20260922000000_split_subscription_plan_and_cancel`）: 終了日が未定で
  `autoRenew = false` だった契約を `cancelPlanned = true` にして、表示を変えない

### 解約予定の終了情報（Issue #513）

解約予定（`SCHEDULED_TO_END`）は、日付を3つに分けて持ち回る（`getEndInfo` → `SubscriptionView.endInfo`）。
**列は増やさず、既存の `endDate` と料金履歴から導出する。**

| 項目 | 中身 |
|---|---|
| 契約終了日 | 入力された `endDate`。未入力なら `null`（＝要確認） |
| 最終請求日 | 最後に請求が発生する日。終了日が未入力なら、直近に請求された日 |
| 利用期限 | 終了日があればそれ。無ければ最終請求日の**支払い周期が終わる日（次の請求予定日の前日）の見込み**（`usableUntilIsEstimate = true`） |

**終了日が未入力の解約予定は `needsEndDate = true`**（自動更新かどうかによらない）で、画面は「終了日未入力」バッジと一覧上部の警告、
「該当のみ表示」の絞り込みを出す。API は `summary.needsEndDateCount` / `needsEndDateNames` と、
`GET /api/subscriptions?needsEndDate=1` で該当だけを返す。**通知（定期送信）は未実装**
で、いまは画面とAPIで拾えるところまで。

## プラン名は料金履歴の「プラン名」から表示する（Issue #513・#525）

ChatGPT・Claude Code のように月ごとにプランが変わる契約は、契約本体（`Subscription`）へ
プラン名を固定保存せず、**その期間の料金履歴のプラン名（`SubscriptionPrice.planName`）にプランを書く**。
一覧・詳細・API の `currentPlan` は、`getCurrentPrice` が選んだ「適用中の料金」のプラン名
（`SubscriptionView.currentPlan`）。過去のプラン変更は `priceHistory`（API・古い順）と詳細の
「料金・プランの変更履歴」で時系列に見られる。

**プラン名（`planName`、100文字まで）と変更理由（`memo`）は別の欄で、どちらも任意。** プラン名だけが
一覧の「プラン」に出て、変更理由は履歴の行にだけ出る。#525 より前は1つのメモ欄（`memo`）に両方を
書いていて、それが一覧の「プラン」になっていた。移行では、100文字以内のメモをプラン名へ移して
`memo` を空にした（一覧の表示を保つため）。**100文字を超えていたメモは長い変更理由とみなして `memo` に
残しているので、そのプランは一覧に出ない**（履歴の編集でプラン名を入れる）。

**解約済みの `currentPlan` は終了日時点の料金のもの**（`currentPrice` と同じ理由）。

## 外貨（USD）

`SubscriptionPrice.currency` は `JPY` / `USD`。円換算は `lib/exchange-rate.ts` が
frankfurter.app のレートを6時間キャッシュで引く。**取得できない場合は `null` を返し、
円換算の併記と合計への算入だけを落とす**（元の金額は必ず出す）。合計から外したサブスクは
`SubscriptionSummary.unconvertedNames` に載るので、画面とAPIの両方で「何件を外したか」が分かる。

円換算は**丸める前の金額で行う**。先に丸めると、少額のドルで換算結果が大きくずれる。

## AIDE向けの読み出しAPI

```
GET /api/subscriptions[?includeEnded=1]
Authorization: Bearer $ZAIM_SYNC_SECRET
```

- 認証・対象ユーザーの決め方は `/api/zaim/sync`・`/api/receipts/import` と同じ
  （`ZAIM_SYNC_SECRET` と `ZAIM_SYNC_USER_EMAIL`）。AIDE側に新しい設定は要らない
- 既定では解約済みを返さない。`includeEnded=1` で全件
- 金額は「1回あたり（`amount` / `currency`）」と「月あたり（`monthlyAmount` / `monthlyAmountJpy`）」の
  両方を返す。月あたりだけだと3ヶ月ごと・毎年払いの請求額が分からず、1回あたりだけだと合計が出せない
- 区分は廃止した（上の「区分は廃止した」を参照）。各契約に `category` / `categoryLabel` は含まれず、`summary.byCategory` も無い。
  `summary.monthlyTotalJpy` などは**解約済みを除く全契約**の集計で、`summary.fixedCost*` は同じ値を返す互換項目（`@deprecated`）
- `POST /api/subscriptions` に `subscription.category` を送っても**黙って無視する**（400にしない。外部の呼び出し元を壊さないため）
- AIDE側のMCPツール（`asset_manager_subscriptions`）はこのリポジトリの管理外だが、**APIのJSONを
  そのまま返す**ため、ここで足した項目（`currentPlan`・`priceHistory`・`endInfo`・`needsEndDate`）は
  MCPの出力にも出る。`needsEndDate` の絞り込み（クエリ）だけはツールの引数に無く、AIDE側の追加が要る。
  `asset_manager_create_subscription` は入力スキーマが `additionalProperties: false` のため、
  区分は指定できない（区分自体が無くなったので、AIDE側の変更も要らない）
- `currentPlan` / `currentPlanSince`: いま適用中の料金履歴のプラン名と、その適用開始日
- `priceHistory`: 料金・プランの変更履歴（古い順）。`planName` がその期間のプラン名、`memo` が変更理由、`isCurrent` が適用中
- `paymentMethodHistory`: 支払い方法の変更履歴（古い順、Issue #517）。`paymentMethod` がその期間の支払い方法名、
  `memo` が変更理由・根拠、`isCurrent` が適用中。**読み出しのみで、AIDE側からの書き込み口（MCPツール）はまだ無い**
  （Gmail・Zaimを照合して自動反映する仕組みは別Issueで扱う）
- `accountLink` / `ledgerAccountId` / `ledgerAccountName`: いまの支払い方法の引き落とし先の家計簿の口座（Issue #566・#878）。
  `accountLink` は `LINKED` / `NO_ACCOUNT` / `UNSET`。`paymentMethodHistory` の各行にも同じ3項目がある。
  `summary.byLedgerAccount` は口座ごとの件数・月額
- **旧項目（AIDE移行用・deprecated）**: `zaimLink`（`accountLink` と同じ値）・`zaimAccountName`（家計簿の口座名）・
  `summary.byZaimAccount`（`byLedgerAccount` と同じ内容で口座名の項目名が `zaimAccountName`）は残している。
  `zaimAccountId` は常に null（Zaimの口座idは持たなくなった）。AIDE の `asset_manager_subscriptions` /
  `aide_fixed_costs` を新しい項目へ切り替えたあとで消す
- `autoRenew` / `cancelPlanned`: 更新方法と解約予定。`status` は終了日と `cancelPlanned` から決まり、`autoRenew` とは独立
  （`statusLabel` は継続中で `autoRenew = false` のとき「自動更新なし」）
- **AIDE経由で足した料金にはプラン名が付かない。** `asset_manager_add_subscription_price` は `memo` しか送らず、
  `memo` は変更理由として保存される。プラン名を付けるにはAIDE側のツールに `planName` を足す必要がある
  （`POST /api/subscriptions/[id]/prices` と `POST /api/subscriptions` は `planName` を受け付ける）
- `POST /api/subscriptions/[id]/prices` の失敗は、入力不正と適用開始日の重複が400、存在しないIDが404、
  それ以外は固定文言の500（#1896）。4xxにする失敗は `SubscriptionPatchError` で投げる
- `endInfo`: 解約予定のときだけ。`contractEndDate` / `lastBillingDay` / `usableUntil` / `usableUntilIsEstimate`
- `nextBillingDay` は、終了日が未入力で自動更新もしない解約予定では `null`（更新されない）

## subscription-lists からのデータ移行（Issue #492）

#491 では機能だけを移したので、既存のデータは**手で移行した**（本番への実行は #492 で済んでいる）。本番DBへ
接続するのは実装エージェントではなく利用者なので、手段（書き出しSQLと取り込みスクリプト）だけを用意していた。

**この節と移行スクリプト一式は、移行元のDBを消した後（#493・#543）に撤去する。** それまでは、移行元が残っている間の
やり直しの手段として置いている。撤去するのは `scripts/import-subscription-lists.ts`・`scripts/subscription-migration/`・
`lib/subscription-migration.ts`・`lib/subscription-migration.test.ts`。**テストの実行対象は `package.json` の `test` に
列挙してある**ので、消すときは列挙も同時に直し、実行件数（`ℹ tests <n>`）が、そのテストファイルの件数（2026-09-21時点で20件）ぶん減ったことを確かめる。

| モデルの対応 | 備考 |
|---|---|
| `PaymentMethod` → `SubscriptionPaymentMethod` | `displayOrder` → `order` |
| `Label` → `SubscriptionLabel` | 色はそのまま。移行元に並び順は無いので作成順に振る |
| `Subscription` → `Subscription` | `_LabelToSubscription`（暗黙の多対多）→ `SubscriptionLabelLink` |
| `SubscriptionPrice` → `SubscriptionPrice` | `Decimal(10,2)` → `Float` |

`BonusPeriod` / `BonusSpendEntry` / `CreditCard` は移さない。作成・更新日時は移行元のまま引き継ぐ。

### 手順

**1. 書き出し**（subscription-lists のDBへ接続できる場所で。読み取りだけ）

```bash
mysql --batch --raw --skip-column-names --default-character-set=utf8mb4 \
  -u <ユーザー> -p <subscription-lists のDB名> \
  < scripts/subscription-migration/export.sql > dump.ndjson
```

`--raw` を落とすと `\` が二重になりJSONが壊れる。出力は**1行1レコードのJSON**（`kind` で種類を区別）。
`dump.ndjson` には金額・メモが入るのでコミットしない（`*.ndjson` は `.gitignore` 済み）。**移行後は消す**。

**2. dry-run**（既定。DBへは何も書かない）

```bash
# ローカル（asset_manager_dev）
bash scripts/with-local-db-env.sh npx tsx scripts/import-subscription-lists.ts dump.ndjson

# 本番: トンネルを張って本番の接続情報で実行する（prod:tunnel と同じ接続経路）
npm run tunnel:start
op run --env-file=.env.1password.prod.tpl -- bash scripts/construct-database-url.sh \
  npx tsx scripts/import-subscription-lists.ts dump.ndjson
```

検証（下記）と、対象ユーザーごとの件数・料金合計の表示までを行う。**表示された件数・合計が
subscription-lists の画面と合っているかをここで見る。**

**3. 取り込み**: 同じコマンドに `--apply` を付ける。全体が1トランザクションで、書き込み後に
件数と料金合計（通貨別）を数え直し、移行元と食い違えばロールバックして止まる。

### 取り込む前に止まるもの（すべてまとめて表示される）

- **料金が0件のサブスク**: `getCurrentPrice` が落ち、金額も更新日も出せなくなるため
- **同じ適用開始日の料金が2件**: `@@unique([subscriptionId, effectiveFrom])` に入らないため
- 金額・日付・支払日などがアプリの入力検証（`parsePriceInput` / `parseSubscriptionInput`）を満たさない
- 参照切れ（存在しない支払い方法・ラベル、別ユーザーのものを指している）
- **対応するユーザーが Asset Manager にいない、または別人の疑いがある**。`User.id` は両アプリで別物（同じ値を持つとは限らない）
  ため、対応付けは次の順で行う
  1. `supabaseUserId`（両アプリが同じ Supabase プロジェクトを共用しており、ログイン済みなら同じ値が入る）
  2. 移行元が未ログインで NULL のときだけ `email`
  3. 両方で見つかったのに別のユーザー、またはメールが一致しても別の Supabase ユーザーに紐づく場合は止める。
     メールが違うなら `--to-email <Asset Managerのメール>`（メールだけで探す。データを持つユーザーが1人のときだけ）
  - **先に Asset Manager へ一度ログインしておく**（ユーザー行はログイン時に作られる）
- **対象ユーザーがすでにサブスク系のデータを持っている**: 二重取り込みの防止。やり直すときは、
  取り込んだ行を消してから流す

### 実装上の注意

- **移行元のIDは `cuid`、Asset Manager は `Int`**。親子関係は移行元のIDで保持し、書き込み時に
  採番されたIDへ張り替える（`lib/subscription-migration.ts` の計画は移行元IDのまま持つ）。
  `createSubscription` は色・並び順・作成日時を保てず料金を1件しか取れないため通さず、`prisma` へ直接書く
- **書き出しをSQL＋JSONの2段にしたのは、依存を足さないためではなく**（`mysql2` は `dependencies` にあるが
  未使用）、本番の移行元DBへ接続する場所と取り込み先の本番DBへ接続する場所が別で、素の `mysql` CLI だけで
  書き出せて中身を目で確かめられるため
- **`scripts/**` は ESLint の対象外**（`eslint.config.mjs`）。検証・ID張り替え・集計は `lib/subscription-migration.ts`
  に寄せてあり、`scripts/import-subscription-lists.ts` は引数解釈とDB書き込みだけ。lint が守るのは `lib/` 側で、
  スクリプトは `npm run typecheck` とローカルDBでの実行で確かめる
- **移行元のスキーマは `origin/develop` で確かめる。** `subscription-lists` の作業コピーが遅れていると
  （#492 では107コミット遅れ）`User.supabaseUserId` の追加などを見落とす。対象4テーブルの定義は変わっていない
- **`export.sql` の動作確認はローカルの MySQL 8.0 でしか行っていない。** 本番の移行元は MariaDB
  （`JSON_OBJECT` は 10.2.3 以降で使える）。差が出るとすれば JSON の空白・非ASCIIのエスケープ・真偽値の
  表現だが、取り込み側はいずれも受け入れる作りで、dry-run の段階で読めなければ行番号つきで止まる
- **`export.sql` は `JSON_ARRAYAGG` を使わない。** `group_concat_max_len` で黙って切れるため、1行ずつ出す
- **暗黙の多対多 `_LabelToSubscription` の列は `A`（Label）と `B`（Subscription）。** モデル名の
  アルファベット順で決まる
- 金額の突き合わせは**最小単位（×100の整数）**で行う。`Float` の足し算は誤差が出るため

## 支払い履歴と「明細を取り込む」（Issue #992・#1220）

詳細ダイアログの「支払い履歴（家計簿）」は専用のテーブルを持たず、`LedgerEntry.subscriptionId` を付けた
確定済みの支出から作る派生ビュー（`lib/ledger-subscription-service.ts` の `loadSubscriptionPayments`）。
紐付けは家計簿の明細側から1件ずつ行うほか、履歴の見出しの「明細を取り込む」から一括で行える。

- 候補は未紐付け・確定済みの支出で、契約期間の前後7日に絞り、`pickImportCandidates`（`lib/ledger-subscription-link.ts`）
  で「支払い予定日の前後7日以内、かつ金額が同じ・近い・名前が近い」ものを新しい順に最大200件出す
- 金額が同じ明細だけ初期チェック済み。他の定期払いに紐付け済みの明細は出さず、取り込みで置き換えない
- 取り込みは印（`subscriptionId`）を付けるだけで、金額・日付・品目・店名は書き換えない
  （明細側の個別紐付けにある品目名・店名の置き換えは、一括では意図しない上書きになるため行わない）
- 開いてから確定するまでに紐付け済みになった明細は黙って飛ばし、実際に紐付けた件数を返す

### 反映待ちの取引への紐付け（Issue #1330）

明細側から1件ずつ紐付ける口（取引の画面の「この支払いに紐付ける」）は、確定済みに加えて**反映待ち（`PENDING_STATEMENT`）の
支出**も対象にする（`ENTRY_LINKABLE_WHERE`）。支払い口座を「あとで決める」にした取引は、カード明細が届くまで日数がかかるため。
一方で支払い履歴と「明細を取り込む」は確定済みだけ（`LINKABLE_WHERE`）のまま。反映待ちは金額・日付がまだ決まっておらず、
合計に入れると明細と照合したあとで値が変わるため。反映待ちに付けた紐付けは、確定した時点で履歴に現れる。

反映待ちの取引はカード明細と照合されると2件が1件にまとまり、片方が消える。まとめる経路は2つある。

- `attachToStatement`（確定済みのカード明細へ反映待ちを付ける）: **反映待ちの行が消える**。反映待ちの `subscriptionId` を
  `inheritSubscriptionLink`（`lib/ledger-receipt-service.ts`）でカード明細へ引き継ぐ（カード明細にすでに紐付けがあればそちらを残す）
- `resolveMatchPending`（照合待ちを解消する）: 反映待ちの行を `update` して残し、照合待ち（`MATCH_PENDING`）のカード明細を消す。
  反映待ちの紐付けはそのまま残る。照合待ちの行は取り込み時に作られるだけで紐付けの対象にならないので、引き継ぐものは無い

**反映待ちの行を消してまとめる経路を足すときは、`inheritSubscriptionLink` で引き継ぐこと**（しないと紐付けが黙って消える）。

まとめて引き落とされたカード明細の一部として付ける経路（`attachPartToStatement`、#1522）は、どちらの行も残すので引き継ぎは要らない。
カード明細に付いていた紐付けが、切り出した反映待ちと同じ定期払いなら反映待ち側だけに残す。詳細は `docs/ledger-combined-charge.md`。

## 定期払いの家計簿カテゴリ（Issue #1288）

`Subscription.ledgerCategoryId` に、紐づけた明細の品目へ付ける既定の `LedgerCategory` を持てる（外部キーなし。非表示・削除・支出以外のカテゴリは未設定として扱う）。

- 明細への紐づけプレビューに「カテゴリ」項目が出る。**品目が1行の取引だけ**が対象（どの行か決められないため）。手で分類した品目（`classifiedBy = MANUAL`）は既定で「変更しない」
- 反映した品目は `classifiedBy = MANUAL` にし、取り込み明細は `editedFields` に `lines` を足す（再取り込み・分類ルール・AIで戻さない）
- 「明細を取り込む」は、チェックを入れると**未分類で品目が1行**の明細にだけカテゴリを付ける
- カテゴリを後から変えても、紐づけ済みの明細へは遡って反映しない

## 家計簿カテゴリのAI判別（Issue #1332）

登録・編集ダイアログの「家計簿のカテゴリ」欄の下にある「AIでカテゴリを判別」を押すと、契約名・金額（登録時のみ）・支払い方法・メモをJev
（`lib/llm/client.ts` の `chooseOne`）へ渡し、カテゴリの候補を確信度（高/中/低）つきで出す。

- **自動では書き換えない。** 「適用」を押した項目だけ入力欄へ入り、保存は従来どおり「保存する」で行う。判別だけでDBへは書かない
- 質問は家計簿の支出カテゴリの1つ（区分は #1350 で廃止した）。選択肢は取引のAI分類と同じ `buildCategoryChoices`（非表示を除く）
- キー（`TYPESAFE_API_KEY`）未設定・通信失敗・該当なしは「候補を出せませんでした」と出し、入力は変えない
- 使用量は `subscription-classify` として `AiUsageLog` に残る。実装は `lib/subscription-classify.ts`（純粋）・`lib/subscription-classify-service.ts`（呼び出し）・`suggestSubscriptionClassificationAction`

## 定期払いの候補（Issue #1349）

定期払いタブの一番上に、家計簿の明細から見つけた「定期払いかもしれない支払い」を出す。候補は保存せず、
画面を開くたびに直近 `SUGGEST_LOOKBACK_DAYS`（760日）の**確定済みの支出**から計算し直す
（判定は `lib/subscription-suggest.ts`、読み出しは `lib/subscription-suggest-service.ts`）。

- お店の名前（`pickPaymentPlace`）を `normalizeName` でそろえたキーでまとめ、同じお店でも金額の離れた束
  （最小額の1.4倍超）は別の契約として分ける（Appleの複数のサブスクなど）
- 新しい明細から遡り、間隔が毎月（24〜38日）なら3回以上、毎年（345〜385日）なら2回以上続く並びを候補にする。
  **間隔が短すぎる明細が1件でも挟まると並びはそこで切れる**（スーパーのように月に何度も払うお店を落とすため。
  同じ月に同じお店・近い金額の支払いが2回あると、その月より前は数えない）
- 最後の支払いから1周期＋14日を過ぎたものは終わった契約として出さない
- 登録済みの定期払いと名前が合うお店（`namesMatch`）、どれかの定期払いに紐付いた明細があるお店は出さない
- 「定期払いではない」は `SubscriptionSuggestionDismissal` にお店のキーを保存し、同じお店の候補を金額によらず以後出さない
- 「登録する」は登録フォームを候補の内容（名前・金額・周期・支払日・開始日、口座に紐づく支払い方法）で開き、
  保存時に見つかった明細を `linkSubscriptionToEntries` で紐付ける（チェックで外せる。紐付けに失敗しても登録は残す）

## 分かっていること・残っていること

- **データ移行は済んでいる**（Issue #492）。subscription-lists の停止・撤去は利用者の手作業で、手順は #543
  （停止 → 様子見 → vhost・証明書・DNS → 認証まわり → DB の順。DB は最後）。撤去が済むまで、2つのアプリが並走する
- 支払い方法は削除ではなく**無効化**が既定の運用。使用中のものは削除できず、無効にすると
  新規登録の選択肢から外れるだけで、既存のサブスクからは消えない
