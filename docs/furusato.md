# ふるさと納税（明細ラボからの移管）

Issue #715 で、明細ラボ（`guchi-apps/meisai-lab`）のふるさと納税の寄付履歴・申請状況を
Asset Manager へ移した。移管元は meisai-lab の develop（受取予定期間 #267 / PR #268 を含む）。
統合全体の計画は親Issue #713、既存データの移行は #717（手順は `docs/meisai-lab-migration.md`）、年次税務は #716 で扱う。

## 画面

サイドバーの「給与」配下の共通タブ「ふるさと納税」から入る（`lib/nav-sections.ts` の `PAYROLL_TABS`）。

| URL | 内容 |
|---|---|
| `/furusato` | 年・状態で絞った一覧。残り枠（追加可能額・見込み上限額）、年間寄付額・自治体数・ワンストップ未申請・証明書未取得のカード |
| `/furusato/new` | 寄付の登録 |
| `/furusato/[id]/edit` | 寄付の編集（ワンストップ・証明書の状態もここで切り替える） |

絞り込みはURLに載せる（`/furusato?year=2026&status=incomplete`）。`status` は `lib/furusato/filters.ts` の
キー（`incomplete`＝未申請または証明書未取得が残る、など）で、未知の値は「すべて」になる。
PC・iPadは表、スマホ（`md` 未満）はカードで表示する。

残り枠カード（#1743。`components/furusato/quota-summary-card.tsx`）は、税務確認の残り枠と同じ
`getTaxYearData` → `computeQuota` で求める。画面と下のサーバー間APIは、どちらも `lib/furusato/year.ts` の
`loadFurusatoYear` で読み込む（#1900。残り枠の求め方を変えるときはここを直す）。年次控除・手動上書きは反映し、税務確認の試算欄の値（保存されない）は
反映しない。上限額の上書きが無く、見込み年収（年収の上書きがあればその値）が0の年は金額を出さない。
見込み年収には前年の賞与からの見込みも入るため、その年の記録が無くても金額が出ることがある。

## 資産・Zaimとの関係

寄付は資産（`Asset`）・取引（`Transaction`）・Zaimとは**独立した記録**。寄付を登録・編集・削除しても
評価額・出金取引・Zaimの支出は作らないし、資産の画面の再検証もしない（`/furusato` だけ）。
寄付の支払いを資産やZaimへ反映するのは、これまでどおりZaimの自動取得か手入力で行う（二重計上を避けるため）。

## データの形（#717 の移行で崩さないこと）

モデルは `FurusatoDonation`。列名・値の語彙・id（cuid）は明細ラボと同じ。

- `oneStopStatus`: `notApplied` / `applied` / `accepted` / `switchedToTaxReturn`
- `certificateStatus`: `notReceived` / `received` / `notNeeded`
- `donatedAt`（画面では「受領日」。寄附金受領証明書に載る、控除の対象年を決める日＝決済・納付が完了した日）・`receiveFrom`・`receiveTo` は日付入力の値を **UTC の0時**として持つ（給与・賞与と同じ）。
  `year` は受領日のUTCの年から導出し、クライアントからは受け取らない
- 受取予定は片方だけでも持てる。空にすれば解除。開始日が終了日より後なら保存せず理由を返す
- 削除は論理削除（`deletedAt`）。すべての読み書きを `userId` で絞り、他のユーザーの寄付は id を知っていても読めず、書き換えられない
- 「確定申告へ切替」なのに証明書が「不要（ワンストップ）」の組み合わせは保存しない

## 税務側（#716）との契約

年間の寄付額は **寄付明細の合計 ＋ 年次控除の調整額**。調整額は「明細に載せていない寄付」の補正で、
明細とは別の値として受け取る。

- 集計は `lib/furusato/summary.ts` の `summarizeDonations(donations, adjustment)`（純粋関数）。
  `effectiveTotal` が税務で使う額、`total` が明細合計、`adjustment` が調整額
- 読み出しは `lib/furusato/service.ts` の `getFurusatoYearTotal(userId, year, adjustment)` と
  `getFurusatoSummaries(userId, years, adjustments)`。キャッシュを持たないので、寄付の追加・編集・削除は
  次の呼び出しから反映される
- 年次控除（`Deduction` 相当）のモデルはまだ無い。#716 でそのモデルを作るときは、**ふるさと納税の控除額を
  税務の計算へ直接使わず**、必ず上の関数へ調整額として渡す（明細を数えたうえで同じ寄付を調整額にも入れると二重計上になる）

## ワンストップ特例の注意表示

その年に「確定申告へ切替」の寄付がある、または寄付先が6自治体以上（`ONE_STOP_MUNICIPALITY_LIMIT = 5`）のとき、
「確定申告をする場合、ワンストップ特例の申請はすべて無効になります」を出す（`FurusatoSummary.oneStopInvalidated`）。

## サーバー間API（#1877）

AIDE（guchi-apps/aide#987）のMCPから、残り枠の確認と寄付の登録をするための口。認証・対象ユーザーは
`/api/subscriptions` と同じ（Bearerの値は `docs/automation-auth.md`、対象は `ZAIM_SYNC_USER_EMAIL` のユーザー）。
セッションを通らないよう `lib/public-paths.ts` に `/api/furusato`・`/api/furusato/donations` を登録してある。配下は接頭辞で外さないため、ルートを足すときは1本ずつ登録する（#1899）。
**税額は再計算せず、画面と同じ `getTaxYearData` → `computeQuota` の値を返す**（AIDE側で計算を持たない）。
判定・整形は `lib/furusato/api.ts`、本物の依存は `lib/furusato/api-deps.ts`、ルートは薄い。

| API | 内容 |
|---|---|
| `GET /api/furusato?year=YYYY` | 残り枠（`quota`）・年間集計（`summary`・調整額込み）・寄付一覧（`donations`）。`year` 省略時は東京時間の今年。4桁の西暦以外は400 |
| `POST /api/furusato/donations` | 寄付を登録。本文は登録フォームと同じ項目（`createDonation` と同じ検証）。成功は201で `{ status: "ok", result: "created", donation }`、検証エラーは400で `{ status: "error", reason }`（日本語）。登録後は `/furusato` を再検証する |

- `quota.uncovered` は年末の確認（#2035）で記録された、計算に入らない控除の表示名の配列（無ければ空）。空でないときは、実際の上限額が `limit` より下がり得る
- 401（シークレット不一致）・404（対象ユーザー無し）の返し方は `/api/subscriptions` と同じ。明細ラボからの切替が終わるまでは503
- `quota.available` は残り枠カードの `isUnavailable` の否定。上限額の上書きが無く、見込み年収（年収の上書きがあればその値）が0の年は `false` で、金額項目（`limit`・`donated`・`remaining`・`excess`）は0、`status` は `estimate`。見込み年収は前年の賞与からも作るため、その年の記録が無くても `true` になる場合がある
- `POST` は保存できたら必ず成功を返す。保存後の読み直しに失敗した場合の `donation` は入力から組み立てる（失敗を返すと送り直しで二重登録になる）
- **冪等キー `sourceKey`**（任意・1〜191文字。#1897）。保存後に応答が届かず送り直されても二重にならないよう、呼び出し側は**寄付1件ごとに**同じ値を送る（受付メールの Message-ID など。1通に複数の寄付があるなら寄付ごとに区別を足す）。`FurusatoDonation` の `@@unique([userId, sourceKey])` で守る
  - 同じキーがあれば何も書かず200で `{ status: "ok", result: "unchanged", donation }`。内容が違っていても上書きせず、保存済みの寄付を返す
  - 同じキーの寄付が画面で削除済みなら409（遅れた送り直しで復活させない）
  - キーを省略した要求は重複を判定しない
- 金額は円の整数（`Math.round`）、日付は `YYYY-MM-DD`。`donations` の1件は `POST` の `donation` と同じ形
- 編集・削除のAPIは無い（画面から行う）

## 移管しなかったもの

- 明細ラボの REST API（`/api/furusato-donations`）。同名・同形では移していない。代わりに上のサーバー間API（#1877）を新設した。画面はサーバーアクション（`app/actions/furusato.ts`）
- 年次税務の画面・年次控除（#716）、既存本番データの移行（#717）
