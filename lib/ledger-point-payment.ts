/**
 * アプリ外のポイント・クーポンで払った分（#1692）。
 *
 * アプリに登録していないポイントは口座が無いので、`LedgerPayment` には置かない。値引きと同じ扱いで、
 * 取引の金額はポイントを引いた支払額にし、ポイント分は目印（`pointPayment`）付きのマイナスの品目として持つ。
 * 入力画面では品目ではなく「支払いを分ける」の行として見せ、編集で開き直すと支払いの行に戻す。
 *
 * 全額をポイントで払った買い物（#1693）は、取引の金額0円・出金元なしの確定済みの支出として持つ。
 * 口座を持たないので残高は動かず、カード明細の照合にも出ない。品目とカテゴリだけが家計簿に残る。
 */

/** ポイント分の品目の名前 */
export const POINT_PAYMENT_LINE_NAME = "ポイント・クーポン利用"

/** ポイント分が金額を超えた（支払いがマイナスになる）とき */
export const POINT_PAYMENT_OVER_ERROR = "ポイント・クーポンの金額が支払いの合計を超えています"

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
 * ポイント分のマイナスの品目（金額・カテゴリ）を作る。`points` は正の金額（0以下・整数でないものは無視する）。
 *
 * ふだんはポイント1行ごとに、金額が最も大きい品目のカテゴリから引く。
 * 全額をポイントで払った（ポイントの合計＝品目の合計）ときは、カテゴリごとの合計を打ち消す行に分ける（#1693）。
 * 1つのカテゴリから全額を引くと、カテゴリが複数ある買い物で片方がマイナス、ほかがプラスに計上されるため。
 * カテゴリの合計がマイナスのもの（値引きが品目を上回る）があれば分けられないので、ふだんの形に戻す
 */
export function pointPaymentParts(lines: readonly LineLike[], points: readonly number[]): { amount: number; categoryId: number | null }[] {
    const valid = points.filter((p) => Number.isInteger(p) && p > 0)
    if (valid.length === 0) return []
    const pointSum = valid.reduce((acc, p) => acc + p, 0)
    const lineSum = lines.reduce((acc, l) => acc + l.amount, 0)
    if (pointSum === lineSum) {
        const byCategory = new Map<number | null, number>()
        for (const line of lines) byCategory.set(line.categoryId, (byCategory.get(line.categoryId) ?? 0) + line.amount)
        if ([...byCategory.values()].every((net) => net >= 0)) {
            return [...byCategory.entries()].filter(([, net]) => net > 0).map(([categoryId, net]) => ({ amount: -net, categoryId }))
        }
    }
    const categoryId = pointPaymentCategory(lines)
    return valid.map((p) => ({ amount: -p, categoryId }))
}

/**
 * 品目にポイント分のマイナスの行を足す。`points` は正の金額（0以下は無視する）。
 * 足した結果の品目の合計が支払額（取引の金額）になる
 */
export function withPointPaymentLines<T extends LineLike>(
    lines: readonly T[],
    points: readonly number[]
): (T | { name: string; amount: number; categoryId: number | null; pointPayment: true })[] {
    const extra = pointPaymentParts(lines, points).map((p) => ({ name: POINT_PAYMENT_LINE_NAME, ...p, pointPayment: true as const }))
    return [...lines, ...extra]
}

/** 全額をポイントで払った支出か（金額0円・出金元なしで、ポイント分の品目を持つ。#1693） */
export function isFullPointPaymentEntry(entry: {
    kind: string
    amount: number
    fromAccountId: number | null
    lines?: readonly { pointPayment?: boolean }[]
}): boolean {
    return entry.kind === "EXPENSE" && entry.amount === 0 && entry.fromAccountId == null && (entry.lines ?? []).some((l) => l.pointPayment === true)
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
