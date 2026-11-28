/**
 * アプリ外のポイント・クーポンで払った分（#1692）。
 *
 * アプリに登録していないポイントは口座が無いので、`LedgerPayment` には置かない。値引きと同じ扱いで、
 * 取引の金額はポイントを引いた支払額にし、ポイント分は目印（`pointPayment`）付きのマイナスの品目として持つ。
 * 入力画面では品目ではなく「支払いを分ける」の行として見せ、編集で開き直すと支払いの行に戻す。
 */

/** ポイント分の品目の名前 */
export const POINT_PAYMENT_LINE_NAME = "ポイント・クーポン利用"

/** 全額をポイントで払う取引（支払0円）はまだ登録できない（#1693） */
export const POINT_PAYMENT_FULL_ERROR = "ポイント・クーポンで全額を払う取引はまだ登録できません"

interface LineLike {
    amount: number
    categoryId: number | null
}

/**
 * ポイント分の品目に付けるカテゴリ。値引きとして差し引く先なので、金額が最も大きい品目のカテゴリにする
 * （品目が1つならそのカテゴリ）。金額が正の品目が無ければ null
 */
export function pointPaymentCategory(lines: readonly LineLike[]): number | null {
    let best: LineLike | null = null
    for (const line of lines) {
        if (line.amount <= 0) continue
        if (best === null || line.amount > best.amount) best = line
    }
    return best?.categoryId ?? null
}

/**
 * 品目にポイント分のマイナスの行を足す。`points` は正の金額（0以下は無視する）。
 * 足した結果の品目の合計が支払額（取引の金額）になる
 */
export function withPointPaymentLines<T extends LineLike>(
    lines: readonly T[],
    points: readonly number[]
): (T | { name: string; amount: number; categoryId: number | null; pointPayment: true })[] {
    const categoryId = pointPaymentCategory(lines)
    const extra = points
        .filter((p) => Number.isInteger(p) && p > 0)
        .map((p) => ({ name: POINT_PAYMENT_LINE_NAME, amount: -p, categoryId, pointPayment: true as const }))
    return [...lines, ...extra]
}

/**
 * 保存済みの品目を、普通の品目とポイント分に分ける（編集画面で開き直すとき）。
 * `total` はポイント分を足し戻した金額（支払いを分ける前の金額）
 */
export function splitPointPaymentLines<T extends { amount: number; pointPayment?: boolean }>(
    entryAmount: number,
    lines: readonly T[]
): { lines: T[]; points: number[]; total: number } {
    const points = lines.filter((l) => l.pointPayment && l.amount < 0).map((l) => -l.amount)
    const rest = lines.filter((l) => !(l.pointPayment && l.amount < 0))
    return { lines: rest, points, total: entryAmount + points.reduce((acc, p) => acc + p, 0) }
}

/** レシートの総額とポイント分から、家計簿へ登録する支払額を出す。ポイントが無ければ総額のまま */
export function receiptPaidAmount(totalAmount: number, pointPaymentAmount: number | null | undefined): number {
    return totalAmount - (pointPaymentAmount != null && pointPaymentAmount > 0 ? pointPaymentAmount : 0)
}
