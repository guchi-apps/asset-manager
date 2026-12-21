import type { Category, HistoryPoint } from "@/types/asset"
import { breakdownRatios, computeAssetBreakdown, type BreakdownCategory } from "@/lib/asset-breakdown"
import { unlinkedAccountBreakdownItems, type UnlinkedAccountInput } from "@/lib/account-purpose"
import { computePortfolioPerformanceFromHistory } from "@/lib/summary-from-history"

/**
 * ホームの内訳（`computeAssetBreakdown`）へ渡す項目。トップレベルの資産に、中身の資産カテゴリが無い口座
 * （カードなど。#1015）の残高を足す。ホーム画面とウィジェット用API（#1791）で同じ数になるよう、組み立てをここへ置く
 */
export function homeBreakdownItems(
    categories: readonly Category[],
    accounts: readonly UnlinkedAccountInput[] = [],
): BreakdownCategory[] {
    const topLevel = categories.filter((c) => !c.parentId)
    return [...topLevel, ...unlinkedAccountBreakdownItems(accounts)] as BreakdownCategory[]
}

/** iOSウィジェット（`ios/AssetManagerWidget`）が読む資産の要約。キー名は Swift 側 `AssetSummary` と揃える */
export interface WidgetAssetSummary {
    netWorth: number
    totalAssets: number
    /** 負債の合計。正の値 */
    totalLiabilities: number
    dailyChange: number
    weeklyChange: number
    monthlyChange: number
    /** 通算損益（評価額 − 取得原価 ＋ 実現損益）。ホームの「損益 N日前比」と同じ物差し（#2024） */
    totalProfit: number
    /** 総資産を100%とした割合（%）。負債は総資産に対する比で、足しても100にならない */
    ratios: {
        investment: number
        emergency: number
        savings: number
        living: number
        liability: number
        creditCard: number
    }
    /** 評価額を最後に取得できた時刻（ISO8601）。記録が無ければ null */
    fetchedAt: string | null
}

export function buildWidgetAssetSummary(input: {
    categories: readonly Category[]
    history: readonly HistoryPoint[]
    accounts?: readonly UnlinkedAccountInput[]
    fetchedAt: string | null
}): WidgetAssetSummary {
    const breakdown = computeAssetBreakdown(homeBreakdownItems(input.categories, input.accounts))
    const { dailyChange, weeklyChange, monthlyChange } = computePortfolioPerformanceFromHistory([...input.history])
    const ratios = breakdownRatios(breakdown)
    return {
        netWorth: Math.round(breakdown.netWorth),
        totalAssets: Math.round(breakdown.totalAssets),
        totalLiabilities: Math.round(breakdown.totalLiabilities),
        dailyChange: Math.round(dailyChange),
        weeklyChange: Math.round(weeklyChange),
        monthlyChange: Math.round(monthlyChange),
        totalProfit: Math.round(breakdown.totalProfit + breakdown.totalRealizedGain),
        ratios: {
            investment: ratios.investment,
            emergency: ratios.emergency,
            savings: ratios.savings,
            living: ratios.living,
            liability: ratios.liability,
            creditCard: ratios.creditCard,
        },
        fetchedAt: input.fetchedAt,
    }
}
