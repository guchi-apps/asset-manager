/**
 * ホームの資産の内訳（6区分）を、給料日区切りの期間ごとに並べる（Issue #1708）。
 *
 * - 期間末の値を採る。今の期間はホームと同じ計算（最新の評価額と現在の口座残高）にして、画面の数字を一致させる。
 * - 過去の期間は、資産カテゴリは期間末以前で最後の履歴点（`computeHistoryPoints`）、中身の資産カテゴリが無い口座は
 *   家計簿の日末残高。記録が始まる前は0。
 * - 用途と紐付けは履歴を持たないので、過去も現在の区分で数える。
 */
import { computeAssetBreakdown, type AssetBreakdown, type BreakdownCategory, type BreakdownKey } from "@/lib/asset-breakdown"
import { unlinkedAccountBreakdownItems, type UnlinkedAccountInput } from "@/lib/account-purpose"
import { balanceOnDay, type BalanceSeries } from "@/lib/ledger-balance"
import type { PayPeriod } from "@/lib/pay-period"

export interface TrendCategory extends BreakdownCategory {
    id: number
}

export interface TrendAccount extends UnlinkedAccountInput {
    series: BalanceSeries
}

export interface TrendHistoryPoint {
    date: string
    [key: string]: string | number | null
}

export interface BreakdownTrendPoint {
    /** 期間の開始日・終了日（YYYY-MM-DD） */
    start: string
    end: string
    /** 終了日の月（家計簿の「◯月分」と同じ呼び方） */
    label: string
    year: number
    isCurrent: boolean
    /** 負債・クレジットカードは返すべき額（正の値） */
    values: Record<BreakdownKey, number>
    totalAssets: number
    netWorth: number
}

function toValues(b: AssetBreakdown): Record<BreakdownKey, number> {
    return {
        investment: b.investment,
        emergency: b.emergency,
        savings: b.savings,
        living: b.living,
        liability: b.debt,
        creditCard: b.creditCard,
    }
}

export function buildBreakdownTrend({
    periods,
    today,
    history,
    categories,
    accounts,
}: {
    /** 古い順 */
    periods: PayPeriod[]
    today: string
    /** 日付昇順の履歴点（全カテゴリ） */
    history: TrendHistoryPoint[]
    categories: TrendCategory[]
    accounts: TrendAccount[]
}): BreakdownTrendPoint[] {
    const topLevel = categories.filter((c) => c.parentId == null)
    let cursor = 0
    let point: TrendHistoryPoint | null = null

    return periods.map((period) => {
        const isCurrent = period.start <= today && today <= period.end
        while (cursor < history.length && history[cursor].date.slice(0, 10) <= period.end) {
            point = history[cursor++]
        }
        const categoryItems: BreakdownCategory[] = isCurrent
            ? topLevel
            : topLevel.map((c) => {
                  const value = Number(point?.[`category_${c.id}`] ?? 0)
                  return { ...c, currentValue: value, costBasis: value }
              })
        const accountItems = unlinkedAccountBreakdownItems(
            isCurrent ? accounts : accounts.map((a) => ({ ...a, balance: balanceOnDay(a.series, period.end) ?? 0 })),
        )
        const breakdown = computeAssetBreakdown([...categoryItems, ...accountItems])
        return {
            start: period.start,
            end: period.end,
            label: `${Number(period.end.slice(5, 7))}月`,
            year: Number(period.end.slice(0, 4)),
            isCurrent,
            values: toValues(breakdown),
            totalAssets: breakdown.totalAssets,
            netWorth: breakdown.netWorth,
        }
    })
}
