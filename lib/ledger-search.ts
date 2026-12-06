/**
 * 取引明細の検索（Issue #1755）。URLのクエリと検索条件の行き来、Prismaの検索条件の組み立て。
 * サーバー・クライアントの両方から使うので、Prismaは型だけを読み込む。
 */
import type { Prisma } from "@prisma/client"

import { parseDay } from "@/lib/date-field"
import { effectiveAdvanceTotal } from "@/lib/ledger-advances"

/** 種類の絞り込み。`other` は精算と残高調整 */
export const SEARCH_KINDS = ["expense", "income", "transfer", "other"] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]

export const SEARCH_KIND_LABELS: Record<SearchKind, string> = {
    expense: "支出",
    income: "収入",
    transfer: "振替",
    other: "精算・調整",
}

export interface LedgerSearchFilters {
    /** 支払い先・品目名・メモ・相手の名前。空白区切りはすべてを含むもの */
    q: string
    /** `YYYY-MM-DD`。空は指定なし */
    from: string
    to: string
    /** 金額（取引全体。返金はマイナス） */
    min: number | null
    max: number | null
    accountIds: number[]
    /** 口座を決めていない支出も含める */
    unassigned: boolean
    /** `none` は未分類 */
    category: number | "none" | null
    kinds: SearchKind[]
}

export const EMPTY_SEARCH_FILTERS: LedgerSearchFilters = {
    q: "",
    from: "",
    to: "",
    min: null,
    max: null,
    accountIds: [],
    unassigned: false,
    category: null,
    kinds: [],
}

const MAX_QUERY_LENGTH = 64
const MAX_TERMS = 5
const MAX_AMOUNT = 2_000_000_000

type RawParams = Record<string, string | string[] | undefined>

function first(value: string | string[] | undefined): string {
    return (Array.isArray(value) ? value[0] : value) ?? ""
}

function parseAmount(value: string): number | null {
    if (!/^-?\d+$/.test(value.trim())) return null
    const n = Number(value)
    return Math.abs(n) <= MAX_AMOUNT ? n : null
}

function parseId(value: string): number | null {
    if (!/^\d+$/.test(value)) return null
    const n = Number(value)
    return n > 0 && n <= MAX_AMOUNT ? n : null
}

/** URLのクエリを検索条件へ。不正な値は指定なしとして扱う */
export function parseSearchFilters(params: RawParams): LedgerSearchFilters {
    const from = first(params.from)
    const to = first(params.to)
    const accounts = first(params.account).split(",")
    const kinds = first(params.kind).split(",")
    const category = first(params.category)
    return {
        q: first(params.q).trim().slice(0, MAX_QUERY_LENGTH),
        from: parseDay(from) ? from : "",
        to: parseDay(to) ? to : "",
        min: parseAmount(first(params.min)),
        max: parseAmount(first(params.max)),
        accountIds: [...new Set(accounts.map(parseId).filter((id): id is number => id !== null))],
        unassigned: accounts.includes("none"),
        category: category === "none" ? "none" : parseId(category),
        kinds: SEARCH_KINDS.filter((k) => kinds.includes(k)),
    }
}

/** 検索条件をURLのクエリへ（指定の無い項目は出さない） */
export function searchQueryString(filters: LedgerSearchFilters, limit?: number): string {
    const params = new URLSearchParams()
    if (filters.q.trim()) params.set("q", filters.q.trim())
    if (filters.from) params.set("from", filters.from)
    if (filters.to) params.set("to", filters.to)
    if (filters.min !== null) params.set("min", String(filters.min))
    if (filters.max !== null) params.set("max", String(filters.max))
    const accounts = [...filters.accountIds.map(String), ...(filters.unassigned ? ["none"] : [])]
    if (accounts.length > 0) params.set("account", accounts.join(","))
    if (filters.category !== null) params.set("category", String(filters.category))
    if (filters.kinds.length > 0) params.set("kind", filters.kinds.join(","))
    if (limit !== undefined) params.set("limit", String(limit))
    return params.toString()
}

/** キーワード以外で指定している条件の数（スマホの「条件」ボタンの印） */
export function countConditions(filters: LedgerSearchFilters): number {
    return [
        filters.from !== "" || filters.to !== "",
        filters.min !== null || filters.max !== null,
        filters.accountIds.length > 0 || filters.unassigned,
        filters.category !== null,
        filters.kinds.length > 0,
    ].filter(Boolean).length
}

const KIND_VALUES: Record<SearchKind, ("EXPENSE" | "INCOME" | "TRANSFER" | "ADJUSTMENT" | "SETTLEMENT")[]> = {
    expense: ["EXPENSE"],
    income: ["INCOME"],
    transfer: ["TRANSFER"],
    other: ["SETTLEMENT", "ADJUSTMENT"],
}

/**
 * 検索条件を `ledgerEntry` の where へ。`categories` は大分類を選んだときに中分類を含めるために使う。
 * どの条件を指定しても `userId` は外れない。
 */
export function buildSearchWhere(
    userId: string,
    filters: LedgerSearchFilters,
    categories: readonly { id: number; parentId: number | null }[]
): Prisma.LedgerEntryWhereInput {
    const and: Prisma.LedgerEntryWhereInput[] = []

    for (const term of filters.q.split(/\s+/).filter(Boolean).slice(0, MAX_TERMS)) {
        and.push({
            OR: [
                { place: { contains: term } },
                { memo: { contains: term } },
                { counterparty: { contains: term } },
                { lines: { some: { name: { contains: term } } } },
                { advances: { some: { counterparty: { contains: term } } } },
            ],
        })
    }

    if (filters.from || filters.to) {
        and.push({ date: { ...(filters.from && { gte: filters.from }), ...(filters.to && { lte: filters.to }) } })
    }
    if (filters.min !== null || filters.max !== null) {
        and.push({ amount: { ...(filters.min !== null && { gte: filters.min }), ...(filters.max !== null && { lte: filters.max }) } })
    }
    if (filters.kinds.length > 0) {
        and.push({ kind: { in: filters.kinds.flatMap((k) => KIND_VALUES[k]) } })
    }

    const accountOr: Prisma.LedgerEntryWhereInput[] = []
    if (filters.accountIds.length > 0) {
        const ids = { in: filters.accountIds }
        accountOr.push({ fromAccountId: ids }, { toAccountId: ids }, { payments: { some: { accountId: ids } } })
    }
    if (filters.unassigned) {
        // `isUnassignedEntry` と同じ条件（後払いと、全額ポイント払いは含めない）
        accountOr.push({
            kind: "EXPENSE",
            fromAccountId: null,
            counterparty: null,
            NOT: { amount: 0, lines: { some: { pointPayment: true } } },
        })
    }
    if (accountOr.length > 0) and.push({ OR: accountOr })

    if (filters.category === "none") {
        // `isUncategorizedEntry` と同じ条件
        and.push({
            kind: { in: ["EXPENSE", "INCOME"] },
            excludeFromTotals: false,
            OR: [{ lines: { none: {} } }, { lines: { some: { categoryId: null } } }],
        })
    } else if (filters.category !== null) {
        const selected = filters.category
        const ids = [selected, ...categories.filter((c) => c.parentId === selected).map((c) => c.id)]
        and.push({ lines: { some: { categoryId: { in: ids } } } })
    }

    return and.length > 0 ? { userId, AND: and } : { userId }
}

/**
 * 検索結果のうち、合計に数える支出・収入の where。条件は `dayExpenseTotal`（`lib/ledger-filters.ts`）と同じで、
 * 照合待ちと集計に含めないものは数えない。合計はDB側で足す（#1763）。
 */
export function countedSearchWhere(where: Prisma.LedgerEntryWhereInput, kind: "EXPENSE" | "INCOME"): Prisma.LedgerEntryWhereInput {
    return { AND: [where, { kind, status: { not: "MATCH_PENDING" }, excludeFromTotals: false }] }
}

/**
 * 検索結果の支出の合計。DBで足した金額の合計から、立て替えた分を引く。引く額は取引ごとに金額で頭打ちに
 * するのでDBでは足せず、立て替えのある支出だけを読んで渡す。
 */
export function searchExpenseTotal(amountSum: number, advanced: readonly { amount: number; advances: readonly { amount: number }[] }[]): number {
    return advanced.reduce(
        (total, e) => total - effectiveAdvanceTotal(e.amount, e.advances.reduce((acc, a) => acc + a.amount, 0)),
        amountSum
    )
}
