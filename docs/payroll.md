# 給与・賞与（明細ラボからの移管）

Issue #714 で、明細ラボ（`guchi-apps/meisai-lab`）の給与・賞与の管理と給与明細PDFの取り込みを
Asset Manager へ移した。移管元は meisai-lab の develop（`e2e89e1`、2026-10-11 時点）。
統合全体の計画は親Issue #713、既存データの移行は #717（手順は `docs/meisai-lab-migration.md`）、年次税務は #716 で扱う。

## 画面

サイドバーの「給与」から入り、上部の共通タブで切り替える（`lib/nav-sections.ts` の `PAYROLL_TABS`）。

| URL | 内容 | 移管元 |
|---|---|---|
| `/salaries` | 給与一覧。年の集計カード・推移グラフ・月別/年別の一覧と項目内訳 | `/salaries` |
| `/salaries/new` | 給与の登録。上にPDF取り込みのカードが出る | `/salaries/new` |
| `/salaries/[id]/edit` | 給与の編集 | `/salaries/[id]/edit` |
| `/bonuses` ほか | 賞与の一覧・登録・編集 | `/bonuses` ほか |
| `/salaries/settings` | 支給・控除の項目と保険料率 | `/settings/items`・`/settings` の保険料率 |

ふるさと納税（#715）・年次税務（#716）もメニューを増やさず、`PAYROLL_TABS` にタブとして足す。
年別表示の「◯年の税務（準備中）」は #716 で税務画面ができたらリンクに差し替える
（`components/payroll/payroll-summary.tsx` の `TaxYearLink`）。

## 資産・Zaimとの関係

給与・賞与は資産（`Asset`）・取引（`Transaction`）・Zaimとは**独立した記録**。給与を登録しても
評価額・入金取引・Zaimの収入は作らないし、資産の画面の再検証もしない。給与の振込を資産に反映するのは、
これまでどおりZaimの自動取得か手入力で行う（二重計上を避けるため）。

## データの形（#717 の移行で崩さないこと）

モデルは `Salary`・`Bonus`・`PayItem`（移管元の `Item`）・`TaxSetting`。id は移管元と同じ cuid。

- `Salary.data` / `Bonus.data` の固定キー（`baseGrossSalary`・`overtime`・`healthInsurance` など）は移管元と同じ。
  **控除はマイナスで持つ**（年末調整・所得税(差額)の項目だけは符号をそのまま持つ）
- `data.customItemValues` は **`PayItem.id` をキーにした金額**。移行で項目の id を振り直すと、
  明細の金額がどの項目のものか分からなくなる。`PayItem` は移管元の `Item.id` のまま写すこと
- `data.itemSnapshots` は保存時点の項目定義の写し。項目の名前・種別・課税対象を変えても、過去の明細は
  写しで集計する（`lib/payroll/item-snapshot.ts`）。写しはサーバーだけが組み立て、クライアントが送った値は捨てる
- 賞与の手取額は列ではなく `Bonus.data.netAmount` に持つ
- 支給日は日付入力の値を UTC の0時として持つ。同じユーザー・同じ支給日は1件まで（論理削除した行は登録時に取り除く）

## 保存の約束

- 同じ支給日の明細がすでにあれば保存せず、理由を返す（`lib/payroll/service.ts`）。既存の明細は変わらない
- 編集画面は、明細に金額がある項目を無効・適用範囲外・削除済みでも読み込む（`lib/payroll/editable-items.ts`）。
  メモだけを直して保存しても、その項目の金額は消えない
- すべての読み書きを `userId` で絞る。他のユーザーの明細は id を知っていても読めず、書き換えられない

## 給与明細PDFの取り込み

`POST /api/salaries/import-pdf` がPDFの1ページ目から「項目名と金額」の行を読み取って返す（PDFは保存しない）。
反映先の割り当て・照合・フォームへの反映はクライアントで行い、保存は利用者が「登録する」を押したときだけ。
読み取りに失敗しても明細には何も書き込まない。手で選んだ反映先はブラウザの `localStorage`
（`asset-manager:payslip-pdf-assignments`）に端末ごとに記憶する。

賞与も同じ口・同じ解析で取り込める（#1190。`/bonuses/new` のみ、編集画面には出さない）。反映先の入力欄だけが賞与用
（賞与支給額・勤怠減額後・将来設計準備金・確定拠出年金・標準賞与額・健保・厚年・雇用保険・所得税。`lib/payroll/payslip-pdf.ts` の
`BONUS_FIELDS`）に切り替わる。支給日の「日」は前回の賞与、無ければ前回の給与の日を使う。読み取れない項目は反映先を手で選ぶ。

賞与明細の形（#1734。実物PDFではなく画面写真から配置を再現して確かめた）:

- 月は無く「2026年冬季」とだけ書かれる。冬季=12月・夏季=6月を仮の支給日にし、画面で確認を促す
- 賞与支給額は「勤怠減額後＋将来設計準備金」の内訳合計。支給額は「勤怠減額後＋将来設計準備金−確定拠出年金掛金」で、
  勤怠減額後が空欄なら「賞与支給額−将来設計準備金」とみなす（フォームと照合で同じ式）
- 「標賞 健保◯千円」は標準賞与額
- 「所得税（差額）」は同じ名前の項目が項目管理にあるときだけ自動で入る

### 年末調整・所得税(差額)の符号

この2つの項目は、フォームの値を符号そのままで保存する。**控除の項目なら正=徴収・負=還付**（他の控除は負で保存するので
向きが逆。一覧・グラフの控除合計では反転して足す）、**支給の項目なら正=還付**。税の集計は項目の種別を見て読み分ける。

PDFの解析は `unpdf`（pdf.js）。日本語の文字コードを読むための CMap を `lib/payroll/pdf-cmaps` に置いている。
`public/` に置くとPWAの事前キャッシュ（serwist）に約430KB載るため、デプロイ資材に含まれる `lib/` の下にした。

## 給与明細の代理登録API（#791）

AIDE/MCPが、本人が指定した1件の給与明細PDF（メール添付）を、本人の承認を挟んで給与へ登録するための口。
画面の取り込みと同じ解析（`readPayslipPdf`）・割り当て（`suggestDestination`・`buildFormValues`）・
金額の計算（`lib/payroll/salary-payload.ts` の `buildSalaryPayload`。給与フォームも同じ関数で保存内容を作る）を使い、
別の金額解釈を作らない。判定は `lib/payroll/agent-import.ts`、DBとの処理は `lib/payroll/agent-import-server.ts`。

| メソッド・パス | 内容 |
|---|---|
| `POST /api/salaries/agent/preview` | PDFを読み、保存する内容・照合結果・保存を止める理由を返す。**給与・資産には書かず、承認待ちの記録（`SalaryAgentApproval`）だけを書く**（#798） |
| `GET /api/salaries/agent/approvals/[previewId]` | 画面での承認状態（`pending`/`approved`/`rejected`/`consumed`/`expired`）を読む。状態とIDだけで、金額・氏名は返さない（#798） |
| `POST /api/salaries/agent/commit` | **画面で本人が承認した**プレビューと同じ内容なら登録する |
| `GET /api/salaries/agent/[id]` | 登録後に実レコードを照合する読み取り専用の口 |

読み取りの2本は、IDが cuid の形式でないとセッション検証の対象のまま（`lib/public-paths.ts`）で、未ログインの呼び出しには
ログイン画面へのリダイレクトではなく404（`{ "status": "not_found" }`）を返す（#1924）。

### 認証と所有者

- `Authorization: Bearer <SALARY_AGENT_SECRET>`。issue-deckの共有トークン `ASSET_MANAGER_SALARY_AGENT_SECRET` があれば
  そちらを優先する。**`ZAIM_SYNC_SECRET` では通らない**（給与専用の権限に分けている）
- **AIDEは共有トークン `ASSET_MANAGER_SALARY_AGENT_SECRET` だけを読み、環境変数へは倒れない**（#799）。
  共有トークンが無いとAIDEは通信せず `not_configured` を返すため、`SALARY_AGENT_SECRET`（1Passwordの
  `op://apps/asset-manager/salary-agent-secret`）と**同じ値**を共有トークンへ登録しておく。値を変えるときは
  両方を揃える（issue-deckの`PUT /api/shared-tokens`）。
- 登録先は環境変数 `SALARY_AGENT_USER_EMAIL`（1件）のユーザーに固定。リクエストから userId は受け取らない。
  未設定・該当なしは 503 `owner_not_configured`
- 明細ラボからの切替（`MEISAI_LAB_CUTOVER=1`）前は、他の給与の画面と同じく 404
- `/api/salaries/agent/` の上の4本はセッション検証から外している（`lib/public-paths.ts`）。接頭辞では外さないため、ルートを足すときは1本ずつ登録する（#1899）。守りは route 側のBearerだけ

### 送るもの

PDFはbase64（`pdfBase64`、2MBまで）で送り、エージェント側で抽出した金額は受け取らない。PDFはメモリ上で読むだけで保存しない。
`source` はメールの安定ID（`mailbox`・`messageId` 必須、`uidValidity`・`uid` は任意）で、DBにはそのSHA-256だけを
`SalaryAgentImport.sourceKey` として残す。**パスワード付きのPDFは受け付けない**（422 `needs_password`）。
パスワードをチャットやAPIで受け渡さず、本人が `/salaries/new` で取り込む。

### プレビュー → 承認 → 保存

`approved: true` の引数は承認の証拠にならない（LLMでも付けられるため）。承認は Asset Manager の**ログイン済みの画面**で本人が記録し、
commit はその記録だけを根拠にする（#798）。

1. `preview` に `{ pdfBase64, source }` を送る。返り値の主なもの
   - `previewId`・`approvalPath`（承認画面 `/salaries/agent/approvals/[previewId]`）・`approvalReadPath`（承認状態の読み取り）
   - `salaryDate.candidate`: PDFの年月＋前回の支給日の「日」から**推測した**支給日。`confirmed` は常に false
   - `lines`（項目ごとの反映先）・`unassignedLabels`・`totals`（計算値・PDFの総支給/差引支給・差）
   - `blockers`: 保存を止める理由（年月不明・未割当・基本給なし・合計行なし・合計不一致）
   - `existing`: 同じメールで登録済みの明細・推測した支給日と同じ日の明細・同じ月の明細
   - `previewToken`（30分有効。`pid` に previewId を含む）・`contentHash`・`canSave`
2. 本人が `approvalPath` を開き（要ログイン）、内容を確かめて**支給日を確定**し「承認して登録する」または「却下する」を押す。
   `blockers` や登録済みがあるプレビューは承認できない。承認は1回限り・30分以内・内容ハッシュに紐付く。
   **「承認して登録する」を押すと、その場で給与へ登録して承認を `consumed` にし、取込明細の詳細へ移る**（#2034）。
   PDFは保存していないため、preview で控えた保存内容（`summary.payload`）を使う。反映先の項目定義（id・種別・課税対象）が
   変わっている・登録済み・同じ支給日がある場合は登録せず、プレビューのやり直しを案内する
3. AIDEは `GET approvalReadPath` で状態を読む（`approved` になるまで commit しない）。画面で登録済み（`consumed` で、
   同じメールの有効な取込明細がある）は `approved` を返す。AIDEは `approved` のときだけ commit を送るため。
   明細を削除したあとは `consumed` を返し、作り直さない
4. `commit` に `{ pdfBase64, source, previewToken, previewId }` を送る（`salaryDate` は任意。付けるなら承認時の日付と同じこと）。
   同じメールから登録済みなら、承認の状態やトークンの期限（署名は検証する）を見る前に `already_imported` を返す（画面で登録した場合はここで終わる）。
   そうでなければ、PDFを読み直して内容ハッシュを作り直し、トークン・承認の記録と違えば 409 `preview_mismatch`。
   **保存する支給日は、承認画面で本人が確定した日付**

承認の記録は `(userId, sourceKey)` ごとに1行で、同じメールを再 preview すると新しい承認待ちへ置き換わる（前の承認は無効。行は増えない）。
画面に出す金額入りの要約（`summary`）は、却下・消費・期限切れのときに消す（期限切れは次の preview 時の掃除）。PDFは保存しない。
保存と同じトランザクションで承認を `consumed` にするため、同じ承認では二度保存できない。ログに残すのは previewId・状態だけ。

| commit の結果 | HTTP | 内容 |
|---|---|---|
| `created` | 201 | `salaryId`・`readPath`（`GET /api/salaries/agent/[id]`）・`contentHash` |
| `already_imported` | 200 | 同じメールから登録済み。既存の `salaryId` を返し、何も書かない |
| `date_conflict` | 409 | 同じ支給日の明細がある。既存の `salaryId` を返し、上書きしない（直すのは画面の編集） |
| `blocked` | 422 | `blockers` があるため保存しない。`manualImportPath` へ案内する |
| `approval_required` / `salary_date_invalid` / `preview_invalid` | 400 | `previewId` なし・不一致など |
| `approval_not_granted` | 409 | 画面でまだ承認されていない |
| `approval_rejected` / `approval_consumed` | 409 | 却下された・すでに使われた承認 |
| `preview_expired` / `preview_mismatch` | 409 | プレビューからやり直す（承認した支給日と違う `salaryDate` も `preview_mismatch`） |
| `forbidden` | 403 | 別のユーザーに発行したプレビュー |

再送・タイムアウト後の再試行・並行した同じ依頼は `already_imported` になる（`SalaryAgentImport` の
`(userId, sourceKey)` 一意制約と、明細と同じトランザクションでの作成）。登録した明細を本人が削除したあとに
同じメールを送り直すと、登録し直せる。

### 取込明細の画面（#2034）

`/salaries/agent`（給与のタブ「取込明細」）は、代理登録の記録（`SalaryAgentImport`）がある給与だけを一覧・詳細で出す。
支給日前は「支給日前」を付ける。給与・賞与の一覧・グラフ・集計にも支給日に関係なく含める。
詳細の記載項目は取込時点の控え（`SalaryAgentImport.statement`。`lib/payroll/statement.ts`）で、あとから給与を編集しても
変わらないため、金額・項目が違えばその旨を出す。控えの無い #2034 より前の取込は、保存済みの給与の値から内訳を出す。
取込元がMorrowかClaudeかは区別できない。

### 機微情報

ログに残すのは明細のID・状態・エラー名だけ。金額・項目名・PDF・Bearerの値は出さない（`runSalaryAgent` は
Prismaのエラーも名前だけを出す。Prismaのエラー文は引数の値を含みうるため）。

**pdf.js（`readPayslipPdf`）は渡したバイト列を読み取り中に転送（detach）して空にする。** 読み取ったあとで
同じ `Uint8Array` からハッシュを取ると、どのPDFでも空データのハッシュになり、すり替えを検知できない
（#791 の実装中に実際に踏んだ）。PDFのハッシュは読む前に取る。

## 移管しなかったもの

- 給与の住民税欄の自動計算の目安。移管元は年次税務データ（確定申告・控除）から算出しており、そのモデルは #716 で移す。
  それまでは住民税を手入力する
- 年次税務・ふるさと納税・確定申告の画面（#715・#716）
