/**
 * レシート・メールとカード明細を、同じ支払いとして1件の取引にまとめる判定（Issue #818）。DBに触らない純粋な関数。
 *
 * 方針（#814、利用者の決定）:
 * - 正はカード明細（金融連携）。対応が付いたら金額・日付はカード明細の値にする
 * - レシートとカード明細は**同じ日**でなければ自動で付けない
 * - メールは届くずれがあるので日付の誤差を許す
 * - カード明細との結び付けは、候補が1件でも**必ず人が確認する**（Issue #859。まれに同じ金額・同じ日の別の支払いがある）
 * - 口座の分からないレシート・メールは「口座未定の反映待ち」（`PENDING_STATEMENT` かつ `fromAccountId = null`）で登録し、
 *   どの口座のカード明細とも突き合わせる。確定したときにカード明細の口座に決まる（#859）
 * - 手入力した収入・振替・確定の支出も、あとから届いた明細と突き合わせる（#2077）
 */
import { paidByAccount, type PaymentPart } from "@/lib/ledger-payments"

/**
 * 証拠の種類。レシート（写真・スマートレシート・Amazon）、メール（Gmail）、外部アプリ（car-careの給油記録など）。
 * 同じ種類の根拠が付いた取引は別の支払いとみなすので、同じ支払いがGmailとcar-careの両方から届くとき
 * 二重の取引にならないよう、メールと外部アプリは別の種類にする（Issue #857）。
 */
export type EvidenceKind = "receipt" | "email" | "app"

/** メールとカード明細の日付の誤差（日）。取引日の書かれたメールを想定した既定値で、運用を見てここだけ変える */
export const EMAIL_DATE_TOLERANCE_DAYS = 3
/** 金額が近いだけの候補を「照合待ち」に出す幅。自動では付けない */
export const NEAR_AMOUNT_RATIO = 0.1

export function evidenceKindOf(source: string): EvidenceKind {
    if (source === "GMAIL") return "email"
    if (source === "EXTERNAL_APP") return "app"
    return "receipt"
}

export function dateToleranceOf(kind: EvidenceKind): number {
    return kind === "receipt" ? 0 : EMAIL_DATE_TOLERANCE_DAYS
}

/** `YYYY-MM-DD` 同士の日数差（絶対値） */
export function dayDistance(a: string, b: string): number {
    return Math.abs(daysAfter(a, b))
}

/** `later` が `earlier` の何日後か（前なら負）。どちらも `YYYY-MM-DD` */
export function daysAfter(earlier: string, later: string): number {
    const toUtc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
    return (toUtc(later) - toUtc(earlier)) / 86_400_000
}

/* ───────────── 請求メールのあとに届くカード明細（Issue #1690） ───────────── */

/**
 * 請求メール（電気・ガスなど）は、カード会社が実際に請求する日より何日も前に届く（関西電力は検針の通知の約1週間後に請求）。
 * メール・外部アプリの日付からカード明細が後ろへずれてよい日数。前方向（カード明細がメールより前）は広げない
 */
export const BILLING_LAG_DAYS = 31

/**
 * 請求のあとに届いたカード明細として候補にできるか。前後 `EMAIL_DATE_TOLERANCE_DAYS` 日の通常の幅の外で、
 * カード明細がメール・外部アプリの日付の `BILLING_LAG_DAYS` 日後までにあり、金額が同じで店名が近いものだけ
 * （日付の手がかりが弱いぶん、金額と店名の両方を求める）。レシート（写真・スマートレシート）は対象にしない
 */
export function isBillingLagMatch(
    statement: { amount: number; date: string },
    evidence: { amount: number; date: string; kind: EvidenceKind | null },
    sameStore: boolean
): boolean {
    if (evidence.kind !== "email" && evidence.kind !== "app") return false
    const lag = daysAfter(evidence.date, statement.date)
    return sameStore && evidence.amount === statement.amount && lag > EMAIL_DATE_TOLERANCE_DAYS && lag <= BILLING_LAG_DAYS
}

/* ───────────── カード明細のあとに届いたメール（Issue #1738） ───────────── */

/**
 * 利用料金の確定メール（楽天モバイルなど）は、カード明細の日付より何日もあとに届く（11/11 の明細に 11/19 のメール）。
 * #1690 の逆向き。毎月同じ額の請求で前月のカード明細（28〜31日前）を拾わないよう、`BILLING_LAG_DAYS` より短くする
 */
export const LATE_NOTICE_DAYS = 20

/**
 * カード明細のあとに届いたメール・外部アプリとして候補にできるか。前後 `EMAIL_DATE_TOLERANCE_DAYS` 日の通常の幅の外で、
 * メール・外部アプリの日付がカード明細の `LATE_NOTICE_DAYS` 日後までにあり、金額が同じで店名が近いものだけ。
 * 人が「付ける」を押す候補にだけ使い、カード明細の取り込み時の照合待ちの判定には使わない
 */
export function isLateNoticeMatch(
    statement: { amount: number; date: string },
    evidence: { amount: number; date: string; kind: EvidenceKind | null },
    sameStore: boolean
): boolean {
    if (evidence.kind !== "email" && evidence.kind !== "app") return false
    const lag = daysAfter(statement.date, evidence.date)
    return sameStore && evidence.amount === statement.amount && lag > EMAIL_DATE_TOLERANCE_DAYS && lag <= LATE_NOTICE_DAYS
}

/**
 * 取引に付いた根拠の種類から、請求のずれを許す種類を1つに決める。レシートが付いていれば対象外（null）、
 * メール・外部アプリが付いていればそれ。根拠の無い取引（手入力）も対象外
 */
export function billingLagKindOf(kinds: ReadonlySet<EvidenceKind> | undefined): EvidenceKind | null {
    if (!kinds || kinds.has("receipt")) return null
    if (kinds.has("email")) return "email"
    if (kinds.has("app")) return "app"
    return null
}

export interface MatchTarget {
    /** null なら口座を問わない（口座未定のレシートから探すとき） */
    accountId: number | null
    amount: number
    date: string
    tolerance: number
    /** 口座未定（`fromAccountId = null`）の取引も同じ口座とみなす（カード明細から探すとき。#859） */
    allowUnassigned?: boolean
}

export interface MatchCandidate {
    id: number
    fromAccountId: number | null
    amount: number
    date: string
    /**
     * 金額が概算（外貨を円へ換算した・請求額の見込み）。カード会社の換算額と一致しないので、
     * 金額が近いものも候補にする（Issue #1510）
     */
    approximate?: boolean
}

/** 金額が `NEAR_AMOUNT_RATIO` の幅の中（同じ額を含む） */
export function isNearAmount(a: number, b: number): boolean {
    return Math.abs(a - b) <= Math.abs(b) * NEAR_AMOUNT_RATIO
}

function accountMatches(target: MatchTarget, fromAccountId: number | null): boolean {
    if (target.accountId == null) return true
    return fromAccountId === target.accountId || (target.allowUnassigned === true && fromAccountId == null)
}

/** 口座・金額が一致し、日付が幅の中にある候補（近い日付順） */
export function exactCandidates<T extends MatchCandidate>(target: MatchTarget, entries: readonly T[]): T[] {
    return entries
        .filter(
            (e) =>
                accountMatches(target, e.fromAccountId) &&
                e.amount === target.amount &&
                dayDistance(e.date, target.date) <= target.tolerance
        )
        .sort((a, b) => dayDistance(a.date, target.date) - dayDistance(b.date, target.date) || a.id - b.id)
}

/**
 * 口座・日付は合うが金額が近いだけの候補（照合待ちで人に見せる）。口座が同じものだけで、
 * 口座未定・口座を問わない探し方では使わない（口座の手がかりが無いと、近い金額は別の支払いばかりになる）。
 * ただし金額が概算の取引（外貨建て。#1510）は、口座未定でも近い金額で候補にする（`allowUnassigned` のとき）。
 * 円建てと違って金額が一致することがほとんど無く、ここで拾わないと候補に出る道が無いため
 */
export function nearCandidates<T extends MatchCandidate>(target: MatchTarget, entries: readonly T[]): T[] {
    if (target.accountId == null) return []
    return entries.filter(
        (e) =>
            (e.fromAccountId === target.accountId || (target.allowUnassigned === true && e.fromAccountId == null && e.approximate === true)) &&
            e.amount !== target.amount &&
            isNearAmount(e.amount, target.amount) &&
            dayDistance(e.date, target.date) <= target.tolerance
    )
}

export type RegistrationDecision =
    | { action: "create"; status: "CONFIRMED" | "PENDING_STATEMENT" }
    | { action: "choose"; candidateIds: number[] }

/**
 * レシート・メールを画面から家計簿に登録するときの行き先。
 * 付け先の候補があれば、1件でも人に選ばせる（#859）。無ければ新しく作る。
 * 明細が届く口座・口座未定（`hasStatementFeed` が null）なら反映待ち、届かない口座（現金・PayPay）なら確定。
 */
export function decideRegistration(hasStatementFeed: boolean | null, candidateIds: readonly number[]): RegistrationDecision {
    if (candidateIds.length > 0) return { action: "choose", candidateIds: [...candidateIds] }
    return { action: "create", status: hasStatementFeed === false ? "CONFIRMED" : "PENDING_STATEMENT" }
}

export type StatementDecision = { action: "hold"; candidateIds: number[] } | { action: "create" }

/**
 * 後から届いたカード明細の行き先。反映待ち（口座未定を含む）の候補が1件でもあれば「照合待ち」で止め、
 * 人が確かめるまで集計に入れない（#859。以前は1件だけ一致すれば自動で確定にしていた）。
 */
export function decideStatement(exactIds: readonly number[], nearIds: readonly number[]): StatementDecision {
    if (exactIds.length > 0 || nearIds.length > 0) return { action: "hold", candidateIds: [...exactIds, ...nearIds] }
    return { action: "create" }
}

/* ───────────── 手入力した取引と、あとから届いた明細（Issue #2077） ───────────── */

/** 手入力した取引と明細の日付のずれを許す幅（日） */
export const MANUAL_DATE_TOLERANCE_DAYS = 3

/** 突き合わせに使う、取引の種別と口座 */
export interface MatchSides {
    kind: string
    amount: number
    date: string
    fromAccountId: number | null
    toAccountId: number | null
    payments?: readonly PaymentPart[] | null
    /** 手入力の振替で、片側の明細とまとめ済みの向き（`EXPENSE` は出金側、`INCOME` は入金側）。#2082 */
    matchedSides?: readonly string[]
}

/**
 * 明細と手入力の取引を「同じ」としたときのまとめ方。組み合わせられない種別なら null。
 * - `same`: 同じ種別。手入力の取引を残し、明細の記録をそこへ付け替える
 * - `side`: 明細が片側の口座の入出金で、手入力がその口座を含む振替。手入力の振替を残し、明細は取り込まない扱いにする
 */
export function manualMergeMode(statementKind: string, manualKind: string): "same" | "side" | null {
    if (statementKind === manualKind) return ["EXPENSE", "INCOME", "TRANSFER"].includes(statementKind) ? "same" : null
    return manualKind === "TRANSFER" && (statementKind === "EXPENSE" || statementKind === "INCOME") ? "side" : null
}

/**
 * 手入力した（取り込み元の無い）確定済みの取引が、届いた明細と同じ取引かもしれないか。
 * 同じ口座を同じ向き・同じ金額で動かし、日付が前後 `MANUAL_DATE_TOLERANCE_DAYS` 日以内のもの。
 */
export function manualFitsStatement(statement: MatchSides, manual: MatchSides): boolean {
    if (manualMergeMode(statement.kind, manual.kind) === null) return false
    const matched = manual.matchedSides ?? []
    if (statement.kind === "TRANSFER" ? matched.length > 0 : matched.includes(statement.kind)) return false
    if (dayDistance(statement.date, manual.date) > MANUAL_DATE_TOLERANCE_DAYS) return false
    const fromFits = statement.fromAccountId !== null && paidByAccount(statement.fromAccountId, manual) === statement.amount
    const toFits = statement.toAccountId !== null && manual.toAccountId === statement.toAccountId && manual.amount === statement.amount
    if (statement.kind === "EXPENSE") return fromFits
    if (statement.kind === "INCOME") return toFits
    return fromFits && toFits
}

/**
 * 残高に数えない紐付け待ちの明細を選ぶ（#2077）。`candidateIds` には、同じ口座の残高にもう数えている候補だけを渡す。
 * 候補1件が打ち消せるのは**口座ごとに**明細1件だけなので、明細と「候補×口座」を1対1で組めるだけ組み、組めた明細を返す
 * （一律に外すと、候補より多い明細＝重複していない支払いまで残高から消える）。口座ごとに見るのは、手入力の振替1件に
 * 出金側・入金側の明細が1件ずつ届くため。両側を持つ振替の明細は候補の両側を使い切るので、先に組んで候補ごと除く。
 */
export function pickUncountedStatements(
    held: readonly { id: number; accountIds: readonly number[]; candidateIds: readonly number[] }[]
): Set<number> {
    const twoSided = assignOneToOne(held.filter((h) => h.accountIds.length > 1).map((h) => ({ id: h.id, slots: h.candidateIds.map(String) })))
    const oneSided = assignOneToOne(
        held
            .filter((h) => h.accountIds.length === 1)
            .map((h) => ({ id: h.id, slots: h.candidateIds.filter((c) => !twoSided.has(String(c))).map((c) => `${c}:${h.accountIds[0]}`) }))
    )
    return new Set([...twoSided.values(), ...oneSided.values()])
}

/** 項目と枠を1対1で組めるだけ組む（二部マッチング）。枠 → 項目の id */
function assignOneToOne(items: readonly { id: number; slots: readonly string[] }[]): Map<string, number> {
    const taken = new Map<string, number>()
    const slotsOf = new Map(items.map((item) => [item.id, item.slots]))
    const assign = (id: number, visited: Set<string>): boolean => {
        for (const slot of slotsOf.get(id) ?? []) {
            if (visited.has(slot)) continue
            visited.add(slot)
            const current = taken.get(slot)
            if (current === undefined || assign(current, visited)) {
                taken.set(slot, id)
                return true
            }
        }
        return false
    }
    for (const item of items) assign(item.id, new Set())
    return taken
}

/** カード明細と候補の一致の度合い。画面の印と、まとめて確定の判定に使う */
export interface MatchStrength {
    sameAmount: boolean
    /** 日付の差（日） */
    dayGap: number
    /** null はどちらかに店名が無く比べられない（#1682） */
    sameStore: boolean | null
    /** 候補の金額が概算（外貨建て。#1510）。金額が違う理由として画面に添える */
    approximate: boolean
    /** 金額が同じ・同じ日・店名が近い。まとめて確定の対象にできる */
    high: boolean
    /**
     * 請求のあとに届いたカード明細（#1690）。候補の日付がカード明細より `EMAIL_DATE_TOLERANCE_DAYS` 日を超えて前で、
     * 金額が同じ・店名が近い。画面では日付のずれを「請求のN日後」として出す
     */
    billingLag: boolean
    /**
     * カード明細のあとに届いたメール（#1738）。候補の日付がカード明細より `EMAIL_DATE_TOLERANCE_DAYS` 日を超えて後で、
     * 金額が同じ・店名が近い。画面では日付のずれを「明細のN日後に届いたメール」として出す
     */
    lateNotice: boolean
    /** まとめて引き落とされたカード明細の一部として付ける候補（#1522）。付けたあとに残るカード明細の金額 */
    part?: { remainder: number }
}

export function matchStrength(
    statement: { amount: number; date: string },
    candidate: { amount: number; date: string; approximate?: boolean },
    sameStore: boolean | null
): MatchStrength {
    const sameAmount = statement.amount === candidate.amount
    const dayGap = dayDistance(statement.date, candidate.date)
    const billingLag = sameAmount && sameStore === true && daysAfter(candidate.date, statement.date) > EMAIL_DATE_TOLERANCE_DAYS
    return {
        sameAmount,
        dayGap,
        sameStore,
        approximate: candidate.approximate === true,
        high: sameAmount && dayGap === 0 && sameStore === true,
        billingLag,
        lateNotice: sameAmount && sameStore === true && daysAfter(statement.date, candidate.date) > EMAIL_DATE_TOLERANCE_DAYS,
    }
}

/**
 * まとめて確定してよい組。候補がちょうど1件で一致の度合いが高く、その候補がほかのカード明細の候補にも
 * なっていないもの（取り合いになる組は1件ずつ人が選ぶ）。
 */
export function bulkConfirmablePairs(
    reviews: readonly { entryId: number; candidates: readonly { id: number; strength: MatchStrength }[] }[]
): { entryId: number; candidateId: number }[] {
    const uses = new Map<number, number>()
    for (const review of reviews) for (const c of review.candidates) uses.set(c.id, (uses.get(c.id) ?? 0) + 1)
    return reviews
        .filter((r) => r.candidates.length === 1 && r.candidates[0].strength.high && uses.get(r.candidates[0].id) === 1)
        .map((r) => ({ entryId: r.entryId, candidateId: r.candidates[0].id }))
}

/** 口座未定の反映待ちを「カード明細が届かない」として確認に出すまでの日数（カードの締めと引き落としを越える長さ） */
export const UNMATCHED_PENDING_DAYS = 45

/** 照合で「違う」を押した候補の id（`LedgerEntry.matchRejectedIds`） */
export function readRejectedIds(value: unknown): number[] {
    return Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : []
}

/* ───────────── 確定済みのカード明細から、レシート・メールを探す（Issue #912） ───────────── */

/** 「条件を広げて探す」の日付の幅（日） */
export const WIDE_DATE_TOLERANCE_DAYS = 7

/**
 * 確定済みのカード明細に付けられそうなもの（家計簿に未登録のレシート・メール、反映待ちの取引）を絞る。
 * - 既定: 金額が同じで、日付が前後 `EMAIL_DATE_TOLERANCE_DAYS` 日以内（明細一覧の「レシート候補」と確認待ちに出す）。
 *   金額が概算の行（外貨建て。#1510）は、金額が `NEAR_AMOUNT_RATIO` の幅の中でもよい
 * - `wide`: 日付が前後 `WIDE_DATE_TOLERANCE_DAYS` 日以内で、金額が `NEAR_AMOUNT_RATIO` の幅の中（人が探すときだけ）
 * - `billingLag`: 上の幅の外でも、請求のあとに届いたカード明細（`isBillingLagMatch`。#1690）や、カード明細のあとに届いたメール
 *   （`isLateNoticeMatch`。#1738）として付けられるものを足す
 * `rejected` は人が「違う」を押した id。並びは一致の度合いの高い順（金額 → 日付）。
 */
export function statementReceiptCandidates<T extends { id: number; amount: number; date: string; approximate?: boolean }>(
    statement: { amount: number; date: string },
    rows: readonly T[],
    options: { wide?: boolean; rejected?: ReadonlySet<number>; billingLag?: (row: T) => boolean } = {}
): T[] {
    const days = options.wide ? WIDE_DATE_TOLERANCE_DAYS : EMAIL_DATE_TOLERANCE_DAYS
    const inWindow = (r: T) =>
        dayDistance(r.date, statement.date) <= days &&
        (options.wide || r.approximate === true ? isNearAmount(r.amount, statement.amount) : r.amount === statement.amount)
    return rows
        .filter((r) => !(options.rejected?.has(r.id) ?? false))
        .filter((r) => inWindow(r) || (options.billingLag?.(r) ?? false))
        .sort(
            (a, b) =>
                Number(b.amount === statement.amount) - Number(a.amount === statement.amount) ||
                dayDistance(a.date, statement.date) - dayDistance(b.date, statement.date) ||
                a.id - b.id
        )
}

/**
 * 反映待ちの取引が、そのカード明細の口座で払ったものとして付けられるか。口座未定か、同じ口座のもの（#859 と同じ）。
 * 後払い（口座未定でも相手がいる。#880）は払った口座がカードではないので外す。
 */
export function pendingFitsStatement(statementAccountId: number, pending: { fromAccountId: number | null; counterparty: string | null }): boolean {
    if (pending.counterparty) return false
    return pending.fromAccountId == null || pending.fromAccountId === statementAccountId
}

/* ───────────── まとめて引き落とされたカード明細の一部（Issue #1522） ───────────── */

/**
 * Apple などは同じ日の複数の支払い（サブスク）を1回で請求する（例: ¥2,000＋¥360＝¥2,360）。反映待ちの金額はカード明細と一致せず、
 * 1対1の照合（`statementReceiptCandidates`）では候補に出ないので、カード明細より小さい反映待ちを「一部」として別に探す。
 * 付けると、反映待ちはカード明細の口座・日付で確定し、カード明細はその分だけ金額を減らす（`planStatementPart`）。
 */

/** 部分和を探す反映待ちの最大件数（組み合わせが 2^n で増えるので、それを超えたら部分和では探さない） */
const PART_SUBSET_LIMIT = 12

/** `amounts` のうち `index` 番目を必ず含む組み合わせで、合計がちょうど `target` になるものがあるか */
export function subsetSumIncludes(amounts: readonly number[], index: number, target: number): boolean {
    if (amounts.length > PART_SUBSET_LIMIT) return false
    const rest = amounts.filter((_, i) => i !== index)
    const goal = target - amounts[index]
    if (goal === 0) return true
    const walk = (i: number, left: number): boolean => {
        if (left === 0) return true
        if (i >= rest.length || left < 0) return false
        return walk(i + 1, left - rest[i]) || walk(i + 1, left)
    }
    return goal > 0 && walk(0, goal)
}

/**
 * カード明細の一部として付けられそうな反映待ち。金額がカード明細より小さく（0より大きい）、日付が前後 `WIDE_DATE_TOLERANCE_DAYS` 日以内。
 * - 既定: 次のどれかの手がかりがあるものだけ。店名が近い（`sameStore`）／カード明細の品目に同じ金額の行がある
 *   （手で品目を分けてある）／ほかの候補と足すとカード明細の金額にちょうどなる
 * - `wide`: 手がかりが無くても出す（人が探すときだけ）
 * `rejected` は人が「違う」を押した id。並びは日付の近い順。
 */
export function statementPartCandidates<T extends { id: number; amount: number; date: string }>(
    statement: { amount: number; date: string; lineAmounts: readonly number[] },
    rows: readonly T[],
    options: { wide?: boolean; rejected?: ReadonlySet<number>; sameStore?: (row: T) => boolean } = {}
): T[] {
    const inRange = rows
        .filter((r) => !(options.rejected?.has(r.id) ?? false))
        .filter((r) => r.amount > 0 && r.amount < statement.amount)
        .filter((r) => dayDistance(r.date, statement.date) <= WIDE_DATE_TOLERANCE_DAYS)
    const amounts = inRange.map((r) => r.amount)
    return inRange
        .filter(
            (r, i) =>
                options.wide === true ||
                (options.sameStore?.(r) ?? false) ||
                statement.lineAmounts.includes(r.amount) ||
                subsetSumIncludes(amounts, i, statement.amount)
        )
        .sort((a, b) => dayDistance(a.date, statement.date) - dayDistance(b.date, statement.date) || a.id - b.id)
}

/** カード明細の品目を、一部を切り出したあとの金額に合わせる手順 */
export interface StatementPartPlan {
    /** 残るカード明細の金額 */
    remainder: number
    /** 外す品目（切り出した支払いと同じ金額の行） */
    removeLineId: number | null
    /** 金額を書き換える品目 */
    updates: { id: number; amount: number }[]
    /** 足す差額の行の金額（無ければ null） */
    gapLine: number | null
}

/**
 * カード明細（金額 `amount`・品目 `lines`）から、金額 `part` の支払いを切り出したあとの品目。
 * - 品目に同じ金額の行があれば、その行を外す（手で品目を分けてあった場合に、切り出した支払いと二重にしない）
 * - 残った品目の合計が残りの金額と違えば、品目が1つならその品目が差額を吸収し、複数なら差額の行を足す（#1515 と同じ置き方）
 */
export function planStatementPart(amount: number, lines: readonly { id: number; amount: number }[], part: number): StatementPartPlan {
    const remainder = amount - part
    const removed = lines.find((l) => l.amount === part) ?? null
    const kept = lines.filter((l) => l !== removed)
    const gap = remainder - kept.reduce((acc, l) => acc + l.amount, 0)
    // 品目がその1行しか無ければ、外さずに残りの金額へ書き換える（品目の無いカード明細にしない）
    if (kept.length === 0) return { remainder, removeLineId: null, updates: removed ? [{ id: removed.id, amount: remainder }] : [], gapLine: null }
    if (gap === 0) return { remainder, removeLineId: removed?.id ?? null, updates: [], gapLine: null }
    if (kept.length === 1) return { remainder, removeLineId: removed?.id ?? null, updates: [{ id: kept[0].id, amount: kept[0].amount + gap }], gapLine: null }
    return { remainder, removeLineId: removed?.id ?? null, updates: [], gapLine: gap }
}
