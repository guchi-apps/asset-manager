/**
 * 別の取り込み元の取引と同じ支払い・振替かを判定する（Issue #2130）。DBに触らない純粋な関数。
 *
 * 口座ごとに取り込み元を1つにしても、口座の違う2つの取り込み元には同じお金の動きが現れうる
 * （Zaimの口座 → MEの口座の振替など）。金額・口座・日付で突き合わせ、決め手があるときだけ1件にまとめる。
 * 残すのは振替（片側だけの収入・支出より情報が多い）。
 */

/** 日付のずれの上限（日） */
export const CROSS_SOURCE_WINDOW_DAYS = 3

export interface CrossSourceFacet {
    kind: "EXPENSE" | "INCOME" | "TRANSFER" | "BALANCE_ADJUSTMENT" | string
    date: string
    amount: number
    fromAccountId: number | null
    toAccountId: number | null
}

/**
 * - `exact`: 同じものとみなせる（同じ口座の同じ種類、または振替とその片側）
 * - `split`: 出金元の支出と入金先の収入に分かれて届いた振替かもしれない（人が決める）
 */
export type CrossSourceRelation = "exact" | "split"

function sides(f: CrossSourceFacet): (number | null)[] {
    return [f.fromAccountId, f.toAccountId]
}

export function relateAcrossSources(incoming: CrossSourceFacet, existing: CrossSourceFacet): CrossSourceRelation | null {
    if (incoming.amount !== existing.amount) return null
    if (dayDistance(incoming.date, existing.date) > CROSS_SOURCE_WINDOW_DAYS) return null
    const a = incoming.kind
    const b = existing.kind
    if (a === "TRANSFER" && b === "TRANSFER") {
        // 出金元がどちらかは取り込み元で確かでないため、向きは問わない。分かっている口座がすべて重なれば同じ
        const left = sides(incoming).filter((id): id is number => id !== null)
        const right = sides(existing).filter((id): id is number => id !== null)
        const [small, large] = left.length <= right.length ? [left, right] : [right, left]
        return small.length > 0 && small.every((id) => large.includes(id)) ? "exact" : null
    }
    if (a === "TRANSFER" || b === "TRANSFER") {
        const transfer = a === "TRANSFER" ? incoming : existing
        const single = a === "TRANSFER" ? existing : incoming
        if (single.kind !== "EXPENSE" && single.kind !== "INCOME") return null
        const id = single.kind === "EXPENSE" ? single.fromAccountId : single.toAccountId
        return id !== null && sides(transfer).includes(id) ? "exact" : null
    }
    if (a === "EXPENSE" && b === "EXPENSE") return incoming.fromAccountId !== null && incoming.fromAccountId === existing.fromAccountId ? "exact" : null
    if (a === "INCOME" && b === "INCOME") return incoming.toAccountId !== null && incoming.toAccountId === existing.toAccountId ? "exact" : null
    if ((a === "EXPENSE" && b === "INCOME") || (a === "INCOME" && b === "EXPENSE")) {
        const out = a === "EXPENSE" ? incoming : existing
        const into = a === "EXPENSE" ? existing : incoming
        return out.fromAccountId !== null && into.toAccountId !== null && out.fromAccountId !== into.toAccountId ? "split" : null
    }
    return null
}

export type CrossSourceDecision<T> =
    | { action: "create" }
    /** 自動で1件にまとめる */
    | { action: "merge"; target: T }
    /** 人に確かめる。`target` は画面で並べる相手 */
    | { action: "hold"; target: T }

/** 候補が1件で、日付も口座も決め手があるときだけまとめる。それ以外で候補があれば人に確かめる */
export function decideCrossSource<T extends CrossSourceFacet>(incoming: CrossSourceFacet, candidates: readonly T[]): CrossSourceDecision<T> {
    const related = candidates
        .map((target) => ({ target, relation: relateAcrossSources(incoming, target) }))
        .filter((c): c is { target: T; relation: CrossSourceRelation } => c.relation !== null)
        .sort((x, y) => dayDistance(incoming.date, x.target.date) - dayDistance(incoming.date, y.target.date))
    if (related.length === 0) return { action: "create" }
    const [first] = related
    if (related.length === 1 && first.relation === "exact" && first.target.date === incoming.date) {
        return { action: "merge", target: first.target }
    }
    return { action: "hold", target: first.target }
}

/** まとめたときに残す振替の出金元と入金先。どちらの側も振替にならなければ null */
export function mergedTransfer(incoming: CrossSourceFacet, existing: CrossSourceFacet): { fromAccountId: number | null; toAccountId: number | null } | null {
    const transfer = incoming.kind === "TRANSFER" ? incoming : existing.kind === "TRANSFER" ? existing : null
    if (transfer) return { fromAccountId: transfer.fromAccountId, toAccountId: transfer.toAccountId }
    const out = [incoming, existing].find((f) => f.kind === "EXPENSE")
    const into = [incoming, existing].find((f) => f.kind === "INCOME")
    return out && into ? { fromAccountId: out.fromAccountId, toAccountId: into.toAccountId } : null
}

function dayDistance(a: string, b: string): number {
    return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000
}
