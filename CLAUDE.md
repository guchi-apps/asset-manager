# asset-manager 固有ルール

このリポジトリで作業する Claude Code エージェント向けのルールを記載する。

**GitHub Actions 上での実行は、このリポジトリをチェックアウトしたワークツリーしか参照できない。**
したがって無人実行でも守られる必要があるルールは、このファイルに明文化しておく必要がある。

## 検証コマンド（**命名が紛らわしいので必ず確認する**）

このリポジトリは、他のアプリと `build` 系の命名が**逆**になっている。取り違えると
無人実行・CIが環境不足で落ちる。

| コマンド | 中身 | 用途 |
|---|---|---|
| `npm run build` | `next build --webpack` | **ラッパー無し。CI・無人実行はこちら** |
| `npm run build:local` | `bash scripts/with-local-env.sh npm run build` | ローカル用。`.env` を要求する |
| `npm run check` | `lint && typecheck && build:local` | **ローカル用**（`build:local` を含む） |

無人実行で使うのは次の3つ。

| 目的 | コマンド |
|---|---|
| Lint | `npm run lint` |
| 型チェック | `npm run typecheck` |
| ビルド | `npm run build` |
| テスト | `npm test`（`node --import tsx --test` で `lib/*.test.ts` を実行） |

サブPCでCIと同じ「`prisma db push` → ビルド」を通すには `npm run verify:build`（専用の検証DB `asset_manager_verify` を使う。作成は初回のみ `npm run db:setup:verify`。`.env` 不要）。詳細は `docs/release-verification.md`。

**`npm run check` は使わない。** `build:local` を含むため、ローカルの `.env` が無い環境では落ちる。

### `npm test` は対象を明示列挙している（**足し忘れ・消し忘れが黙って通る**）

`scripts.test` は `node --import tsx --test lib/a.test.ts lib/b.test.ts ...` と対象を並べており、
**node は存在しないファイルを黙って読み飛ばして終了コード0を返す**。そのため

- テストファイルを削除・改名して列挙を直し忘れても、テストは成功したまま
- テストファイルを追加して列挙に足さなければ、一度も実行されない

`lib/*.test.ts` を追加・削除・改名したら、必ず `package.json` の列挙も同時に直し、
実行件数（`ℹ tests <n>`）が想定どおり増減したかで確かめる（実例: #302）。

### スキーマを変えたら `db push` と マイグレーションSQL の**両方**を用意する

ローカルの `asset_manager_dev` はmigrateのベースラインが無く、`prisma migrate deploy` は
`Error: P3005 The database schema is not empty.` で落ちる。ローカルでの確認は
`bash scripts/with-local-env.sh npx prisma db push`（CIも `db push --accept-data-loss`）。

**ただし本番のデプロイは `prisma migrate deploy`。** `db push` はマイグレーションを生成しないため、
`prisma/migrations/<timestamp>_<name>/migration.sql` を手で置かないと**本番のデプロイだけが失敗する**。
ローカルとCIが通っていることは、本番へ出せることの根拠にならない（実例: #302）。

**`asset_manager_dev` は全worktreeで共有している。** スキーマを変えたブランチで `db push` しても、別のworktreeの
セッションが自分のスキーマ（developのもの）で `db push` し直すと、足したカラムは黙って消える（実例: #970。
`db push` の数分後に開発サーバーが `P2022 The column ... does not exist` で落ちた）。画面確認の直前に
`db push` し直し、確認が終わったら `git show origin/develop:prisma/schema.prisma` を一時ファイルへ書き出して
`--schema` で `db push` し、developのスキーマへ戻しておく（ほかのセッションの開発サーバーを落とさないため）。

**マイグレーションSQLを足したら `npm run verify:migrate` を通す**（#1637）。本番のマイグレーション用ユーザーと同じ権限（CRUD＋CREATE/ALTER/INDEX/DROP/REFERENCES）で空DBへ全履歴を流す。`CREATE TEMPORARY TABLES`・`TRIGGER`・`LOCK TABLES` などを使うと、ローカルとCIの root では通っても本番が `1044` で落ちる。CIも同じ権限で流す。初回は `npm run db:setup:migrate-verify`。詳細は `docs/release-verification.md`。

CI（`.github/workflows/test.yml`）は Lint → `prisma db push --accept-data-loss` → `npm run build`
の順に実行している。Nodeは `'20'`。

### worktreeで最初に検証するとき（**2つとも既知の初期状態で、壊れているのではない**）

- **`npm run typecheck` の前に `npx prisma generate` を実行する。** Prisma Clientが未生成の
  worktreeでは、`lib/receipt-service.ts` の `Parameter 'row' implicitly has an 'any' type` や
  `lib/valuation-change.ts` の `Module '@prisma/client' has no exported member 'TransactionType'`
  といった、**自分の変更と無関係なファイル**の型エラーが十数件出る。原因が分かりにくいが、
  `npx prisma generate` を1回流せば全部消える。CIは `prisma db push` が生成を兼ねるので出ない
- **Supabaseの実値が無くても、開発用ログイン導線でログインの背後の画面を確認できる**（#523・#550）。
  `npm run dev`（`scripts/next-dev.sh`）は `NEXT_PUBLIC_SUPABASE_*` が空ならプレースホルダーを
  補い、`CI_LOGIN_BYPASS_SECRET` が無ければランダム生成して `.env.local` へ追記する。
  `http://localhost:9577/login` の「開発用ダミーユーザーでログイン」へそのシークレットを入れて
  押す（`POST /api/dev/login`）と、固定IDのダミーユーザーをローカルDBへ作り、専用Cookie
  （`asset-manager-dev-auth`）を発行する。`middleware.ts` と `getCurrentUser()` が
  そのCookieを見るため、Supabaseへ通信せずに保護ページが開く。
  `NODE_ENV=production` では常に無効（404）。実装は `app/api/dev/login/route.ts`・`lib/dev-auth.ts`、
  手順は `docs/supabase-local-testing.md`。`auth-dev-login` skill の「導線を使う」手順がそのまま使える。
  **導線が無いと判断して画面確認を諦めたり、同じ導線を追加するIssueを起票したりしない**

### サーバーアクションはローカルDBに対して直接実行して確かめられる（実例: #356）

`app/actions/*.ts` は `getCurrentUserId()`（Supabase）と `revalidatePath`（`next/cache`）を
呼ぶため、素の `tsx` から呼ぶと `cookies` was called outside a request scope で落ちる。
画面から辿らなくても、**ESMのローダーフックでその2つだけを
差し替えれば、実物のアクションをローカルDB（`asset_manager_dev`）に対してそのまま動かせる**。

```js
// hook.mjs（tsx より後に register するため、load には解決済みURLが渡る）
export async function load(url, context, next) {
  if (url.endsWith('/lib/auth.ts')) return { format: 'module', shortCircuit: true,
    source: `export const getCurrentUserId = async () => globalThis.__TEST_USER_ID ?? null;
             export const getCurrentUser = async () => null; export default {};` }
  if (/node_modules\/next\/cache\.js$/.test(url)) return { format: 'module', shortCircuit: true,
    source: `export const revalidatePath=()=>{};export const revalidateTag=()=>{};
             export const updateTag=()=>{};export default {};` }
  return next(url, context)
}
// register.mjs: import { register } from 'node:module'; register('./hook.mjs', import.meta.url)
```

```bash
bash scripts/with-local-db-env.sh node --import tsx --import ./register.mjs verify.ts
```

- **`resolve` ではなく `load` でURLを見る。** `--import tsx` のフックが先に走って `@/lib/auth` を
  ファイルURLへ解決してしまうため、`resolve` で元の指定子を待っても来ない
- **外部サービスを叩くモジュールも同じ方法で差し替えられる**（実例: #383）。`lib/zaim-aide-money.ts`・
  `lib/zaim-aide-refresh.ts` を返り値だけ返すモジュールに置き換えれば、Zaim・AIDEへ一切アクセスせずに
  「AIDEが未巡回」「AIDEが不通」といった**再現しにくい状況をそのまま作れる**。
  差し替えるモジュールは、呼び出し側が `import` している名前をすべて export しておく。
  **一部の関数だけ差し替えたいときも `export * from "<元のURL>?real"` で残りを流用してはいけない**
  （実例: #445）。`lib/*.ts` は tsx がCommonJSとして読むため、CommonJS側から見ると `export *` と
  同名の明示的な export が並んだときに**元の関数のほうが見える**（差し替えが黙って効かない）。
  `import * as real from "<元のURL>?real"; export const { a, b } = real` のように、残す名前を
  列挙して明示的に export する
- **`getFinancialSnapshot` を通る経路（`app/actions/rebalance.ts` など）は、`next/cache` の差し替えに
  `export const unstable_cache=(fn)=>fn;` も要る**（実例: #405）。上の雛形の3つだけでは
  `unstable_cache is not a function` で落ちる
- **`app/actions/receipts.ts` は `getCurrentUserId` ではなく `getCurrentUser()` の `email` を
  `ZAIM_SYNC_USER_EMAIL` と照合する**（実例: #455）。上の雛形のままでは全アクションが「ログインが必要です」を
  返すので、`getCurrentUser` も `{ id, email }` を返すように差し替え、実行時に
  `ZAIM_SYNC_USER_EMAIL=<そのemail>` を渡す
- 検証用のユーザー・カテゴリを作って最後に消せば、既存データを汚さない。ただし **`Asset`→`Category` は
  カスケードしないので `user.delete` が `P2014` で落ちる**。`Asset` → `Category` → `User` の順に消し、
  `AllocationTarget` はローカルDBではユーザー削除で消えないので `userId` で消す（実例: #405）
- **変更前のコード（`git show HEAD:<path>`）でも同じスクリプトを流す。** 直したつもりの不具合を
  そもそも再現できていなかった、を防げる

## `middleware.ts` の `getUser()` は `error` を見ないと通信不達を未ログインと誤判定する（実例: #316）

`supabase.auth.getUser()` は毎回 Supabase Auth サーバーへ通信するため、通信不達・5xx・
レート制限(429)で失敗した場合も戻り値は `user: null` になる（＝本当に未ログインの場合と
区別がつかない）。`error` を見ずに `!user` だけで「未ログイン」と判定すると、通信が不安定な
とき（**PWAは起動のたびにネットワークスタックがコールドスタートするため、特に陥りやすい**）に
ログイン済みユーザーを誤って `/login` へ戻してしまう。

`error.name === "AuthRetryableFetchError"`（通信不達・5xx）または `error.status === 429` の
ときはリダイレクトせず、一時的なエラー画面（503）を返す（`middleware.ts` の
`isAuthUnreachable()` / `serviceUnavailable()`）。同じ対策は `car-care` / `dayspan` /
`trainroute` にも入っている。

## Zaim公式APIは使わない（2026-12-07終了。実例: #788）

Zaim公式API（`api.zaim.net`、OAuth 1.0a）は2026-12-07に停止し、後継APIは無い。クライアント
（旧 `lib/zaim-api.ts`・`lib/zaim-oauth.ts`）と検証スクリプトは撤去済み。**Zaimの明細はAIDEが巡回した
Web版の一覧（`lib/zaim-web-source.ts`）だけから読む。**
**Zaimへの登録・編集（AIDEのWeb版経路での明細登録・内訳の書き戻し・メモの書き換え）と置き換えの運用は #823 で廃止した。**
レシート・メールは家計簿（`lib/ledger-receipt-service.ts`）へ登録する。Zaimへ書き込む実装を足さない。
カテゴリ・内訳・口座のマスタ（`ZaimGenre`・`ZaimAccount`）は取り込めなくなり、取り込み済みの行を
使い続けている。棚卸しと、API由来データ・認証情報の削除計画は `docs/zaim-api-shutdown.md`。

## 口座と残高の正本はAsset Manager。Zaim・MEは口座へ紐付ける取得元（#2187）

Zaimからマネーフォワード MEへ移行中。**ZaimやMEにあるものを基準に機能を作らず、Asset Managerの口座ごとに何を取るかを紐付ける。**
現金・借金・ポイントはAsset Manager側で持ち、銀行・カードの明細と残高、証券の評価額だけを取得元から取る。
Zaimだけを読む処理を新しく足さない。名前にzaimが付くコード・ジョブ・環境変数はMEも使うものがあるので、消す前に
`docs/zaim-to-moneyforward.md` の「止めたあとも残すもの」を見る。

## AIDE・Zaim連携で2度踏んだ落とし穴（実例: #335）

**AIDEの `POST /api/zaim/payment/web` はカテゴリ・内訳を「名前」で受け取る。**
公式API経由の `POST /api/zaim/payment` は `categoryId` / `genreId` を取るが、Web版の口が
操作するのは入力画面で、画面はIDを受け取らない。同じAIDEでも口によって違う。
IDで送っていたあいだ、レシートのZaim登録は内訳が何であれ400
「categoryName（カテゴリ名）が必要です」で必ず失敗していた。
**このリポジトリだけを見ても気づけない。** AIDE側（`guchi-apps/aide` の
`src/core/connectors/zaim/web-payment.ts`）の受け口を読んで、送る本文と突き合わせる。

**Zaimのマスタで無効を表す `active` は `-1`。`0` は返ってこない。**
`active !== 0` で有効判定をすると、削除・非表示にした項目が全部有効として保存される
（実測で内訳199件中125件、口座135件中103件）。内訳が `active: 1` でも、属するカテゴリが
`-1` なら入力画面には出ないので落とす。詳細は `docs/receipt-import.md`。

## 本番はMariaDB、ローカル・CIはMySQL 8.0（実例: #930）

`$queryRaw` / `$executeRaw` に**MySQL 8.0にしか無い構文を書くと、ローカルもCIも通って本番だけが落ちる**。
#917 で口座の共有ロックを `SELECT ... FOR SHARE` で書いたところ、本番では取引の保存がすべて
`1064 ... near 'SHARE'` で失敗した。共有ロックは両方が受け付ける `LOCK IN SHARE MODE` で書く
（`lib/ledger-account-lock.ts`）。`FOR UPDATE` は両方で通る。生SQLを足すときは、MariaDBの文書でも
その構文があるかを確かめる（ほかに `NOWAIT`・`SKIP LOCKED` の位置、CTE・ウィンドウ関数の版、JSON関数の差に注意）。

## `NULL` を入れた行は `notIn` の後始末で消えない（実例: #388）

`AllocationTarget` の「未分類をリバランスから外す」指定は、どの選択肢にも紐づかないため
`tagOptionId` が `NULL` の行として持つ。このとき、選択肢を保存し直したときの後始末
（`app/actions/tags.ts` の `allocationTarget.deleteMany({ tagGroupId, tagOptionId: { notIn: [...] } })`）は
**この行を消さない**。MySQLの `NULL NOT IN (...)` は真ではなく `NULL` になり、`WHERE` に一致しないため。
未分類の指定が選択肢の増減で消えないのは都合が良いが、**「`notIn` で全部消えるはず」と読むと外す**。

同じ理由で `@@unique([userId, tagOptionId])` も防波堤にならない（MySQLのUNIQUEは `NULL` の重複を許す）。
軸ごとの重複防止は保存側の「`deleteMany` → `createMany` で作り直す」に閉じている
（`app/actions/rebalance.ts` の `saveAllocationTargets`）。タググループごと消す `deleteTagGroup` は
`tagGroupId` だけで消すので、未分類の行も一緒に消える。

## Claude の構造化出力（`output_config.format`）は JSON Schema の一部しか受け付けない（実例: #397）

`type: "array"` に `maxItems` を付けると、リクエスト全体が
`400 output_config.format.schema: For 'array' type, property 'maxItems' is not supported` で落ちる。
件数の上限は `description` で伝え、応答を受けた側の正規化（`lib/rebalance-advice.ts` の `normalizeAdvice`）で
切る。`enum`・`required`・`additionalProperties: false`・`type: ["object", "null"]` は通る。

**型の配列（`type: ["integer", "null"]`）と `enum` を併せると、リクエスト全体が
`400 Invalid schema: Enum value 13 does not match declared type '['integer', 'null']'` で落ちる**（実例: #1041。
文字列の `["string", "null"]` でも同じ）。この形で書いていたカテゴリidのスキーマのため、レシート画像・メールの解析と
商品名のAI分類が全件「AIの解析に失敗しました (HTTP 400)」になっていた。null を許す enum は
`anyOf: [{ type: "integer", enum: [...] }, { type: "null" }]` で書く（`lib/receipt-analysis.ts` の `buildCategoryIdProperty`）。

**スキーマは単体テストでは検証できない**（テストは `fetch` をスタブしているため、APIが何を拒むかは
分からない）。スキーマを足したり変えたりしたら、CLAUDE.md の「サーバーアクションはローカルDBに対して
直接実行して確かめられる」の方法で**実際のAPIへ1回は投げる**（1回あたり数円〜十数円）。

## 「直近30日の値動き」は30日以上前の記録が無いと出ない（実例: #397）

`lib/map-categories.ts` の `monthlyChange` は「最新の記録」と「**30日以上前**の記録のうち最新のもの」の差で、
30日以内の記録しか無いカテゴリでは `monthlyChangeDays` が `undefined` になる（新しく作った資産・
取り込み直後の資産で起きる）。一方 `dailyChange` は「直前の記録」との差で、`dailyChangeDays` に
何日ぶんかを持つ。AIへ渡す文脈（`app/actions/rebalance-advice.ts` の `pickChange`）は monthly が無ければ
daily を使い、どちらも「N日ぶん」として渡す。上の「評価額の記録は日次で揃わない」と同じ理由で、
どちらの差も1日ぶんの変動として扱ってはいけない。

## 評価額（`Asset`）は取引に付随しない独立した記録（実例: #343・#356）

`Asset` は「カテゴリ×日で1行」に upsert される（`lib/valuation-change.ts` の
`planAssetSnapshotWrite`）。**Zaimの自動取得が入れた行と、手入力の取引に付けた評価額は同じ1行を
共有する**ため、どちらが作った行なのかは見分けられない。取引・評価額とも記録時刻は
`normalizeRecordDate`（JST 12:00）に丸められるので、`recordedAt` も完全に一致する。

したがって**取引の削除・日付変更で `Asset` を消してはいけない**。#356 までは
`deleteHistoryItem('tx', id)` が `asset.deleteMany({ categoryId, recordedAt })` を無条件で実行して
おり、Zaimが記録した評価額が一緒に消えていた。現在はどちらの操作も `Transaction` だけを触り、
残った評価額は履歴に「評価額更新」の行として現れるので個別に消せる
（`app/actions/assets.ts`）。`Asset` を消してよいのは、評価額の行そのものを削除・日付変更した
ときだけで、`where` には必ず `id` と `userId` を入れる。

同じ理由で、取引と一緒に評価額を保存する経路も `asset.create` ではなく
`planAssetSnapshotWrite` を通す（`create` するとZaimの行と二重になる）。既存の値を書き換える
ことになる場合は `needsConfirmation` が返るので、呼び出し側は上書き確認を出して
`confirmOverwrite` を渡し直す。

機械が作った取引を取り消す導線は、いまも取引だけを消す専用の口を用意する
（例: `lib/recurring-deposit.ts` の `cancelRecurringDeposit`）。対象の取引を id で特定でき、
履歴画面の実装に依存しないため。

## 評価額（`Asset`）の記録は日次で揃わない（実例: #343）

「前日との差」を前提にした計算は落ちる。Zaimの自動取得は連携口座の最終更新が記録日より前なら
保存を見送り（`lib/zaim-sync-policy.ts` の `staleSource`）、書き戻せるのも1日ぶんまで
（`lib/zaim-freshness.ts` の `ZAIM_BACKFILL_MAX_DAYS = 1`）。投信の口座は土日に更新されないため、
**どの月にも必ず記録の穴が空く**。

日次系列を扱うときは「前日」ではなく**直近の記録**と比べ、何日ぶんの差なのかを持ち回ること。
穴をまたいだ差には複数日ぶんの値動きが混ざるため、それを1日ぶんの変動として扱うと必ず誤る。
詳細は `docs/zaim-auto-sync.md`。

## 投資資産の分類（`TagGroup`）はコードで固定している（実例: #1617）

分類は「資産クラス・投資口座・NISA・企業型DC」の4つで、定義は `lib/fixed-tag-groups.ts`。`TagGroup.key` で識別し、
`getTagGroups()` が足りない分類を作り、key の無い行は返さない。ユーザーが編集できるのは選択肢（`saveTagOptions`）と
資産の割り当て（`updateAssetTagMappings`）だけで、分類の追加・削除・改名・並び替えの口は無い。**分類を足す・外すときは
定義を直し、既存データ（`CategoryTag`・`TagOption`・`AllocationTarget`）の扱いをマイグレーションで決める。**
`relationMode = "prisma"` で外部キーが無いため、`TagGroup` を消しても子の行は消えない。マイグレーションでは子から順に消す。

**資産の種別も画面では選ばない**（#1617）。資産はすべて投資資産として数え、`isCash` は損益0の扱いにだけ残っている。
下の #344 の節は、フラグの持ち方の説明として読む。詳細は `docs/account-purpose.md`。

## 資産の種別は `isCash` / `isLiability` の2つのフラグで表す（実例: #344）

画面では「投資 / 現金・預金 / 負債」の3択だが、DBは `Category.isCash` と `Category.isLiability`
の組み合わせで持つ。変換は `lib/asset-breakdown.ts` の `categoryKind` に寄せてあるので、
`isCash ? ... : ...` の2分岐を新しく書かないこと（負債が現金として数えられる）。

**`isLiability` は v2.0.0（2026-05-05「負債機能を削除し、取得原価をダッシュボードに表示」）で
画面の導線が外され、#344 まで `saveCategory`・`mapCategoriesFromRows`・`getCategoryDetails` が
`isLiability: false` を固定で返していた。** カラムもフィルタ（`!c.isLiability`）も残っていたため、
「実装済みに見えて実は一度も true にならない」状態だった。同じ形の機能を疑うときは、
カラムの有無ではなく**書き込む側が固定値を入れていないか**を見る。

**負債の評価額はマイナスの金額で持つ。** Zaimの残高一覧はクレジットカード・借入・奨学金を
マイナスで返す（`lib/zaim-aide.ts` の `ZaimBalance.amount`）ため、符号を変えずにそのまま保存できる。
そのぶん、合計を出すときは「総資産に負債を足してはいけない」ことに注意する
（`computeAssetBreakdown` の `totalAssets` は負債を含まず、`totalLiabilities` だけが正の値で返る）。

## `type="date"`のinputは、baseに列指定の無いCSS Gridだとはみ出す（iOS Safari、実例: #440）

iOS Safariの`<input type="date">`は、`min-width: 0`を指定していても内部のネイティブUI
（年月日のサブフィールド）分の最小コンテンツ幅を要求し、親のCSS Gridのトラックをそのぶん
押し広げる。`components/ui/input.tsx`のInputコンポーネントは全typeに`w-full min-w-0`を
一律に付けているが、これは効かない。

`grid gap-3 sm:grid-cols-2`のように**`sm`未満（base側）に列指定が無いgrid**は、暗黙トラック
（`grid-auto-columns: auto`）になり、コンテンツの最小幅でそのまま広がる。iPhone15
（論理幅393px）は`sm`（640px）未満なので該当し、`type="date"`の枠だけ他の入力欄より
広がって画面外へはみ出す。`sm:grid-cols-2`側は`minmax(0, 1fr)`になるため広い画面では
起きない。

対策は**base側にも`grid-cols-N`を明示する**（例: `grid-cols-1 sm:grid-cols-2`）。
TailwindのCSS Gridユーティリティは列指定があると`minmax(0, 1fr)`になり、`min-width`の
制約がトラックに直接乗るため、コンテンツがそれより広くてもトラック自体はコンテナ幅を
超えない。`components/receipts/receipt-editor.tsx`の「レシート」カード内グリッドで修正
（#440）。同じ`type="date"`を使う`app/assets/[id]/page.tsx`は単独カラムの`flex`内なので
この問題は起きない。

**列指定があっても、grid項目（`grid`の直接の子）に`min-w-0`が無いと、まだはみ出す**（実例: #525）。
grid項目の既定は`min-width: auto`で、日付欄の最小幅までアイテム自体が広がってトラックを超える。
`components/subscriptions/price-fields.tsx`は`grid-cols-1 sm:grid-cols-3`と列指定済みだったのに、
スマホで「この金額の適用開始日」だけ枠を超えていた。項目側にも`min-w-0`を付ける
（`flex min-w-0 flex-col gap-1.5`）。**#525の修正はiOS Safariの実機で確かめていない**（原因は#440と
同型と判断してコードで対処した）。同じ症状が残るなら、次はInput側の`appearance`を疑う。

**`components/ui/dialog.tsx` の `DialogContent` も `grid` なので同じ型で崩れる**（実例: #1037。口座の編集ダイアログがスマホで
横スクロールした）。列指定が無いと暗黙の列が中身の最小幅まで広がるため、基底クラスに `grid-cols-[minmax(0,1fr)]` を入れてある。
外さないこと。

## 横スライドで切り替えるペインは、スライド途中のフォーカスで枠ごとずれる（実例: #1651）

取引ダイアログ・品目シート（`components/ledger/entry-form-dialog.tsx`）は、編集画面と選択ページ（`PickerFrame`）を
1つの枠に重ね、`translate-x` のスライドで入れ替える。枠が `overflow-hidden` だと、**スライド途中に枠内の要素へ
`focus()` するとブラウザが枠そのものを横スクロールし、スライドが終わってもずれが残る**（`overflow: hidden` は
利用者にはスクロールできないが、フォーカス・`scrollIntoView` ではスクロールされる）。選択ページへ移って50ms後に
「戻る」へフォーカスしていたため、カテゴリや支払い口座を選ぶたびに、たまに画面が左へずれ、右に控えている
（`inert` で操作できない）別の選択ページがのぞいて固まったように見えていた。
枠は `overflow-hidden supports-[overflow:clip]:overflow-clip` でスクロールできなくし、フォーカスは
`focus({ preventScroll: true })` で移す。同じ作りのペインを足すときは両方を守る。

## 日付だけの文字列（`YYYY-MM-DD`）を `new Date` に通すと JST 09:00 になる（実例: #443）

`new Date("2026-09-11")` は**UTCの0時**として解釈されるため、JSTで表示すると `09:00` が付く。
#432 で詳細画面の購入日時を `YYYY-MM-DD`（`toJstInputValue`）で返すようにしたあと、「反映待ち」カードが
`formatJstDate(detail.purchasedAt, hasJstTime(detail.purchasedAt))` のままだったため、
時刻を持たない購入日が「2026/09/11 09:00」と表示されていた（`hasJstTime` も 09:00 を「時刻あり」と判定する）。
日付だけの値は Date を通さず文字列のまま整形する（`components/receipts/replace-targets.tsx` の `formatDayKey`）。
`formatJstDate` / `hasJstTime` に渡してよいのは、ISO8601の時刻付きの値（`ReceiptSummary.purchasedAt` など）だけ。

## ファイルの改行コード（**編集前に必ず確認する**）

`.gitattributes` が LF に固定しているのは `*.sh` / `*.tpl` / `docker-compose.yml` /
`.env.1password.tpl` だけで、`*.ts` などは**コミットされている改行コードのまま**。
実際に `lib/valuation-change.ts` と `lib/discord-alert.ts` のように、同じディレクトリ内でも混在している。

sed・python・ヒアドキュメントでファイルを丸ごと書き直すと改行コードが LF へ寄り、
中身は数行しか変えていないのに**全行が差分になる**（実例: #241 で 3 行の変更が 127 行の差分になった）。
書き直す前に `file <path>` で確認し、CRLF のファイルは書き戻したあとに改行コードを復元して
`git diff --stat` が想定どおりの行数かを確かめる。

`.github/workflows/*.yml` は特に注意する。ファイル全体が CRLF なのは問題ないが、
`- "CI\r"` のように**引用符の内側に1文字だけ** CR が入ると YAML として読めなくなり、
GitHub はジョブを1つも作らないまま即失敗する run を記録する
（`gh run view` も「This run likely failed because of a workflow file issue」としか出さず、
ログが残らない）。CRLF のファイルから値を引いて YAML へ差し込むときは `tr -d '\r'` を通し、
`grep -c $'\r' .github/workflows/*.yml` が 0 であることを確かめる（実例: #247）。

## 開発サーバーの止め方（**`pkill -f` は必ずポートで絞る**）

`pkill -f` はコマンドラインの全文に一致する。開発サーバーを止めるつもりのパターンが、
**セッションの `claude` プロセス**にも一致して落とす事故が2つの形で起きている。

1. **worktreeのパスをパターンにした場合。** 開発サーバーだけでなく**そのセッション自身**
   （`tmux new-session -c <worktree>` とログインシェル、Bashツールのシェル）にも一致し、
   tmuxセッションごと落ちる（実例: #269・#276）
2. **開発サーバーの起動コマンド名をパターンにした場合。** issue-deckのランチャーは起動
   プロンプトを `claude` の**引数**として渡しており、その中に
   「開発環境: http://localhost:9331（未起動・worktreeで pnpm dev を実行すると起動します）」
   の一文が入る。つまり**開発サーバーが未起動のセッションは、リポジトリを問わず `claude` の
   コマンドラインに `pnpm dev` という文字列を持っている**。`pkill -f "pnpm dev"` はそれを
   全部撃ち抜く（実例: #331。`npm run dev` でも同じ）

撃たれた側は作業が終わっていても `Pane is dead (status 143)` で落ち、issue-deckには
「セッションが異常終了しました。終了コード: `143`」とだけ出て `00.check-user` +
`01.check-blocked` が付く。撃った側のログにも何も残らないため、原因が分からない。

```bash
pkill -f "asset-manager-worktrees/issue-276"   # ダメ。セッションごと落ちる
pkill -f "pnpm dev"                            # ダメ。他リポジトリのセッションまで落ちる
pkill -f "next-server.*9276"                   # ポートで絞る
fuser -k 9276/tcp                              # でもよい
```

実例: #269 のセッションが実装途中で落ち、続きを引き継いだ #276 のセッションも後片付けで
同じ踏み方をした。2026-09-02には別リポジトリ（`issue-deck` #2738）のセッションが打った
`pkill -f "pnpm dev"` で、asset-manager #329・myroom #302・myroom #343 の3セッションが
同時に落ちている（#331）。**自分のworktreeしか壊さないとは限らない。**

## Supabaseの`user.id`は変わることがある。Userはメールの確認済み情報で付け替える（実例: #641）

共有Supabaseのユーザーが削除・再作成されると、同じGoogleアカウントでも新しい`user.id`でログインしてくる。
`supabaseUserId`が空のときだけ書き込む実装だと旧IDが残って紐付かず、**エラーを出さずに資産0件の空の画面になる**。
対応付けは `lib/account-link.ts` の `resolveAccountLink` に集約してあり、`/auth/callback` と、セッションはあるのに
Userが無いときに `app/layout.tsx` が回す `/auth/account-link` の両方が使う。付け替えの根拠は
`identities[].identity_data.email_verified`（Google）だけで、`user_metadata` は使わない。
`User.id` を保ったまま `supabaseUserId` だけを付け替え、User削除・データ初期化・Supabaseユーザー削除はしない。

**middlewareで`/login`へリダイレクトするときは、`getResponse()`のCookieを載せ替える。** 古いrefresh tokenで
更新に失敗するとauth-jsはCookieの削除を`setAll`へ渡すが、新しく作ったリダイレクト応答には載らないため、
無効なCookieが残り続けて400 `refresh_token_not_found` を繰り返す。
Supabase Authを模したローカルサーバーで実物を通す方法を含め、詳細は `docs/auth-account-link.md`。

## LLMは `lib/llm/client.ts` を通して呼ぶ。`feature` を指定し、テストは記録先を差し替える（実例: #535・#1715）

LLMの呼び出しは提供元を知らない入口 `lib/llm/client.ts`（`generateStructured`・`chooseOne`）に集約してある。
呼び出し側は用途を指定するだけで、**提供元のモジュール・モデルID・APIキーの環境変数名を直接書かない**。
提供元・モデル・単価・既定値の一覧は `lib/llm/models.ts` だけに置き、足し方は `docs/llm-providers.md`。
提供元の分岐は `Record` か網羅検査つきの `switch` で書き、「Xでなければ既定」の2択にしない。

成功した応答ごとに使用量を `AiUsageLog` へ書く（ops-dashboardが `GET /api/ai-usage` で読む）。
呼び出し箇所を足すときは `feature` を必ず渡し、`lib/ai-usage.ts` の `AI_FEATURES`・
`AI_FEATURE_LABELS` にも足す。**`fetch` をスタブするテストは `setAiUsageRecorder` で記録先を差し替える**
（既定はDBで、差し替え忘れると開発DBへ行を書く）。`finally` で `setAiUsageRecorder(null)` に戻す。
詳細は `docs/ai-usage.md`。

## 明細ラボから移した行は id ごと写してあり、`LegacyImportRecord` が対応を覚えている（実例: #717）

給与・賞与・項目・料率・控除・上書き値・寄付は、明細ラボの行を**id を変えずに**写している
（`Salary.data` の `customItemValues`・`itemSnapshots` が `PayItem.id` をキーにしているため）。これらのモデルの
id を振り直す・作り直す変更を入れると、移行の差分取り込みと切戻し（`npm run meisai:migrate`）が行を見失う。
`LegacyImportRecord` は写した時点の内容のハッシュを持ち、移行後に新アプリで直した行を旧アプリの値で巻き戻さない
判定に使う。**ハッシュの対象（`lib/meisai-migration/models.ts` の `MODEL_SPECS.fields`）には、移行元にもある列だけを
並べる**。移行先のモデルに列を足しても、ここへは足さない（移行元に無い列を入れると移行元の行が読めないか、
写した行がすべて「移行後に変更された」と判定される）。
移行元（mysql2）の `DATETIME` は `dateStrings: true` で文字列のまま受け取る。`Date` にさせるとプロセスの
タイムゾーンで解釈されて日付がずれる。手順・本番での実施状況は `docs/meisai-lab-migration.md`。

## 本番の「Service Unavailable」はPM2のメモリ上限による再起動だった（実例: #1151）

Apacheが返す503（`Apache/2.4.58 (Ubuntu) Server at asset.gucchii.com`）は、裏のNext.jsが落ちているときに出る。
#1151 では `ecosystem.config.js` の `max_memory_restart: 320M`（RAM 2GB時代の値）をRSSが常に超え、数分おきに
再起動されていた。**`--max-old-space-size` / `max_memory_restart` を下げ戻さない。** 下げたくなったら、先に
`docs/production-memory.md` の手順で本番のRSSと再起動回数を測る。

**夜間バッチ（`ecosystem.config.js` の `asset-manager-*`）は `node --import tsx` で起動し、`tsx` は dependencies に置く**（#1226）。
`npx -y tsx` は1回あたり4プロセス・約260MBを使っていた。本番は `npm ci --omit=dev` なので、`tsx` を
devDependencies へ戻すと夜間バッチが全部落ちる。常駐の `--max-semi-space-size=8` も外さない（RSS 約280→約187MB）。

**行ごとのループで、optionsを渡す `toLocale*String(…, {…})` や `new Intl.DateTimeFormat` / `new Intl.NumberFormat` を
呼ばない**（実例: #1154）。V8は呼ぶたびにICUのフォーマッタを作り、その確保はV8のヒープ上限の外（malloc）に積もる。
`getCalendarDayKey` がこの形だったため、ダッシュボードを1回開くだけでネイティブヒープが約0.9GB膨らんでいた。
フォーマッタはモジュールで1つ作って使い回す（`lib/valuation-day.ts`）。JSTの日付キーは `getCalendarDayKey` を使う。

## 本番デプロイは VPS の app-deploy-gate が行う（実例: #754）

`deploy.yml` の `deploy` ジョブは、このアプリ専用の鍵（repo secret `SSH_PRIVATE_KEY`、正は
`op://apps/asset-manager/deploy-ssh-key`）で `ssh … upload` → `ssh … env` → `ssh … deploy` の3回だけ叩く。
鍵は VPS の `authorized_keys` で `app-deploy-gate asset-manager` に結び付けられており、**任意のシェルコマンドは
実行できない**。展開・`.env` 更新・`npm ci --omit=dev`・`prisma migrate deploy`・pm2 の再起動・稼働版の照合は
gate（guchi-apps/vps の `scripts/app-deploy-gate.sh`）側の固定の手順で、置き場は `/home/github-user/apps/asset-manager`。

- **SSH 先で何かを足したくなっても `deploy.yml` には書けない。** マイグレーション直前の処理だけは
  `deploy/pre-migrate.sh` に置ける（gate がマイグレーション用の接続先で実行する）。それ以外は gate 側
  （guchi-apps/vps）の変更が要る。**`deploy/` は `deploy.yml` の tar の列挙に入れてあり、外すと gate に届かない**
  （#1633 まで入っておらず、置いても実行されなかった）。いまの `deploy/pre-migrate.sh` は、失敗で止まった
  マイグレーションの記録を条件付きで `migrate resolve --rolled-back` する（下の「本番デプロイが止まったとき」）
- **`.env` に足す値は `Send environment variables` のブロックへ1行足す。** 1行1変数で、改行を含む値は送れない
  （送る前に `::error::` で止める）。`MIGRATE_DATABASE_URL` は `.env` へ書かれずマイグレーションだけに使われる
- **gate は `.env` のキーを消せない。** 不要になった値は空文字で送り続けるか、VPS で手で消す
- Prisma CLI は devDependencies だが、`@prisma/client` の peerDependency として `npm ci --omit=dev` でも入り、
  その postinstall が Prisma Client を生成する。`prisma` を devDependencies から消す・`@prisma/client` の
  peer 設定が変わる版へ上げるときは、本番で Client が生成されなくなっていないかを確かめる
- 旧デプロイ最後の DB 疎通テスト（`scripts/test-db-connection.ts`）は gate では動かない
- organization 共通の `SERVER_SSH_PRIVATE_KEY` で VPS のシェルへ入るワークフローはもう無い（最後の `diag-cron.yml` は #803 で削除した。共通鍵は guchi-apps/vps#325 で撤去する）。**VPS 上で調べたいことがあっても、Actions から SSH でシェルを取るワークフローを足さない**（gate は通さない）

## 本番デプロイが止まったとき（実例: #1630・#1633・#1635）

**復旧は issue-deck の復旧手順に従う**（系列・`deploy-recovery/*` ブランチ・共通の手順は guchi-apps/issue-deck#5632 で整える）。
無人実行でも、このリポジトリの中だけで場当たりに直さず、まずその手順を読む。v9.0.0 では、マイグレーションの
失敗記録（Prisma P3009）を解消する処理を `deploy/pre-migrate.sh` に置いたのに、`deploy/` が配布物の tar に
入っておらず実行されなかった（#1633）。

- **復旧PRには `deploy/` を含める。** `deploy/pre-migrate.sh` を直したら、`deploy.yml` の tar の列挙に `deploy/` が
  残っていることも確かめる。main へ入って初めて本番で効く
- **失敗で止まったマイグレーションは、`pre-migrate.sh` が次の条件をすべて満たすときだけ自動で解消する**（#1636）。
  失敗の記録が1件だけ／その `migration.sql` が `-- pre-migrate: retry-safe` の行を持つ／同じマイグレーションを
  まだロールバック済みにしたことが無い。満たさなければ、理由と失敗時のログを出して終了コード1で止まる
  （gate はマイグレーションに進まない）。止まったら原因を直した修正版のマイグレーションを用意し、部分適用の
  状態を確かめてから記録を解消する（`fix_tag_groups` は #1631 で修正版にし、#1633 で解消した）
- **MySQL/MariaDB の DDL はトランザクションで巻き戻らない。** 途中で落ちたマイグレーションは部分的に適用されて
  いるため、宣言は「先頭から何度流し直しても同じ結果になる」ときだけ付ける。カラム追加は `information_schema` を
  見て無いときだけ `PREPARE` で実行する（`ADD COLUMN IF NOT EXISTS` は MySQL 8.0 に無い。例:
  `prisma/migrations/20261227120000_fix_tag_groups/migration.sql`）。`CREATE INDEX`・`DROP` も同じく存在を
  確かめてから実行する。`DELETE`・`UPDATE` は2回目に流しても結果が変わらない条件で書く。満たせないなら宣言しない。
  `fix_tag_groups` 自体は末尾の `CREATE UNIQUE INDEX` が条件付きでなく、流し直すと 1061 `Duplicate key name` で
  落ちる（#1636 で検証DBに流して確かめた）ので、宣言できる形ではない
- **適用済みのマイグレーションの `migration.sql` は書き換えない**（宣言を後から足すのも同じ。チェックサムが変わる）
- **本番のマイグレーション用ユーザーは、ローカル・CIより権限が狭い**（`CREATE TEMPORARY TABLES` が無く 1044 で落ちた）。
  一時表を使わない。検証環境の権限を本番に寄せる件は #1637

## iOSアプリは `ios/` のWKWebViewの殻。ログインとカメラだけアプリ側に手当てがある（実例: #1106）

画面・機能はWeb版が正本で、`ios/` は本番を開くだけ（Morrow・IssueDeckと同じ構成）。Webだけの変更ではアプリを出し直さない。
手順は `ios/README.md`、設計の判断は `docs/ios-app.md`。

- **ログイン画面・`/auth/callback`・`app/actions/auth.ts` を変えるときは、アプリのGoogleログインを壊さないか見る。**
  アプリは「Googleでログイン」が遷移する Supabase の認可URL（`/auth/v1/authorize?provider=google`）を捕まえて
  認証シートへ回し、`/login?callbackUrl=` から遷移先を取る。アプリからのログインは `auth_native` Cookie で
  `/auth/callback` まで運び、一度限りのコードを `NativeAuthHandoff` 経由で WKWebView へ渡す（`lib/native-auth/`）
- **アプリが `/login?error=` へ付ける値は `app/login/page.tsx` の `LOGIN_ERROR_MESSAGES` にある値だけ。**
  文言のキーを変えたら `ios/AssetManager/WebViewModel.swift` も直す（`npm test` の `lib/ios-consistency.test.ts` が照合する）
- **レシート撮影（`components/receipts/receipt-camera.tsx`）はアプリでもWebの実装のまま動く。** `<video>` の
  `playsInline`・`muted` を外すと、アプリでは映像が全画面プレーヤーになり撮影できなくなる
- **版上げ（`npm version`）は `scripts.version` で `ios/scripts/sync-version.mjs` を呼び、`MARKETING_VERSION` を揃える。**
  `package.json` の版だけを手で書き換えると `npm test` が落ちる。そのときは `node ios/scripts/sync-version.mjs`
- `ios/` を変えたら、pushのあとPRの前に Mac で `ios-precheck`（issue-deck の `scripts/ios-precheck.sh`）を通す。subpc には Xcode が無い

## GitHub Actions の Claude ワークフロー

Issueの計画・実装はホスト（サブPCなど）のセッションで行う。`@claude` コメントから GitHub Actions 上で実装する
`claude-issue-dispatch.yml` は issue-deck が廃止し（guchi-apps/issue-deck#4680）、このリポジトリからも削除した（#2167）。
残っているのは PR のレビュー・CI修復・コンフリクト解消・レビュー修正と、進捗の状態遷移で、ワークフローの実体は
`guchi-apps/issue-deck`、このリポジトリの `.github/workflows/` には `uses:` で参照する薄い caller だけを置いている。

進捗管理の設計は issue-deck の
[progress-status-architecture.md](https://github.com/guchi-apps/issue-deck/blob/main/docs/progress-status-architecture.md) を参照する。

**`/install-github-app` を実行しないこと。** 生成される素の `claude.yml` は issue-deck の管理の外で
`@claude` コメントから Claude を起動し、ホストのセッションと二重に進む。

`.claude/settings.json` はローカルの Claude Code 用の権限許可リストで、この運用とは別物。

## ブランチ運用

- `main` は本番と一致するリリース用ブランチ。直接pushは禁止し、`develop` → `main` のPRのみで進める
- `develop` が日常の開発ブランチ。**デフォルトブランチは `develop`**（`issues`・`issue_comment`
  イベントはデフォルトブランチのワークフローしか起動しないため、変更するとこれらのワークフローが動かなくなる）
- Issue専用ブランチは `develop` から作成し、ブランチ名は **`issue-<Issue番号>`** とする（例: `issue-155`）。
  ワークフローはブランチ名から対象Issueを特定するため、**この命名規約に従わないブランチはすべて対象外**になる

## Issueの進捗

**進捗は GitHub Projects の Status で管理する。進捗ラベルは存在しない**
（issue-deck#1010 / #991 Phase 5 で `01.wip`〜`09.main` を廃止した）。

1. `Ready` — 未着手
2. `Planning` — 計画検討中（`21.plan-required` 選択時のみ経由）
3. `Implementation` — 実装中
4. `Develop PR` — developへPR作成・マージ中
5. `Develop` — developへマージ完了（main未反映）
6. `Release` — mainへPR作成・マージ中
7. `Done` — mainへマージ完了。この時点でissueをcloseする

**`gh issue edit` で進捗を進めることはできない。** Status を書けるのは issue-deck だけで、
ワークフローは進捗報告API（`POST /api/progress`）へ報告する。ブランチのpush・PR作成・PRマージを
トリガーに自動で遷移するため、エージェントが自分で進捗を動かす必要はない。

## 条件を表すラベル（進捗とは別軸）

| ラベル | 意味 |
|---|---|
| `00.check-user` | ユーザーの確認・指示が必要。どの段階でも併用する |
| `00.qa-answered` | 質問への回答のみ完了（`00.check-user` と常に併用） |
| `11.local` | ローカル（VSCode等）で対応中。付いている間は無人実行を起動しない |
| `21.plan-required` | 実装前に計画を提示し承認を得る |
| `22.merge-confirm-required` | 内容によらず、developへのマージ前に必ず `00.check-user` を付ける |
| `23.preview-required` | PR作成前に開発サーバーでの画面確認を必須にする |
| `24.screenshot-required` | PR作成前にスクリーンショット取得を必須にする |

## 自動マージ不可カテゴリ

以下に該当する変更は自動マージせず `00.check-user` を付与してユーザーの確認を待つ。

- 認証・認可
- DBスキーマ変更・マイグレーション（`prisma/**`）
- 本番環境の設定
- GitHub Actionsやデプロイ設定（`.github/workflows/**`）
- Secretsや環境変数（`.env*`・1Password関連）
- 課金・決済
- 大規模な依存関係の更新
- `develop` → `main` のマージ

## 実装エージェントの禁止事項

- `main` / `develop` への直接コミット・push
- 他Issueのブランチの編集
- 不要なforce push
- 自分が作成したPull Requestの自己マージ
- **本番DBへの接続**（`tunnel:*`・`prod:tunnel`・`db:*:prod` 系のスクリプト）

## コミット・PR・コメントの書き方

- コミットメッセージ・PRタイトル・PR本文・issueコメントは**日本語**で書く
- コミットの author は `Claude Code <claude-code@example.com>` にする
- `develop` 宛のPR本文には、対応Issue・実装内容・テスト内容・確認方法・注意点を記載する。
  developマージ時点ではissueをcloseしない運用のため、`closes #番号` / `fixes #番号` は使わず
  `#番号` のみ記載する

## 依存関係の追加

新しい依存関係を追加する前には、必ずユーザーに確認を取る。無人実行では確認相手がいないため、
追加が必要だと判断した場合は追加せずに作業を止め、`00.check-user` を付与したうえで
なぜ必要かをIssueコメントで相談する。
