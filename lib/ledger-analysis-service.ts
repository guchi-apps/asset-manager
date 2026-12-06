/**
 * 家計の分析画面（`/household`。Issue #821）のデータ。
 */
import { prisma } from "@/lib/prisma"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { normalizePaydaySettings } from "@/lib/pay-period"
import {
    elapsedMonths,
    normalizePeriodMode,
    periodContaining,
    shiftPeriod,
    yearOfDate,
    yearPeriod,
    type LedgerPeriod,
    type LedgerPeriodMode,
} from "@/lib/ledger-period"
import { precedingPeriods, summarizeByPeriod, type PeriodSummary } from "@/lib/ledger-trend"
import { isWorkCategory } from "@/lib/ledger-summary"
import { effectiveAdvanceTotal, scaleLinesToOwn } from "@/lib/ledger-advances"
import { expandSpread, spreadAwareDateWhere } from "@/lib/ledger-spread"

export interface CategoryLineView {
    date: string
    place: string | null
    name: string
    amount: number
    /** 特別な支出の取引の品目（#835） */
    special: boolean
}

/** 見る単位（#977）。月は給料日区切り or 暦月の1期間、年はその12期間 */
export type AnalysisUnit = "month" | "year"

export function normalizeAnalysisUnit(value: unknown): AnalysisUnit {
    return value === "year" ? "year" : "month"
}

export interface HouseholdAnalysis {
    mode: LedgerPeriodMode
    unit: AnalysisUnit
    /** 年単位で、選んだ年のうち今日までに始まった月の数（月単位では 1） */
    monthsElapsed: number
    /** 選んだ期間が今日を含む（年の途中・月の途中）か */
    ongoing: boolean
    offset: number
    /** 会社関係を除いて見ているか（#835） */
    excludeWork: boolean
    period: LedgerPeriod
    /** 古い順。最後が選んだ期間 */
    series: PeriodSummary[]
    /** 選んだ期間の支出の品目を、カテゴリ（中分類、無ければ大分類、未分類は "none"）ごとに金額の大きい順で */
    expenseLines: Record<string, CategoryLineView[]>
}

const TREND_COUNT = 12
const YEAR_TREND_COUNT = 5
const MAX_OFFSET = { month: 240, year: 20 } as const
const LINES_PER_CATEGORY = 30

/** 分析で見る期間（#1757 で切り出し）。選んだ期間と、それを最後にした推移の期間（古い順） */
export interface AnalysisPeriods {
    mode: LedgerPeriodMode
    today: string
    safeOffset: number
    period: LedgerPeriod
    periods: LedgerPeriod[]
    ongoing: boolean
    monthsElapsed: number
}

export async function loadAnalysisPeriods(userId: string, offset: number, unit: AnalysisUnit = "month"): Promise<AnalysisPeriods> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { paydayDay: true, paydayHolidayRule: true, ledgerPeriodMode: true },
    })
    const mode = normalizePeriodMode(user?.ledgerPeriodMode)
    const payday = normalizePaydaySettings(user?.paydayDay, user?.paydayHolidayRule)
    const today = getCalendarDayKey(new Date())
    const limit = MAX_OFFSET[unit]
    const safeOffset = Number.isInteger(offset) ? Math.max(-limit, Math.min(limit, offset)) : 0
    let period: LedgerPeriod
    let periods: LedgerPeriod[]
    if (unit === "year") {
        const year = yearOfDate(today, mode, payday) + safeOffset
        period = yearPeriod(year, mode, payday)
        periods = Array.from({ length: YEAR_TREND_COUNT }, (_, i) => yearPeriod(year - (YEAR_TREND_COUNT - 1) + i, mode, payday))
    } else {
        period = shiftPeriod(periodContaining(today, mode, payday), safeOffset, mode, payday)
        periods = precedingPeriods(period, TREND_COUNT, mode, payday)
    }
    const ongoing = period.start <= today && today <= period.end
    const monthsElapsed = unit === "year" ? elapsedMonths(period, today, mode, payday) : 1
    return { mode, today, safeOffset, period, periods, ongoing, monthsElapsed }
}

/**
 * 分析で数える取引を読む（#1757 で切り出し）。按分した支出（#1252）は月ごとに展開し、立て替えの合計（#880）を付けて返す。
 * カテゴリ別の推移とカテゴリの詳細が同じ取引を数えるよう、どちらもここを通す。
 */
export async function loadAnalysisEntries(userId: string, start: string, end: string) {
    const [rawEntries, categories, accounts] = await Promise.all([
        prisma.ledgerEntry.findMany({
            where: { userId, ...spreadAwareDateWhere(start, end) },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] }, advances: { select: { amount: true } } },
        }),
        prisma.ledgerCategory.findMany({ where: { userId }, select: { id: true, name: true, parentId: true, order: true, workRelated: true } }),
        prisma.ledgerAccount.findMany({ where: { userId }, select: { id: true, kind: true } }),
    ])
    const entries = expandSpread(
        rawEntries.map((e) => ({ ...e, advanceTotal: e.advances.reduce((acc, a) => acc + a.amount, 0) })),
        { start, end }
    )
    return { entries, categories, kindById: new Map(accounts.map((a) => [a.id, a.kind])) }
}

export async function loadHouseholdAnalysis(
    userId: string,
    offset: number,
    excludeWork = false,
    unit: AnalysisUnit = "month"
): Promise<HouseholdAnalysis> {
    const { mode, safeOffset, period, periods, ongoing, monthsElapsed } = await loadAnalysisPeriods(userId, offset, unit)
    const { entries, categories, kindById } = await loadAnalysisEntries(userId, periods[0].start, period.end)

    const series = summarizeByPeriod(
        periods,
        entries.map((e) => ({
            date: e.date,
            kind: e.kind,
            status: e.status,
            amount: e.amount,
            excludeFromTotals: e.excludeFromTotals,
            special: e.special,
            toAccountId: e.toAccountId,
            toAccountKind: e.toAccountId != null ? kindById.get(e.toAccountId) ?? null : null,
            advanceTotal: e.advanceTotal,
            lines: e.lines.map((l) => ({ amount: l.amount, categoryId: l.categoryId })),
        })),
        categories,
        { excludeWork }
    )
    const categoryById = new Map(categories.map((c) => [c.id, c]))

    const expenseLines: Record<string, CategoryLineView[]> = {}
    for (const entry of entries) {
        if (entry.kind !== "EXPENSE" || entry.excludeFromTotals) continue
        if (entry.date < period.start || entry.date > period.end) continue
        const allLines: { categoryId: number | null; name: string; amount: number }[] =
            entry.lines.length > 0 ? entry.lines : [{ categoryId: null, name: "", amount: entry.amount }]
        // 立て替えた分（#880）は自分の支出に入れない。品目を自分の分の割合で縮める
        const advanced = effectiveAdvanceTotal(entry.amount, entry.advanceTotal)
        const lines = advanced > 0 ? scaleLinesToOwn(allLines, entry.amount - advanced).filter((l) => l.amount !== 0) : allLines
        for (const line of lines) {
            if (excludeWork && isWorkCategory(categoryById, line.categoryId)) continue
            const key = line.categoryId != null ? String(line.categoryId) : "none"
            ;(expenseLines[key] ??= []).push({
                date: entry.date,
                place: entry.place,
                name: line.name || entry.place || "",
                amount: line.amount,
                special: entry.special,
            })
        }
    }
    for (const key of Object.keys(expenseLines)) {
        expenseLines[key] = expenseLines[key].sort((a, b) => b.amount - a.amount).slice(0, LINES_PER_CATEGORY)
    }

    return { mode, unit, monthsElapsed, ongoing, offset: safeOffset, excludeWork, period, series, expenseLines }
}
