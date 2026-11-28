/**
 * レシートの登録で、支払いを登録済みの複数の口座に分ける（Issue #1694）。DBに触らない純粋な関数だけを置く。
 *
 * 持ち方は手入力の「支払いを分ける」（`LedgerPayment`。#944）と同じ。違うのは入力の形で、レシートは
 * 1行目の「支払い口座」が残りの金額を持ち、足した行の金額だけを入れる（合計は常に支払額と一致する）。
 * 1行目を「あとで決める」にすると、残りはカード明細が届いたときに口座が決まる反映待ちになる（#1239）。
 */
import { parseYen } from "@/lib/ledger-input"
import { applyStatementToPayments, parsePayments, primaryPaymentAccount, sumPayments, type PaymentPart } from "@/lib/ledger-payments"
import { POINT_PAYMENT_OVER_ERROR } from "@/lib/ledger-point-payment"

/** 画面で足した支払いの1行 */
export interface ReceiptPayRow {
    /** アプリ外のポイント・クーポン（口座を持たず、支払額から引く） */
    point: boolean
    /** 口座の行の口座。未選択は null */
    accountId: number | null
    amount: number | null
}

export interface ReceiptSplitDraft {
    /** アプリ外のポイント・クーポンの合計（円） */
    pointSum: number
    /** 総額からポイントを引いた支払額。総額が未入力なら null */
    paid: number | null
    /** 1行目の口座が払う分（支払額から足した口座の行を引いた残り） */
    primaryAmount: number | null
    /** 足した口座の行があるとき、送る支払い。口座を分けていなければ null */
    split: ReceiptSplitRequest | null
    /** このままでは登録できない理由 */
    error: string | null
}

/** 登録のときに送る支払いの分け方 */
export interface ReceiptSplitRequest {
    /** 口座を決めた支払い */
    payments: PaymentPart[]
    /** 残りは「あとで決める」（カード明細と照合） */
    later: boolean
}

/**
 * 画面の行から、支払額と送る支払いを組み立てる。`primary` は1行目の口座（「あとで決める」なら null）。
 * 口座も金額も空の行は、足しただけの空行として読み飛ばす
 */
export function buildReceiptSplit(primary: number | null, rows: readonly ReceiptPayRow[], total: number | null): ReceiptSplitDraft {
    const pointSum = rows.filter((r) => r.point).reduce((acc, r) => acc + Math.max(0, r.amount ?? 0), 0)
    const paid = total === null ? null : total - pointSum
    const others = rows.filter((r) => !r.point && !(r.accountId === null && r.amount === null))
    const otherSum = others.reduce((acc, r) => acc + (r.amount ?? 0), 0)
    const primaryAmount = paid === null ? null : paid - otherSum
    const base = { pointSum, paid, primaryAmount, split: null }
    if (paid !== null && pointSum > 0 && paid < 0) return { ...base, error: POINT_PAYMENT_OVER_ERROR }
    if (others.length === 0) return { ...base, error: null }
    if (paid === 0 && pointSum > 0) return { ...base, error: "全額をポイント・クーポンで払うときは、ほかの支払いの行を外してください" }
    if (others.some((r) => r.accountId === null)) return { ...base, error: "支払いを足した行の口座を選んでください" }
    if (others.some((r) => r.amount === null || r.amount <= 0)) return { ...base, error: "支払いを足した行の金額を入れてください" }
    const parts = others.map((r) => ({ accountId: r.accountId as number, amount: r.amount as number }))
    const chosen = primary === null ? parts : [{ accountId: primary, amount: primaryAmount ?? 0 }, ...parts]
    if (new Set(chosen.map((p) => p.accountId)).size !== chosen.length) return { ...base, error: "同じ口座を2回選んでいます。金額をまとめてください" }
    if (primaryAmount !== null && primaryAmount <= 0) return { ...base, error: "足した支払いの合計は、支払額より小さくしてください" }
    return { ...base, split: { payments: chosen, later: primary === null }, error: null }
}

export interface ResolvedReceiptSplit {
    payments: PaymentPart[]
    later: boolean
    status: "CONFIRMED" | "PENDING_STATEMENT"
    /** 代表の口座。「あとで決める」なら null */
    fromAccountId: number | null
    /** カード明細と照合する口座。待たない・口座未定なら null */
    awaitedAccountId: number | null
    /** カード明細と照合する金額。待たなければ null */
    awaitedAmount: number | null
}

/**
 * 送られた支払いを検証して、取引の状態と代表の口座を決める。手入力と同じく、「あとで決める」か、
 * 明細が届く口座がちょうど1つなら反映待ち。それ以外は確定
 */
export function resolveReceiptSplit(
    request: { payments?: unknown; later?: unknown },
    paid: number,
    hasStatementFeed: (accountId: number) => boolean
): { ok: true; value: ResolvedReceiptSplit } | { ok: false; error: string } {
    const later = request.later === true
    const parsed = parsePayments(request.payments, paid, parseYen, { later })
    if (!parsed.ok) return parsed
    const payments = parsed.value
    if (payments.length === 0) return { ok: false, error: "支払いを分けるときは、口座と金額を入れてください" }
    if (later) {
        return {
            ok: true,
            value: { payments, later, status: "PENDING_STATEMENT", fromAccountId: null, awaitedAccountId: null, awaitedAmount: paid - sumPayments(payments) },
        }
    }
    const feeds = payments.filter((p) => hasStatementFeed(p.accountId))
    const pending = feeds.length === 1
    const primary = primaryPaymentAccount(payments, pending, hasStatementFeed)
    if (!primary.ok) return primary
    return {
        ok: true,
        value: {
            payments,
            later,
            status: pending ? "PENDING_STATEMENT" : "CONFIRMED",
            fromAccountId: primary.accountId,
            awaitedAccountId: pending ? feeds[0].accountId : null,
            awaitedAmount: pending ? feeds[0].amount : null,
        },
    }
}

export interface SplitTargetEntry {
    amount: number
    status: string
    fromAccountId: number | null
    fromHasStatementFeed: boolean
    payments: readonly PaymentPart[]
}

/**
 * 支払いを分けて登録するレシートを、既存の取引に付けられるか。
 * - `keep`: もう分けてある取引（手入力など）で、金額が支払額と同じ。支払いはそのままで根拠だけ付ける
 * - `reshape`: 分けていない取引。金額を支払額にして、支払いをレシートのとおりに分ける
 * - null: 付け先にしない
 */
export function splitTargetKind(entry: SplitTargetEntry, split: ResolvedReceiptSplit, paid: number): "keep" | "reshape" | null {
    const accountIds = new Set(split.payments.map((p) => p.accountId))
    if (entry.payments.length > 0) {
        return entry.amount === paid && entry.payments.some((p) => accountIds.has(p.accountId)) ? "keep" : null
    }
    // 口座未定の反映待ち（同じ支払いのメールなど）
    if (entry.fromAccountId === null) {
        if (entry.status !== "PENDING_STATEMENT") return null
        return entry.amount === paid || entry.amount === split.awaitedAmount ? "reshape" : null
    }
    // 待っている分と同じ金額の、カード明細（反映待ちを含む）
    const awaited = split.later ? entry.fromHasStatementFeed : entry.fromAccountId === split.awaitedAccountId
    if (awaited && entry.amount === split.awaitedAmount) return "reshape"
    // 1口座で記録した手入力など。届いたカード明細が全額なら、その口座は全額を払っているので分けない
    const statement = entry.status === "CONFIRMED" && entry.fromHasStatementFeed
    return !statement && accountIds.has(entry.fromAccountId) && entry.amount === paid ? "reshape" : null
}

/** 分けていない取引（`splitTargetKind` が reshape）を、レシートの支払いのとおりに分けた形 */
export function planSplitAttach(
    entry: SplitTargetEntry,
    split: ResolvedReceiptSplit,
    paid: number
): { amount: number; status: "CONFIRMED" | "PENDING_STATEMENT"; fromAccountId: number | null; payments: PaymentPart[] } {
    // 取引の口座がカード明細の分を持つ（届いた明細・その口座の反映待ち）なら、状態と口座は取引のまま
    const holdsAwaited =
        entry.fromAccountId !== null &&
        entry.amount === split.awaitedAmount &&
        (split.later ? entry.fromHasStatementFeed : entry.fromAccountId === split.awaitedAccountId)
    if (holdsAwaited) {
        const status = entry.status === "PENDING_STATEMENT" ? "PENDING_STATEMENT" : "CONFIRMED"
        // 「あとで決める」の分は、この取引の口座に決まる
        const payments = split.later
            ? applyStatementToPayments(split.payments, entry.fromAccountId as number, entry.amount, { later: true }).payments
            : split.payments
        return { amount: paid, status, fromAccountId: entry.fromAccountId, payments: payments.length > 1 ? payments : [] }
    }
    return { amount: paid, status: split.status, fromAccountId: split.fromAccountId, payments: split.payments }
}
