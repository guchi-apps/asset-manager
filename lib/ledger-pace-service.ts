/**
 * 家計簿トップの支出ペース（Issue #876）のデータ。
 * ホームも使う `loadLedgerPage` には混ぜず、`/ledger` からだけ呼ぶ（過去12期間ぶんの取引を読むため）。
 */
import { estimateVariableAmount } from "@/lib/subscription-estimate"
import { loadSubscriptionPaymentSamples } from "@/lib/subscription-estimate-service"
import { prisma } from "@/lib/prisma"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { normalizePaydaySettings } from "@/lib/pay-period"
import { normalizePeriodMode, periodContaining, shiftPeriod } from "@/lib/ledger-period"
import { precedingPeriods } from "@/lib/ledger-trend"
import { AVERAGE_PERIOD_COUNT, computeSpendPace, type SpendPace } from "@/lib/ledger-pace"
import type { DatedSummaryEntry } from "@/lib/ledger-trend"
import { expandSpread, spreadAwareDateWhere } from "@/lib/ledger-spread"
import { computeUpcomingRecurring, type UpcomingSubscription } from "@/lib/ledger-upcoming-recurring"
import { getUsdJpyRate } from "@/lib/exchange-rate"
import { toDayKey } from "@/lib/subscription-billing"

export async function loadSpendPace(userId: string, offset: number): Promise<SpendPace> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { paydayDay: true, paydayHolidayRule: true, ledgerPeriodMode: true },
    })
    const mode = normalizePeriodMode(user?.ledgerPeriodMode)
    const payday = normalizePaydaySettings(user?.paydayDay, user?.paydayHolidayRule)
    const today = getCalendarDayKey(new Date())
    const safeOffset = Number.isInteger(offset) ? Math.max(-240, Math.min(240, offset)) : 0
    const currentPeriod = periodContaining(today, mode, payday)
    const period = shiftPeriod(currentPeriod, safeOffset, mode, payday)
    // 先の期間を表示するときは、今日を含む期間より前の完了した期間を平均に使う（#2119）
    const history = precedingPeriods(safeOffset > 0 ? currentPeriod : period, AVERAGE_PERIOD_COUNT + 1, mode, payday).slice(0, -1)
    const periods = [...history, period]

    const [rows, first, categories] = await Promise.all([
        prisma.ledgerEntry.findMany({
            where: { userId, kind: "EXPENSE", ...spreadAwareDateWhere(periods[0].start, period.end) },
            select: { date: true, spreadMonths: true, spreadInterval: true, amount: true, status: true, excludeFromTotals: true, special: true, advances: { select: { amount: true } }, lines: { select: { amount: true, categoryId: true } } },
        }),
        // 平均に数えるのは、最初の取引がある期間から（#2119。カテゴリ別の月平均と同じ）
        prisma.ledgerEntry.findFirst({ where: { userId }, orderBy: { date: "asc" }, select: { date: true } }),
        // 日別の棒を仕事関連で色分けする（#1258）ため、会社関係のカテゴリを読む
        prisma.ledgerCategory.findMany({ where: { userId }, select: { id: true, name: true, parentId: true, order: true, workRelated: true } }),
    ])
    const entries: DatedSummaryEntry[] = expandSpread(rows.map((e) => ({ ...e, advanceTotal: e.advances.reduce((acc, a) => acc + a.amount, 0) })), {
        start: periods[0].start,
        end: period.end,
    }).map((e) => ({
        date: e.date,
        kind: "EXPENSE" as const,
        status: e.status,
        amount: e.amount,
        excludeFromTotals: e.excludeFromTotals,
        special: e.special,
        advanceTotal: e.advanceTotal,
        toAccountId: null,
        toAccountKind: null,
        lines: e.lines,
    }))
    const pace = computeSpendPace(periods, entries, today, categories, first?.date ?? null)
    if (!pace.inProgress) return pace
    return { ...pace, upcoming: await loadUpcomingRecurring(userId, period, today) }
}

/** 定期払いの予定（#1337）。今期の取引へ紐付け済みのサブスクは支払い済みとして除く */
async function loadUpcomingRecurring(userId: string, period: { start: string; end: string; label: string }, today: string) {
    const [rows, linked, usdJpyRate] = await Promise.all([
        prisma.subscription.findMany({
            where: { userId },
            select: {
                id: true, name: true, installmentCount: true, variableAmount: true, startDate: true, endDate: true, autoRenew: true, cancelPlanned: true,
                prices: { orderBy: { effectiveFrom: "asc" }, select: { amount: true, currency: true, billingCycle: true, billingInterval: true, billingDay: true, billingMonth: true, effectiveFrom: true } },
            },
        }),
        prisma.ledgerEntry.findMany({
            where: { userId, subscriptionId: { not: null }, date: { gte: period.start, lte: period.end } },
            select: { subscriptionId: true },
        }),
        getUsdJpyRate(),
    ])
    // 金額が毎回変わる契約の予定は、支払いの平均が出せればそれを使う（Issue #1667）
    const samples = await loadSubscriptionPaymentSamples(userId, rows.filter((r) => r.variableAmount).map((r) => r.id))
    const expectedPrices = (row: (typeof rows)[number]) => {
        const prices = row.prices.map((p) => ({ ...p, effectiveFrom: toDayKey(p.effectiveFrom) }))
        if (!row.variableAmount) return prices
        return prices.map((p) => {
            const estimate = estimateVariableAmount(p.amount, p.currency, samples.get(row.id) ?? [], today)
            return { ...p, amount: estimate.amount }
        })
    }
    const subscriptions: UpcomingSubscription[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        installmentCount: row.installmentCount,
        startDate: toDayKey(row.startDate),
        endDate: row.endDate ? toDayKey(row.endDate) : null,
        autoRenew: row.autoRenew,
        cancelPlanned: row.cancelPlanned,
        prices: expectedPrices(row),
    }))
    const paidIds = new Set(linked.flatMap((e) => (e.subscriptionId != null ? [e.subscriptionId] : [])))
    return computeUpcomingRecurring(period, subscriptions, paidIds, today, usdJpyRate)
}
