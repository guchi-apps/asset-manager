/**
 * 支出の見直し（Issue #2028）のデータ。
 * 直近の締まった12期間を、会社関係を除いて集計する（推移表とは別の集計）。
 */
import { prisma } from "@/lib/prisma"
import { defaultHouseholdProfile, isHouseholdProfileKey, type HouseholdProfileKey } from "@/lib/household-stats"
import { loadAnalysisEntries, loadAnalysisPeriods } from "@/lib/ledger-analysis-service"
import { normalizePaydaySettings } from "@/lib/pay-period"
import { precedingPeriods, summarizeByPeriod } from "@/lib/ledger-trend"
import { buildSpendingReview, type SpendingReview } from "@/lib/spending-review"

export interface SpendingReviewData {
    profile: HouseholdProfileKey
    review: SpendingReview
}

/** 締まった12期間 + 今の期間 */
const PERIOD_COUNT = 13

export async function loadSpendingReview(userId: string): Promise<SpendingReviewData> {
    const [{ mode, period }, user, categories] = await Promise.all([
        loadAnalysisPeriods(userId, 0),
        prisma.user.findUnique({
            where: { id: userId },
            select: { paydayDay: true, paydayHolidayRule: true, birthYear: true, householdProfile: true },
        }),
        prisma.ledgerCategory.findMany({ where: { userId }, select: { id: true, name: true, parentId: true, statGroup: true } }),
    ])
    const payday = normalizePaydaySettings(user?.paydayDay, user?.paydayHolidayRule)
    const periods = precedingPeriods(period, PERIOD_COUNT, mode, payday)
    const closed = periods.slice(0, -1)
    const { entries, categories: summaryCategories, kindById } = await loadAnalysisEntries(userId, closed[0].start, closed[closed.length - 1].end)
    const series = summarizeByPeriod(
        closed,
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
        summaryCategories,
        { excludeWork: true }
    )

    const profile = isHouseholdProfileKey(user?.householdProfile)
        ? user.householdProfile
        : defaultHouseholdProfile(user?.birthYear, new Date().getFullYear())
    return { profile, review: buildSpendingReview(series.map((s) => s.summary), categories, profile) }
}
