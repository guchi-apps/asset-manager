import assert from "node:assert/strict"
import { test } from "node:test"

import { buildCategoryTrend, findUnusualCategories, heatLevel, selectTrendRow, type CategoryTrendRow, type TrendSeriesPoint } from "./ledger-category-trend"

const total = (id: number | null, name: string, amount: number, order: number, children: { id: number | null; name: string; amount: number }[] = []) => ({
    id,
    name,
    amount,
    order,
    children: children.map((c, i) => ({ ...c, order: i })),
})

const series: TrendSeriesPoint[] = [
    { label: "9月", expenseByCategory: [total(1, "食費", 100, 0, [{ id: 11, name: "食料品", amount: 70 }, { id: 12, name: "外食", amount: 30 }])], incomeByCategory: [] },
    { label: "10月", expenseByCategory: [total(2, "日用品", 40, 1), total(1, "食費", 50, 0, [{ id: 11, name: "食料品", amount: 50 }])], incomeByCategory: [] },
]

test("大分類を並び順で、期間ごとの金額と平均を返す", () => {
    const rows = buildCategoryTrend(series, "expense")
    assert.deepEqual(rows.map((r) => r.name), ["食費", "日用品"])
    assert.deepEqual(rows[0].values, [100, 50])
    assert.equal(rows[0].average, 75)
    assert.deepEqual(rows[1].values, [0, 40])
    assert.equal(rows[1].average, 20)
})

test("中分類は出てこない月を0にする", () => {
    const [food] = buildCategoryTrend(series, "expense")
    assert.deepEqual(food.children.map((c) => [c.name, c.values]), [["食料品", [70, 50]], ["外食", [30, 0]]])
})

test("収入は空なら行なし", () => {
    assert.deepEqual(buildCategoryTrend(series, "income"), [])
})

test("途中の期間を平均から外す（#1757）", () => {
    const [food] = buildCategoryTrend(series, "expense", { partialLast: true })
    assert.equal(food.average, 100)
    assert.deepEqual(food.values, [100, 50])
})

test("ヒートマップの段階はそのカテゴリの平均と比べる", () => {
    assert.equal(heatLevel(0, 100), 0)
    assert.equal(heatLevel(50, 100), 1)
    assert.equal(heatLevel(80, 100), 2)
    assert.equal(heatLevel(100, 100), 3)
    assert.equal(heatLevel(140, 100), 4)
    assert.equal(heatLevel(200, 100), 5)
    assert.equal(heatLevel(10, 0), 5)
})

const row = (key: string, values: number[]): CategoryTrendRow => ({ key, name: key, values, average: 0, children: [] })

test("締まった最新の期間を、それより前の平均と比べる。途中の期間は比べない", () => {
    const rows = [
        row("food", [40000, 40000, 40000, 52000, 1000]),
        row("daily", [30000, 30000, 30000, 30000, 0]),
        row("travel", [20000, 20000, 20000, 4000, 0]),
        row("small", [1000, 1000, 1000, 5000, 0]),
    ]
    const result = findUnusualCategories(rows, { partialLast: true })
    assert.equal(result.index, 3)
    assert.deepEqual(result.ups.map((c) => [c.key, c.latest, c.usual]), [["food", 52000, 40000]])
    assert.equal(result.ups[0].rate, 0.3)
    // 少額（いつもが3,000円未満）は比べない。変化の小さいものも出さない
    assert.deepEqual(result.downs.map((c) => c.key), ["travel"])
})

test("途中の期間が無ければ最後の期間を比べる。比べる前の期間が無ければ何も出さない", () => {
    assert.equal(findUnusualCategories([row("a", [10000, 20000])]).ups[0]?.key, "a")
    assert.deepEqual(findUnusualCategories([row("a", [10000, 20000])], { partialLast: true }), { index: 0, ups: [], downs: [] })
})

test("見直しから選んだカテゴリが行に無くても、別のカテゴリに置き換えない（#2032）", () => {
    const rows: CategoryTrendRow[] = [{ key: "1", name: "食費", values: [100, 200], average: 150, children: [] }]
    const picked = { key: "2", name: "医療" }
    assert.deepEqual(selectTrendRow(rows, "2", picked, 2), { key: "2", name: "医療", values: [0, 0], average: 0, children: [], outOfRange: true })
    assert.equal(selectTrendRow(rows, "1", picked, 2), rows[0])
    // 見直しから選んだものでなければ先頭の行
    assert.equal(selectTrendRow(rows, "3", picked, 2), rows[0])
    // 推移を読み込む前は何も出さない
    assert.equal(selectTrendRow([], "2", picked, 0), null)
})
