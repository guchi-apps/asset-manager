import assert from "node:assert/strict"
import { test } from "node:test"

import {
    EMPTY_SEARCH_FILTERS,
    buildSearchWhere,
    countConditions,
    countedSearchWhere,
    parseSearchFilters,
    searchExpenseTotal,
    searchQueryString,
} from "./ledger-search"

test("クエリと検索条件は往復する", () => {
    const filters = {
        q: "薬局 洗剤",
        from: "2026-01-01",
        to: "2026-12-05",
        min: -500,
        max: 10000,
        accountIds: [3, 5],
        unassigned: true,
        category: 12,
        kinds: ["expense" as const, "income" as const],
    }
    const params = Object.fromEntries(new URLSearchParams(searchQueryString(filters)))
    assert.deepEqual(parseSearchFilters(params), filters)
    assert.equal(countConditions(filters), 5)
})

test("不正な値は指定なしになる", () => {
    const filters = parseSearchFilters({ from: "2026-02-30", to: "x", min: "1.5", max: "abc", account: "0,a,,", category: "-1", kind: "foo" })
    assert.deepEqual(filters, EMPTY_SEARCH_FILTERS)
    assert.equal(searchQueryString(filters), "")
})

test("条件が無くても userId で絞る", () => {
    assert.deepEqual(buildSearchWhere("u1", EMPTY_SEARCH_FILTERS, []), { userId: "u1" })
})

test("大分類は中分類も含み、口座は分けた支払いも含む", () => {
    const where = buildSearchWhere("u1", { ...EMPTY_SEARCH_FILTERS, category: 1, accountIds: [7] }, [
        { id: 1, parentId: null },
        { id: 2, parentId: 1 },
        { id: 3, parentId: null },
    ])
    assert.equal(where.userId, "u1")
    assert.deepEqual(where.AND, [
        { OR: [{ fromAccountId: { in: [7] } }, { toAccountId: { in: [7] } }, { payments: { some: { accountId: { in: [7] } } } }] },
        { lines: { some: { categoryId: { in: [1, 2] } } } },
    ])
})

test("キーワードは語ごとにすべてを含むものにする", () => {
    const where = buildSearchWhere("u1", { ...EMPTY_SEARCH_FILTERS, q: "薬局　洗剤" }, [])
    assert.equal((where.AND as unknown[]).length, 2)
})

test("合計は照合待ちと集計外を数えず、検索条件を保ったまま絞る", () => {
    const where = { userId: "u1" }
    assert.deepEqual(countedSearchWhere(where, "INCOME"), {
        AND: [where, { kind: "INCOME", status: { not: "MATCH_PENDING" }, excludeFromTotals: false }],
    })
})

test("支出の合計は立て替えた分を取引の金額まで引く", () => {
    const advanced = [
        { amount: 1000, advances: [{ amount: 300 }, { amount: 200 }] },
        // 金額を超える立て替えは金額まで
        { amount: 100, advances: [{ amount: 500 }] },
        // 返金（マイナス）からは引かない
        { amount: -200, advances: [{ amount: 50 }] },
    ]
    assert.equal(searchExpenseTotal(2000, advanced), 1400)
    assert.equal(searchExpenseTotal(0, []), 0)
})
