/**
 * データ連携の「口座の対応」「カテゴリの対応」の振り分けと、取得した残高と家計簿の口座の一致（Issue #2171）。
 * **純粋関数だけを置く**（クライアントコンポーネントから読む）。
 */

/** 取り込み元から取得した残高1つ。MEは預金と負債を分けて持つ（同じ金融機関名が両方に出るため） */
export interface RowBalance {
    /** `point` はポイント・マイルの数量（円ではない。#2195） */
    kind: "any" | "deposit" | "liability" | "point"
    amount: number
}

export type AccountTab = "attention" | "done" | "empty"

export interface AccountTabRow {
    target: "ACCOUNT" | "INFO_SOURCE" | null
    accountId: number | null
    entryCount: number
    sourceCount?: number
    balances?: readonly unknown[]
    followsBase?: unknown
}

/** 要対応（未対応）・対応済み・明細なし（未対応で、明細も残高も無い連携先。#2155）に分ける。バッジとタブはこの1つで数える */
export function accountRowTab(row: AccountTabRow, accountIds: ReadonlySet<number>): AccountTab {
    if (row.followsBase || row.target === "INFO_SOURCE") return "done"
    if (row.target === "ACCOUNT" && row.accountId !== null && accountIds.has(row.accountId)) return "done"
    return row.entryCount === 0 && row.sourceCount === 0 && !row.balances?.length ? "empty" : "attention"
}

export interface MatchableAccount {
    id: number
    kind: string
    purpose: string | null
    hidden: boolean
    balance: number
}

function isDebtAccount(account: MatchableAccount): boolean {
    return account.kind === "CARD" || account.purpose === "CREDIT_CARD" || account.purpose === "DEBT"
}

/** 取得した残高と金額が一致する口座。0円はどの口座にも当たるので一致にしない */
export function matchingAccountIds(balances: readonly RowBalance[], accounts: readonly MatchableAccount[]): Set<number> {
    const ids = new Set<number>()
    for (const account of accounts) {
        if (account.hidden) continue
        const debt = isDebtAccount(account)
        const hit = balances.some((b) => {
            if (b.amount === 0) return false
            if (b.kind === "point") return account.kind === "POINT" && b.amount === account.balance
            if (b.kind === "any") return b.amount === account.balance
            // MEの負債は符号を持たない形で届いても比べられるようにする
            if (b.kind === "liability") return debt && account.balance <= 0 && Math.abs(b.amount) === -account.balance
            return !debt && b.amount === account.balance
        })
        if (hit) ids.add(account.id)
    }
    return ids
}
