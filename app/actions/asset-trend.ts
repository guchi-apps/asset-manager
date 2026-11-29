"use server"

import { getCurrentUserId } from "@/lib/auth"
import { getFinancialSnapshot } from "@/lib/user-financial-snapshot"
import { getPaydaySettings } from "@/app/actions/pay-period"
import { loadAccountBalanceSeries } from "@/lib/ledger-service"
import { buildBreakdownTrend, type BreakdownTrendPoint } from "@/lib/breakdown-trend"
import { buildPayPeriods } from "@/lib/pay-period"
import { getCalendarDayKey } from "@/lib/valuation-day"

/** ホームの内訳（6区分）の月次推移（#1708）。古い順。記録が無ければ空 */
export async function getAssetTrend(): Promise<BreakdownTrendPoint[]> {
    const userId = await getCurrentUserId()
    if (!userId) return []

    const today = getCalendarDayKey(new Date())
    const [{ categories, historyPoints }, settings, accounts] = await Promise.all([
        getFinancialSnapshot(),
        getPaydaySettings(),
        loadAccountBalanceSeries(userId, today),
    ])
    // 起点は資産の記録の始まり。記録が無いときだけ口座の取引の始まりにする
    const from = historyPoints[0]?.date.slice(0, 10) ?? accounts.map((a) => a.series.start).sort()[0]
    if (!from) return []

    return buildBreakdownTrend({
        periods: buildPayPeriods(from, today, settings),
        today,
        history: historyPoints,
        categories,
        accounts,
    })
}
