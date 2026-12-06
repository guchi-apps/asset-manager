import assert from "node:assert/strict"
import { test } from "node:test"

import { summarizeCategoryDetail, type DetailEntry } from "@/lib/ledger-category-detail-service"
import { summarizeLedger, type SummaryCategory } from "@/lib/ledger-summary"

const categories: SummaryCategory[] = [
    { id: 1, name: "食費", parentId: null, order: 0 },
    { id: 11, name: "食料品", parentId: 1, order: 0 },
    { id: 12, name: "外食", parentId: 1, order: 1 },
    { id: 2, name: "日用品", parentId: null, order: 1 },
    { id: 3, name: "給与", parentId: null, order: 2 },
]

let nextId = 1
const entry = (date: string, place: string | null, lines: [number, number | null, string?][], extra: Partial<DetailEntry> = {}): DetailEntry => {
    const amount = lines.reduce((sum, [a]) => sum + a, 0)
    return {
        id: nextId++,
        date,
        kind: "EXPENSE",
        status: "CONFIRMED",
        amount,
        excludeFromTotals: false,
        toAccountId: null,
        place,
        lines: lines.map(([a, categoryId, name]) => ({ amount: a, categoryId, name: name ?? "" })),
        ...extra,
    }
}

const entries: DetailEntry[] = [
    entry("2026-10-03", "ライフ", [[3000, 11, "野菜"], [500, 2, "洗剤"]]),
    entry("2026-10-10", "ライフ", [[2000, 11]]),
    entry("2026-11-02", "大戸屋", [[1200, 12, "定食"]]),
    // 立て替え（半分を立て替え）。自分の分だけ数える
    { ...entry("2026-11-05", "焼肉", [[8000, 12]]), advanceTotal: 4000 },
    // 集計外・照合待ち・振替は数えない
    entry("2026-11-06", "ライフ", [[9999, 11]], { excludeFromTotals: true }),
    entry("2026-11-07", "ライフ", [[7777, 11]], { status: "MATCH_PENDING" }),
    entry("2026-11-08", "ライフ", [[5555, 11]], { kind: "TRANSFER" }),
    // 支払い先の無い取引
    entry("2026-11-09", "  ", [[300, 1]]),
    // 範囲外
    entry("2026-08-31", "ライフ", [[1111, 11]]),
    // 予定（今日より後）
    entry("2026-11-29", "ライフ", [[900, 11]]),
    // 収入
    entry("2026-11-25", "会社", [[300000, 3]], { kind: "INCOME" }),
    // 品目の無い支出は未分類
    { ...entry("2026-11-10", "コンビニ", []), amount: 640 },
]
const range = { start: "2026-09-01", end: "2026-11-30" }

test("支払い先は推移と同じ規則で数え、合計がカテゴリ別の集計と一致する", () => {
    const detail = summarizeCategoryDetail(entries, categories, "1", "expense", range, "2026-11-20")
    const inRange = entries.filter((e) => e.date >= range.start && e.date <= range.end).map((e) => ({ ...e, toAccountKind: null }))
    const food = summarizeLedger(inRange, categories).expenseByCategory.find((t) => t.id === 1)
    assert.equal(detail.total, food?.amount)
    assert.equal(detail.total, 3000 + 2000 + 1200 + 4000 + 300 + 900)
    assert.deepEqual(
        detail.payees.map((p) => [p.place, p.amount, p.count]),
        [
            ["ライフ", 5900, 3],
            ["焼肉", 4000, 1],
            ["大戸屋", 1200, 1],
            [null, 300, 1],
        ]
    )
})

test("最近の取引は新しい順で、今日より後は出さない", () => {
    const detail = summarizeCategoryDetail(entries, categories, "1", "expense", range, "2026-11-20")
    assert.deepEqual(
        detail.recent.map((r) => [r.date, r.place, r.name, r.amount]),
        [
            ["2026-11-09", null, "", 300],
            ["2026-11-05", "焼肉", "", 4000],
            ["2026-11-02", "大戸屋", "定食", 1200],
            ["2026-10-10", "ライフ", "", 2000],
            ["2026-10-03", "ライフ", "野菜", 3000],
        ]
    )
})

test("未分類・収入も大分類のキーで引ける", () => {
    assert.equal(summarizeCategoryDetail(entries, categories, "none", "expense", range).total, 640)
    const income = summarizeCategoryDetail(entries, categories, "3", "income", range)
    assert.deepEqual(income.payees, [{ place: "会社", amount: 300000, count: 1 }])
    assert.equal(summarizeCategoryDetail(entries, categories, "3", "expense", range).total, 0)
})
