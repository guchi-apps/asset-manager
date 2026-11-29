/**
 * レシート・メールの紐付けで取引の金額と支払いを変えたときの記録（Issue #1699）。DBに触らない純粋な関数だけを置く。
 *
 * 家計簿から外すときに戻してよいのは、紐付けで変えた分だけ。紐付けの前から分けてあった取引（手入力・手直し）は
 * 記録を持たないので、金額と支払いに触らない。紐付けのあとに金額・口座・支払いが変わった取引も戻さない。
 * 持ち主は `LedgerEntry.receiptSplitRestore`（付いているレシート・メールが複数あっても、最後の1件を外すときに使う）。
 *
 * レシート・メールの登録で分けて作った取引には、作った直後の内容（`after`）だけの印を残す。戻し先を持たないので
 * そのままでは何も戻さない。カード明細と照合するとき、内容が印のままなら戻し先を持つ記録にする。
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

/** レシート・メールの登録で分けて作った取引の印（戻し先の無い記録） */
export function buildSplitMark(after: SplitRestoreState & { payments: readonly PaymentPart[] }) {
    return { after: { ...pickState(after), payments: pickPayments(after.payments).map((p) => ({ ...p })) } }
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

function readAfter(value: unknown): SplitRestore["after"] | null {
    const after = (value as Partial<SplitRestore> | null)?.after
    if (!after || !isState(after) || !Array.isArray(after.payments)) return null
    return after.payments.every((p) => typeof p?.accountId === "number" && typeof p?.amount === "number") ? after : null
}

/** 保存されている戻し先のある記録（JSON）を読む。形が違えば無いものとする */
export function readSplitRestore(value: unknown): SplitRestore | null {
    const v = value as Partial<SplitRestore> | null
    if (!v || !isState(v.before) || !Array.isArray(v.before.editedFields) || !readAfter(v)) return null
    return v as SplitRestore
}

const paymentsKey = (payments: readonly PaymentPart[]) =>
    JSON.stringify(pickPayments(payments).map((p) => [p.accountId, p.amount]).sort((a, b) => a[0] - b[0] || a[1] - b[1]))

type CurrentSplit = SplitRestoreState & { payments: readonly PaymentPart[] }

/**
 * いまの内容が、紐付け（登録を含む）で分けた直後のままか。分けたあとに人が金額・口座・支払いを直した取引や、
 * 手で分けた取引は false
 */
export function isUntouchedSplit(value: unknown, current: CurrentSplit): boolean {
    const after = readAfter(value)
    return (
        !!after &&
        current.amount === after.amount &&
        current.status === after.status &&
        current.fromAccountId === after.fromAccountId &&
        current.counterparty === after.counterparty &&
        paymentsKey(current.payments) === paymentsKey(after.payments)
    )
}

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
    current: CurrentSplit & { kind: string },
    sourceAmount: number
): SplitRestorePlan | null {
    const restore = readSplitRestore(value)
    if (!restore || current.kind !== "EXPENSE") return null
    if (!isUntouchedSplit(restore, current)) return null
    const { before } = restore
    return {
        ...pickState(before),
        amount: before.editedFields.includes("amount") ? before.amount : sourceAmount,
        revertedFields: ["amount", "accounts"].filter((f) => !before.editedFields.includes(f)),
    }
}

/**
 * 口座の結合（`mergeAccount`）で、記録の中の口座を結合先へ付け替える（Issue #1700）。取引の支払いと同じく、結合先と同じ口座の
 * 支払いは合算し、1行になったら分けるのをやめて出金元だけで持つ（`planEntryMerge`）。付け替えが無ければ null
 */
export function remapSplitRestoreAccount(value: unknown, sourceId: number, targetId: number): unknown | null {
    const after = readAfter(value)
    if (!after) return null
    const restore = readSplitRestore(value)
    const swap = (id: number | null) => (id === sourceId ? targetId : id)
    const touches = after.fromAccountId === sourceId || after.payments.some((p) => p.accountId === sourceId) || restore?.before.fromAccountId === sourceId
    if (!touches) return null
    const payments: PaymentPart[] = []
    for (const p of after.payments) {
        const accountId = swap(p.accountId) as number
        const same = payments.find((q) => q.accountId === accountId)
        if (same) same.amount += p.amount
        else payments.push({ accountId, amount: p.amount })
    }
    const collapsed = payments.length === 1
    const nextAfter = {
        ...pickState(after),
        fromAccountId: collapsed ? payments[0].accountId : swap(after.fromAccountId),
        payments: collapsed ? [] : payments,
    }
    if (!restore) return { after: nextAfter }
    return { before: { ...pickState(restore.before), fromAccountId: swap(restore.before.fromAccountId), editedFields: [...restore.before.editedFields] }, after: nextAfter }
}

/**
 * 取引に付いた取り込みの記録から、外すときに品目を戻す元を1件選ぶ（Issue #1700）。記録は通常1件だが、取り込んだ取引を分けて
 * 反映待ちにし、カード明細と照合すると2件になる。金額が取引の金額に最も近いもの、同じなら古いものにする
 */
export function pickRestoreRecord<T extends { id: number; amount: number }>(records: readonly T[], entryAmount: number): T | null {
    return (
        [...records].sort((a, b) => Math.abs(a.amount - entryAmount) - Math.abs(b.amount - entryAmount) || a.id - b.id)[0] ?? null
    )
}
