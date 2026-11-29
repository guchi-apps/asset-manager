import { test } from "node:test"
import assert from "node:assert/strict"
import { buildBreakdownTrend, type TrendAccount, type TrendCategory } from "./breakdown-trend"
import type { PayPeriod } from "./pay-period"

const periods: PayPeriod[] = [
    { start: "2026-09-25", end: "2026-10-24" },
    { start: "2026-10-25", end: "2026-11-24" },
    { start: "2026-11-25", end: "2026-12-24" },
]

const categories: TrendCategory[] = [
    { id: 1, currentValue: 500, costBasis: 400, purpose: "INVESTMENT" },
    { id: 2, currentValue: 300, costBasis: 300, purpose: "EMERGENCY" },
    { id: 3, currentValue: -200, costBasis: -200, purpose: "LIABILITY" },
    { id: 4, parentId: 1, currentValue: 999, costBasis: 999, purpose: "INVESTMENT" },
]

const card: TrendAccount = {
    purpose: "CREDIT_CARD",
    balance: -50,
    hidden: false,
    assetCategoryIds: [],
    series: { start: "2026-11-20", balances: [-30, -30, -30, -30, -30, -40, -40, -40, -40, -50], openingOffset: null },
}

const history = [
    { date: "2026-10-01", category_1: 100, category_2: 300, category_3: -250 },
    { date: "2026-11-10", category_1: 200, category_2: 300, category_3: -220 },
]

const run = (accounts: TrendAccount[] = [card]) =>
    buildBreakdownTrend({ periods, today: "2026-11-29", history, categories, accounts })

test("過去の期間は期間末以前で最後の記録を使い、負債は正の値にする", () => {
    const [oct, nov] = run()
    assert.deepEqual(oct.values, { investment: 100, emergency: 300, savings: 0, living: 0, liability: 250, creditCard: 0 })
    assert.equal(oct.netWorth, 150)
    assert.equal(nov.values.investment, 200)
    // 2026-11-24 の口座の日末残高
    assert.equal(nov.values.creditCard, 30)
    assert.equal(nov.netWorth, 200 + 300 - 220 - 30)
})

test("今の期間は現在の評価額と口座残高を使う（ホームと同じ）", () => {
    const current = run()[2]
    assert.equal(current.isCurrent, true)
    assert.equal(current.label, "12月")
    assert.deepEqual(current.values, { investment: 500, emergency: 300, savings: 0, living: 0, liability: 200, creditCard: 50 })
    assert.equal(current.totalAssets, 800)
})

test("非表示の口座と、資産カテゴリを持つ口座は数えない", () => {
    const points = run([
        { ...card, hidden: true },
        { ...card, assetCategoryIds: [3] },
    ])
    assert.deepEqual(points.map((p) => p.values.creditCard), [0, 0, 0])
})
