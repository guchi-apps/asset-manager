/**
 * 明細の画像から読んだ取引を登録するための判定（Issue #2084）。DBに触らない純粋な関数。
 * 種類と相手の口座の初期値、画像をまたぐ重複の除去、登録済みかどうかの判定を持つ。決まりは `docs/ledger-balance-record.md`。
 */
import type { ManualEntryKind } from "@/lib/ledger-input"
import { dayDistance, MANUAL_DATE_TOLERANCE_DAYS } from "@/lib/ledger-match"

/** 明細の行が何の動きか（AIが読み取る） */
export const STATEMENT_NATURES = ["income", "expense", "refund", "card_payment", "cash_withdrawal", "cash_deposit", "transfer"] as const
export type StatementNature = (typeof STATEMENT_NATURES)[number]

/** 一度に登録できる取引の件数 */
export const MAX_STATEMENT_ENTRIES = 200

/** 画像から読んだ明細1行 */
export interface ReadStatementRow {
    date: string
    /** 画面の表記の入出金額（入金は正、出金は負）。0は含めない */
    change: number
    /** その行のあとの残高。書かれていなければ null */
    balance: number | null
    description: string
    nature: StatementNature
    /** AIが選んだ相手の口座 */
    counterAccountId: number | null
    /** AIが選んだカテゴリ */
    categoryId: number | null
}

export interface ImportAccount {
    id: number
    name: string
    kind: string
    withdrawalAccountId: number | null
    /** 非表示の口座は、相手の口座の候補にしない */
    hidden?: boolean
}

/** 明細の行が、その口座の残高を増やすか（in）減らすか（out） */
export type Direction = "in" | "out"

/** カードの画面は利用額を正の数で書くので、カードの口座は符号ではなく内容で向きを決める */
export function statementDirection(row: Pick<ReadStatementRow, "change" | "nature">, accountKind: string | null): Direction {
    if (accountKind === "CARD") {
        if (row.nature === "expense") return "out"
        if (row.nature === "refund" || row.nature === "income" || row.nature === "card_payment") return "in"
    }
    return row.change > 0 ? "in" : "out"
}

export interface EntrySuggestion {
    kind: ManualEntryKind
    /** 振替の相手の口座。決められなければ null（画面で選ぶ） */
    counterAccountId: number | null
}

/** 種類と相手の口座の初期値。口座が決まっていないときは収入か支出にする */
export function suggestEntry(row: ReadStatementRow, accountId: number | null, accounts: readonly ImportAccount[]): EntrySuggestion {
    const account = accounts.find((a) => a.id === accountId)
    const direction = statementDirection(row, account?.kind ?? null)
    const plain: EntrySuggestion = { kind: direction === "in" ? "INCOME" : "EXPENSE", counterAccountId: null }
    if (!account) return plain
    /** 候補が1つならそれ。AIの選んだ口座が候補にあれば優先する */
    const pick = (candidates: readonly ImportAccount[]): number | null =>
        candidates.find((c) => c.id === row.counterAccountId)?.id ?? (candidates.length === 1 ? candidates[0].id : null)
    const transfer = (candidates: readonly ImportAccount[]): EntrySuggestion => ({ kind: "TRANSFER", counterAccountId: pick(candidates) })
    const others = accounts.filter((a) => a.id !== account.id && !a.hidden)

    if (account.kind === "CARD") {
        // カードの画面の「支払い」は、引き落とし口座からの振替
        if (row.nature !== "card_payment" || direction !== "in") return plain
        const banks = others.filter((a) => a.id === account.withdrawalAccountId)
        return transfer(banks.length > 0 ? banks : others.filter((a) => a.kind === "BANK"))
    }
    if (row.nature === "card_payment" && direction === "out") {
        const linked = others.filter((a) => a.kind === "CARD" && a.withdrawalAccountId === account.id)
        return transfer(linked.length > 0 ? linked : others.filter((a) => a.kind === "CARD"))
    }
    if ((row.nature === "cash_withdrawal" && direction === "out") || (row.nature === "cash_deposit" && direction === "in")) {
        return account.kind === "CASH" ? plain : transfer(others.filter((a) => a.kind === "CASH"))
    }
    if (row.nature === "transfer") {
        const chosen = others.find((a) => a.id === row.counterAccountId)?.id
        return { kind: "TRANSFER", counterAccountId: chosen ?? accountNamedIn(row.description, others) }
    }
    return plain
}

/**
 * 摘要に名前が出てくる口座（`普通 円 旅行` → 「◯◯ 旅行」）。口座名の最後の語で比べ、1つに決まるときだけ返す（#2231）。
 */
function accountNamedIn(description: string, accounts: readonly ImportAccount[]): number | null {
    const normalize = (text: string) => text.normalize("NFKC").toUpperCase()
    const text = normalize(description)
    const found = accounts.filter((a) => {
        const word = normalize(a.name).trim().split(/\s+/).at(-1) ?? ""
        return word.length >= 2 && text.includes(word)
    })
    return found.length === 1 ? found[0].id : null
}

function identityOf(row: ReadStatementRow): string {
    // 残高があれば行を特定できる。無ければ摘要も合わせる
    const rest = row.balance !== null ? `b:${row.balance}` : `d:${row.description.replace(/\s+/g, "")}`
    return `${row.date}|${row.change}|${rest}`
}

/**
 * 同じ口座を写した複数の画像の行をまとめる。画像が重なって同じ行が写るので、同じ内容の行は
 * 「1枚の中の件数の最大」だけ残す（同じ日・同じ金額の2件は2件のまま）。
 */
export function mergeStatementRows<T extends ReadStatementRow>(existing: readonly T[], added: readonly T[]): T[] {
    const counts = new Map<string, number>()
    for (const row of existing) counts.set(identityOf(row), (counts.get(identityOf(row)) ?? 0) + 1)
    const extra = added.filter((row) => {
        const left = counts.get(identityOf(row)) ?? 0
        if (left === 0) return true
        counts.set(identityOf(row), left - 1)
        return false
    })
    return [...existing, ...extra].sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * 別々の欄になった画像の行のうち、前の欄と重なる行。口座をあとから選ぶと欄はまとまらないので、ここで除く。
 * 数え方は `mergeStatementRows` と同じ。`group` が null（口座が決まっていない）の欄は比べない。
 */
export function findRepeatedRows<T extends ReadStatementRow>(groups: readonly { group: string | null; rows: readonly T[] }[]): Set<T> {
    const seen = new Map<string, T[]>()
    const repeated = new Set<T>()
    for (const { group, rows } of groups) {
        if (group === null) continue
        const before = seen.get(group) ?? []
        const merged = mergeStatementRows(before, rows)
        const kept = new Set(merged)
        for (const row of rows) if (!kept.has(row)) repeated.add(row)
        seen.set(group, merged)
    }
    return repeated
}

/** 家計簿にある取引が、ある口座の残高を動かした分 */
export interface Movement {
    entryId: number
    /** 口座未定の反映待ちは null */
    accountId: number | null
    date: string
    /** 残高の動き（増えたら正） */
    amount: number
}

/** 判定に使う、画面の取引1行 */
export interface CandidateRow {
    key: number
    accountId: number | null
    date: string
    /** 残高の動き（増えたら正） */
    amount: number
    kind: ManualEntryKind
    counterAccountId: number | null
}

/**
 * 登録の対象から外す理由。
 * - `duplicate`: 同じ口座を写した別の画像の行と重なっている（`findRepeatedRows`）
 * - `registered`: 同じ口座・同じ向き・同じ金額の取引が近い日付にある
 * - `paired`: 読み取った中に、同じ振替の相手側の行がある
 * - `counterpart`: 振替の相手の口座に、反対向き・同じ金額の取引がある
 * - `pendingReceipt`: 口座未定の反映待ちに同じ金額の支払いがある
 */
export type ExcludeReason = "duplicate" | "registered" | "paired" | "counterpart" | "pendingReceipt"

const fits = (a: string, b: string) => dayDistance(a, b) <= MANUAL_DATE_TOLERANCE_DAYS

/** 行ごとの、外す理由（無ければ入らない）。取引1件が打ち消せるのは、口座ごとに1行だけ */
export function judgeStatementRows(rows: readonly CandidateRow[], movements: readonly Movement[]): Map<number, ExcludeReason> {
    const reasons = new Map<number, ExcludeReason>()
    const used = new Set<Movement>()
    // 幅が同じ区間どうしなので、日付の順に取れる中で最も古いものを取れば、組める数が最大になる
    const sorted = [...movements].sort((a, b) => a.date.localeCompare(b.date))
    const ordered = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.key - b.key)
    const take = (accountId: number | null, amount: number, date: string): boolean => {
        const found = sorted.find((m) => !used.has(m) && m.accountId === accountId && m.amount === amount && fits(m.date, date))
        if (found) used.add(found)
        return found !== undefined
    }
    for (const row of ordered) {
        if (row.accountId !== null && take(row.accountId, row.amount, row.date)) reasons.set(row.key, "registered")
    }
    const paired = new Set<number>()
    // 出金側を残す
    const transfers = ordered.filter((r) => r.kind === "TRANSFER" && r.counterAccountId !== null).sort((a, b) => a.amount - b.amount)
    for (const row of transfers) {
        if (reasons.has(row.key) || paired.has(row.key)) continue
        const other = ordered.find(
            (o) =>
                o.key !== row.key &&
                !reasons.has(o.key) &&
                !paired.has(o.key) &&
                o.accountId === row.counterAccountId &&
                o.amount === -row.amount &&
                (o.kind !== "TRANSFER" || o.counterAccountId === row.accountId) &&
                fits(o.date, row.date)
        )
        if (!other) continue
        paired.add(row.key)
        reasons.set(other.key, "paired")
    }
    for (const row of ordered) {
        if (reasons.has(row.key)) continue
        if (row.kind === "TRANSFER" && row.counterAccountId !== null && take(row.counterAccountId, -row.amount, row.date)) reasons.set(row.key, "counterpart")
        else if (row.kind === "EXPENSE" && take(null, row.amount, row.date)) reasons.set(row.key, "pendingReceipt")
    }
    return reasons
}
