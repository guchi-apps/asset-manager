/**
 * レシート・メールの紐付けで取引の金額と支払いを変えたときの記録（Issue #1699）。DBに触らない純粋な関数だけを置く。
 *
 * 家計簿から外すときに戻してよいのは、紐付けで変えた分だけ。紐付けの前から分けてあった取引（手入力・手直し）は
 * 記録を持たないので、金額と支払いに触らない。紐付けのあとに金額・口座・支払いが変わった取引も戻さない。
 * 持ち主は `LedgerEntry.receiptSplitRestore`（付いているレシート・メールが複数あっても、最後の1件を外すときに使う）。
 */
import type { PaymentPart } from "@/lib/ledger-payments"

export interface SplitRestoreState {
    amount: number
    status: string
    fromAccountId: number | null
    counterparty: string | null
}

export interface SplitRestore {
    /** 分ける前の内容。分ける前の取引は支払いを持たない。`editedFields` はそのときの手直し済みの項目 */
    before: SplitRestoreState & { editedFields: string[] }
    /** 分けた直後の内容。いまの取引がこれと違えば、別の操作で変わったとみなして戻さない */
    after: SplitRestoreState & { payments: PaymentPart[] }
}

const pickState = (s: SplitRestoreState): SplitRestoreState => ({
    amount: s.amount,
    status: s.status,
    fromAccountId: s.fromAccountId,
    counterparty: s.counterparty,
})

const pickPayments = (payments: readonly PaymentPart[]): PaymentPart[] => payments.map((p) => ({ accountId: p.accountId, amount: p.amount }))

export function buildSplitRestore(
    before: SplitRestoreState & { editedFields: readonly string[] },
    after: SplitRestoreState & { payments: readonly PaymentPart[] }
) {
    return {
        before: { ...pickState(before), editedFields: [...before.editedFields] },
        after: { ...pickState(after), payments: pickPayments(after.payments).map((p) => ({ ...p })) },
    }
}

const isState = (value: unknown): value is SplitRestoreState => {
    const s = value as Partial<SplitRestoreState> | null
    return (
        !!s &&
        typeof s.amount === "number" &&
        typeof s.status === "string" &&
        (s.fromAccountId === null || typeof s.fromAccountId === "number") &&
        (s.counterparty === null || typeof s.counterparty === "string")
    )
}

/** 保存されている記録（JSON）を読む。形が違えば無いものとする */
export function readSplitRestore(value: unknown): SplitRestore | null {
    const v = value as Partial<SplitRestore> | null
    if (!v || !isState(v.before) || !isState(v.after)) return null
    if (!Array.isArray(v.before.editedFields) || !Array.isArray(v.after.payments)) return null
    if (!v.after.payments.every((p) => typeof p?.accountId === "number" && typeof p?.amount === "number")) return null
    return v as SplitRestore
}

const paymentsKey = (payments: readonly PaymentPart[]) =>
    JSON.stringify(pickPayments(payments).map((p) => [p.accountId, p.amount]).sort((a, b) => a[0] - b[0] || a[1] - b[1]))

export interface SplitRestorePlan extends SplitRestoreState {
    /** 手直し済みの項目から外すもの（分けたことで足した分） */
    revertedFields: string[]
}

/**
 * 外すときに戻す内容。戻さないなら null。
 * `sourceAmount` は取り込み元の金額で、分ける前に金額を手直ししていなければこれに合わせる。
 */
export function planSplitRestore(
    value: unknown,
    current: SplitRestoreState & { kind: string; payments: readonly PaymentPart[] },
    sourceAmount: number
): SplitRestorePlan | null {
    const restore = readSplitRestore(value)
    if (!restore || current.kind !== "EXPENSE") return null
    const { before, after } = restore
    const unchanged =
        current.amount === after.amount &&
        current.status === after.status &&
        current.fromAccountId === after.fromAccountId &&
        current.counterparty === after.counterparty &&
        paymentsKey(current.payments) === paymentsKey(after.payments)
    if (!unchanged) return null
    return {
        ...pickState(before),
        amount: before.editedFields.includes("amount") ? before.amount : sourceAmount,
        revertedFields: ["amount", "accounts"].filter((f) => !before.editedFields.includes(f)),
    }
}
