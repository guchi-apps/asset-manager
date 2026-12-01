/**
 * 見送ったZaim取得の項目を、データ連携画面から片付けるための判定（#1724）。
 *
 * 毎晩の自動取得は、確認する人がいないため次の項目を保存しない。
 *
 * - 直近から±50%を超えて動いた値（`largeDiff`）。売却・入出金で本当に変わった場合も含まれる
 * - Zaim表示名がZaimに見当たらない（`sourceMissing`）。全額売却・Zaimでの削除で起きる
 *
 * どちらも人が見れば正しいかを判断できるので、画面から「この値で記録する」「0円で記録して
 * 自動取得から外す」で片付けられるようにする。判定はDBに依存しない純関数としてここへ置き、
 * 実際の書き込みは `app/actions/data-fetch-items.ts` が行う。
 */

export type SkippedItemAction =
    /** 取得した値をそのまま記録する（`largeDiff`） */
    | "acceptValue"
    /** 0円で記録し、自動取得の対象から外す（`sourceMissing`） */
    | "zeroAndDetach"

export interface ResolvableItemFields {
    outcome: string
    reason: string | null
    amount: number | null
    categoryId: number | null
    resolvedAt: string | Date | null
}

/** その明細に出す操作。出さない明細（対象外・片付け済み・#1724 より前の記録）は null */
export function resolveSkippedItemAction(item: ResolvableItemFields): SkippedItemAction | null {
    if (item.outcome !== "SKIPPED" || item.categoryId === null || item.resolvedAt !== null) return null
    if (item.reason === "largeDiff" && item.amount !== null) return "acceptValue"
    if (item.reason === "sourceMissing") return "zeroAndDetach"
    return null
}

/** 操作で記録する評価額 */
export function resolveTargetValue(action: SkippedItemAction, amount: number | null): number {
    return action === "acceptValue" ? (amount ?? 0) : 0
}

/** 金額の一致。`DataFetchItem.previousValue` は Float、評価額は Decimal のため誤差を見込む */
function sameAmount(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.005
}

/**
 * 明細が古くなっていないか。
 *
 * 明細は押した後も・次の晩の実行の後も残る。記録日より後の記録がある、または記録日時点の値が
 * 明細を作ったときの値（`previousValue`）から変わっている場合は、その後に誰か（人か次の晩の取得）が
 * 値を入れている。古い明細の値で上書きしないよう、そのときは操作させない。
 */
export function isSkippedItemOutdated(input: {
    /** 明細の記録日（JSTの `YYYY-MM-DD`） */
    recordDay: string
    /** 明細を作ったときの、記録日時点の評価額 */
    previousValue: number | null
    /** いまの最新の評価額。記録が無ければ null */
    latest: { dayKey: string; value: number } | null
}): boolean {
    const { recordDay, previousValue, latest } = input
    if (latest === null) return previousValue !== null
    if (latest.dayKey > recordDay) return true
    if (previousValue === null) return true
    return !sameAmount(latest.value, previousValue)
}

/**
 * 先に資産詳細で「売却・出金」を記録するよう案内すべきか。
 *
 * 取得原価は「入金−出金」（`lib/category-metrics.ts` の `sumCostBasis`）。売却を記録せずに評価額だけを
 * 下げると取得原価が残り、全額が含み損に見える。しかも売却フォームは**いまの評価額**を基準に
 * 元本・実現損益を計算し、0以下だと計算しない（`app/assets/[id]/page.tsx` の `handleSaleAmountChange`）。
 * 0円を先に入れると、後から売却を正しく入れられなくなる。
 *
 * 現金・預金（`isCash`）は損益0の扱いで取得原価を持たないため対象外。
 */
export function shouldRecordSaleFirst(input: {
    target: number
    previousValue: number | null
    costBasis: number
    isCash: boolean
}): boolean {
    const { target, previousValue, costBasis, isCash } = input
    if (isCash || costBasis <= 0) return false
    if (previousValue === null) return false
    return target < previousValue
}
