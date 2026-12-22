import { describe, test } from "node:test"
import assert from "node:assert/strict"

import { defaultHouseholdProfile } from "./household-stats"
import type { CategoryTotal } from "./ledger-summary"
import { buildSpendingReview, resolveStatGroup, reviewStatus, type ReviewCategory, type ReviewPeriod } from "./spending-review"

const categories: ReviewCategory[] = [
    { id: 1, name: "食費", parentId: null, statGroup: null },
    { id: 2, name: "外食", parentId: 1, statGroup: null },
    { id: 3, name: "住まい・通信", parentId: null, statGroup: null },
    { id: 4, name: "住居費", parentId: 3, statGroup: null },
    { id: 5, name: "通信費", parentId: 3, statGroup: null },
    { id: 6, name: "推し活", parentId: null, statGroup: "hobby" },
    { id: 7, name: "保険・税金", parentId: null, statGroup: null },
    { id: 8, name: "衣類・美容", parentId: null, statGroup: null },
    { id: 9, name: "散髪・美容", parentId: 8, statGroup: null },
]
const byId = new Map(categories.map((c) => [c.id, c]))

function top(id: number, children: [number | null, number][]): CategoryTotal {
    return {
        id,
        name: byId.get(id)!.name,
        amount: children.reduce((a, [, v]) => a + v, 0),
        order: id,
        children: children.map(([childId, amount]) => ({ id: childId, name: "", amount, order: 0 })),
    }
}

const period = (expense: CategoryTotal[], special: CategoryTotal[] = []): ReviewPeriod => ({
    expenseByCategory: expense,
    expenseSpecialByCategory: special,
})

describe("resolveStatGroup", () => {
    test("中分類は名前から決め、当たらなければ大分類を引き継ぐ", () => {
        assert.equal(resolveStatGroup(byId, 4), "housing")
        assert.equal(resolveStatGroup(byId, 5), "communication")
        assert.equal(resolveStatGroup(byId, 9), "misc")
        assert.equal(resolveStatGroup(byId, 2), "food")
    })

    test("指定した費目は名前より優先し、中分類の指定が大分類の指定より優先する", () => {
        assert.equal(resolveStatGroup(byId, 6), "hobby")
        const map = new Map<number, ReviewCategory>([
            [1, { id: 1, name: "食費", parentId: null, statGroup: "social" }],
            [2, { id: 2, name: "外食", parentId: 1, statGroup: null }],
            [3, { id: 3, name: "社食", parentId: 1, statGroup: "none" }],
        ])
        assert.equal(resolveStatGroup(map, 2), "social")
        assert.equal(resolveStatGroup(map, 3), null)
    })

    test("税金・保険と未分類は比べない", () => {
        assert.equal(resolveStatGroup(byId, 7), null)
        assert.equal(resolveStatGroup(byId, null), null)
    })
})

describe("buildSpendingReview", () => {
    test("支出の記録がある期間だけを分母にする", () => {
        const review = buildSpendingReview(
            [period([]), period([]), period([top(1, [[null, 30000], [2, 20000]])]), period([top(1, [[null, 50000]])])],
            categories,
            "single_35_59"
        )
        assert.equal(review.months, 2)
        const food = review.rows.find((r) => r.group === "food")!
        assert.equal(food.amount, 50000)
        assert.equal(food.eatingOut?.amount, 10000)
    })

    test("特別な支出を引き、住まいは合計と候補に入れず、比べない支出は別に数える", () => {
        const review = buildSpendingReview(
            [
                period(
                    [top(3, [[4, 80000], [5, 15000]]), top(6, [[null, 100000]]), top(7, [[null, 20000]])],
                    [top(6, [[null, 60000]])]
                ),
            ],
            categories,
            "single_35_59"
        )
        assert.equal(review.housing.amount, 80000)
        assert.equal(review.rows.find((r) => r.group === "hobby")!.amount, 40000)
        assert.equal(review.total, 55000)
        assert.equal(review.unmatched, 20000)
        assert.deepEqual(review.candidates.map((r) => r.group), ["hobby", "communication"])
        assert.equal(review.candidates[1].largest?.topKey, "3")
    })

    test("記録が無ければ0か月", () => {
        assert.equal(buildSpendingReview([period([])], categories, "multi").months, 0)
    })
})

describe("判定と初期の区分", () => {
    test("差が3,000円以上かつ2割以上で多め・少なめ", () => {
        assert.equal(reviewStatus(12000, 10000), "normal")
        assert.equal(reviewStatus(13000, 10000), "high")
        assert.equal(reviewStatus(7000, 10000), "low")
        assert.equal(reviewStatus(104000, 100000), "normal")
    })

    test("生まれ年から単身の年齢区分を決める", () => {
        assert.equal(defaultHouseholdProfile(null, 2026), "single_all")
        assert.equal(defaultHouseholdProfile(1996, 2026), "single_u34")
        assert.equal(defaultHouseholdProfile(1980, 2026), "single_35_59")
        assert.equal(defaultHouseholdProfile(1960, 2026), "single_60")
    })
})
