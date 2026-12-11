/**
 * レシートの確認画面の「ポイント還元」欄（#1933）。DBに触らない純粋な関数だけを置く。
 */
import { resolveReceiptSplit, type ReceiptSplitRequest } from "@/lib/receipt-payment-split"

/**
 * 自動計算の行（PayPayポイントなど）を出すポイント口座と、元の口座が払う金額。出さないときは null。
 * 取引の入力画面と同じく、その場で確定する支払いだけに出す（反映待ちは自動計算に数えないため）。
 * `accountId` は支払い口座（「あとで決める」は null）、`split` は口座を分けたときの指定、`paid` はアプリ外のポイントを引いた支払額
 */
export function receiptAutoPoint<P extends { pointSourceAccountId: number | null }>({
    accounts,
    pointAccounts,
    accountId,
    split,
    paid,
}: {
    accounts: readonly { id: number; hasStatementFeed: boolean }[]
    pointAccounts: readonly P[]
    accountId: number | null
    split: ReceiptSplitRequest | null
    paid: number | null
}): { account: P; paid: number } | null {
    if (paid === null || paid <= 0) return null
    const hasFeed = (id: number) => accounts.find((a) => a.id === id)?.hasStatementFeed ?? false
    let payments: { accountId: number; amount: number }[]
    if (split) {
        const resolved = resolveReceiptSplit(split, paid, hasFeed)
        if (!resolved.ok || resolved.value.status !== "CONFIRMED") return null
        payments = split.payments
    } else {
        if (accountId === null || hasFeed(accountId)) return null
        payments = [{ accountId, amount: paid }]
    }
    for (const account of pointAccounts) {
        const amount = payments.filter((p) => p.accountId === account.pointSourceAccountId).reduce((acc, p) => acc + p.amount, 0)
        if (amount > 0) return { account, paid: amount }
    }
    return null
}

/**
 * 登録で送るポイント。自動計算の行は入れたときだけ（空は自動計算のまま。"0" は「付かなかった」）、
 * ポイントカードの行は口座とポイント数の両方があるものだけを送る。`autoAccountId` は自動計算の行を出していなければ null
 */
export function buildReceiptPointEarnings(
    autoAccountId: number | null,
    autoValue: string,
    rows: readonly { accountId: string; points: string }[]
): { accountId: number; points: string }[] {
    return [
        ...(autoAccountId !== null && autoValue.trim() !== "" ? [{ accountId: autoAccountId, points: autoValue.trim() }] : []),
        ...rows.filter((r) => r.accountId !== "" && r.points.trim() !== "").map((r) => ({ accountId: Number(r.accountId), points: r.points.trim() })),
    ]
}
