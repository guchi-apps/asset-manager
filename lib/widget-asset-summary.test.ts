import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { Category } from "@/types/asset"
import { buildWidgetAssetSummary, homeBreakdownItems } from "./widget-asset-summary"

const category = (over: Partial<Category>): Category =>
    ({ id: 1, name: "資産", currentValue: 0, costBasis: 0, ...over }) as Category

describe("buildWidgetAssetSummary（#1791）", () => {
    const categories = [
        category({ id: 1, name: "投資", currentValue: 800, costBasis: 700 }),
        category({ id: 2, name: "子", parentId: 1, currentValue: 999, costBasis: 999 }),
        category({ id: 3, name: "ローン", currentValue: -200, costBasis: -200, isLiability: true }),
    ]
    const accounts = [
        { name: "カード", purpose: "CREDIT_CARD", hidden: false, balance: -100, assetCategoryIds: [] },
        { name: "隠し", purpose: "SAVINGS", hidden: true, balance: 500, assetCategoryIds: [] },
    ]

    it("子カテゴリを数えず、中身の無い口座の残高を足す（ホームと同じ入力）", () => {
        assert.equal(homeBreakdownItems(categories, accounts).length, 3)
        const s = buildWidgetAssetSummary({ categories, history: [], accounts, fetchedAt: null })
        assert.equal(s.totalAssets, 800)
        assert.equal(s.totalLiabilities, 300)
        assert.equal(s.netWorth, 500)
        // 取得原価700に対し評価額800＝+100（実現損益なし）
        assert.equal(s.totalProfit, 100)
    })

    it("通算損益は実現損益を足す（売却済みぶんも通算に含める。#2024）", () => {
        const rows = [category({ id: 1, name: "投資", currentValue: 800, costBasis: 700, realizedGain: 50 })]
        const s = buildWidgetAssetSummary({ categories: rows, history: [], fetchedAt: null })
        assert.equal(s.totalProfit, 150)
    })

    it("割合は総資産を100%とし、記録が無ければ損益は0", () => {
        const s = buildWidgetAssetSummary({ categories, history: [], accounts, fetchedAt: "2026-12-06T05:20:00.000Z" })
        assert.equal(s.ratios.investment, 100)
        assert.equal(s.ratios.liability, 25)
        assert.equal(s.ratios.creditCard, 12.5)
        assert.deepEqual([s.dailyChange, s.weeklyChange, s.monthlyChange], [0, 0, 0])
        assert.equal(s.fetchedAt, "2026-12-06T05:20:00.000Z")
    })
})
