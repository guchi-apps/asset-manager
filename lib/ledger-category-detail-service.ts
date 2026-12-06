/**
 * 家計簿「カテゴリ」タブの詳細（Issue #1757）。大分類1つについて、よく使う支払い先と最近の取引を返す。
 * カテゴリ別の推移（`summarizeLedger`）と同じ取引・同じ品目の金額で数える（`countedLines`）ため、
 * 支払い先の合計は推移の同じ期間の合計と一致する。
 */
import { loadAnalysisEntries, loadAnalysisPeriods } from "@/lib/ledger-analysis-service"
import { countedLines, topCategoryKeyOf, type SummaryCategory, type SummaryEntryKind } from "@/lib/ledger-summary"

export type CategoryDetailKind = "expense" | "income"

export interface CategoryPayee {
    /** 支払い先（入金元）。無い取引は null */
    place: string | null
    amount: number
    /** 取引の件数（按分した支出は月ごとに1件） */
    count: number
}

export interface CategoryRecentEntry {
    entryId: number
    date: string
    place: string | null
    /** 品目名（複数ならはじめの品目） */
    name: string
    amount: number
}

export interface CategoryDetail {
    /** 集計した範囲（推移と同じ12期間） */
    start: string
    end: string
    /** 範囲内の合計。推移の各期間の合計を足したものと一致する */
    total: number
    payees: CategoryPayee[]
    recent: CategoryRecentEntry[]
}

export interface DetailEntry {
    id: number
    date: string
    kind: SummaryEntryKind
    status: "CONFIRMED" | "PENDING_STATEMENT" | "MATCH_PENDING"
    amount: number
    excludeFromTotals: boolean
    toAccountId: number | null
    advanceTotal?: number
    place: string | null
    lines: readonly { amount: number; categoryId: number | null; name: string }[]
}

export const PAYEE_LIMIT = 5
export const RECENT_LIMIT = 5

/** DBに触らない集計。`topKey` は大分類の id（文字列）か未分類の "none" */
export function summarizeCategoryDetail(
    entries: readonly DetailEntry[],
    categoryList: readonly SummaryCategory[],
    topKey: string,
    kind: CategoryDetailKind,
    range: { start: string; end: string },
    /** 最近の取引に、これより後の日付（予定の取引）を出さない */
    today: string = range.end
): CategoryDetail {
    const categories = new Map(categoryList.map((c) => [c.id, c]))
    const entryKind = kind === "expense" ? "EXPENSE" : "INCOME"
    const payees = new Map<string, CategoryPayee>()
    const hits: CategoryRecentEntry[] = []
    let total = 0
    for (const entry of entries) {
        if (entry.kind !== entryKind || entry.date < range.start || entry.date > range.end) continue
        const lines = countedLines({ ...entry, toAccountKind: null }, (amount) => ({ amount, categoryId: null, name: "" }))
        if (!lines) continue
        const mine = lines.filter((l) => topCategoryKeyOf(categories, l.categoryId) === topKey)
        if (mine.length === 0) continue
        const amount = mine.reduce((sum, l) => sum + l.amount, 0)
        total += amount
        const place = entry.place?.trim() || null
        const key = place ?? ""
        const payee = payees.get(key) ?? { place, amount: 0, count: 0 }
        payee.amount += amount
        payee.count += 1
        payees.set(key, payee)
        hits.push({ entryId: entry.id, date: entry.date, place, name: mine.find((l) => l.name)?.name ?? "", amount })
    }
    return {
        start: range.start,
        end: range.end,
        total,
        payees: [...payees.values()]
            .filter((p) => p.amount !== 0)
            .sort((a, b) => b.amount - a.amount || b.count - a.count)
            .slice(0, PAYEE_LIMIT),
        recent: hits
            .filter((h) => h.amount !== 0 && h.date <= today)
            .sort((a, b) => (a.date === b.date ? b.entryId - a.entryId : a.date < b.date ? 1 : -1))
            .slice(0, RECENT_LIMIT),
    }
}

/** カテゴリタブの推移（今の期間を最後にした12期間）と同じ範囲で、大分類1つの詳細を読む */
export async function loadCategoryDetail(userId: string, topKey: string, kind: CategoryDetailKind): Promise<CategoryDetail> {
    const { period, periods, today } = await loadAnalysisPeriods(userId, 0, "month")
    const range = { start: periods[0].start, end: period.end }
    const { entries, categories } = await loadAnalysisEntries(userId, range.start, range.end)
    return summarizeCategoryDetail(entries, categories, topKey, kind, range, today)
}
