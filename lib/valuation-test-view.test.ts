import assert from "node:assert/strict"
import { test } from "node:test"

import { buildTestRows, type TestViewItem, type TestViewSourceResult } from "./valuation-test-view"

const item = (id: number, patch: Partial<TestViewItem> = {}): TestViewItem => ({
    id,
    name: `資産${id}`,
    isValuationTarget: true,
    valuationSource: "ZAIM",
    valuationAlias: "架空銀行",
    moneyForwardAlias: null,
    ...patch,
})

const ok = (patch: object = {}): TestViewSourceResult => ({
    success: true,
    freshness: { empty: false },
    entries: [],
    needsReview: [],
    shadowed: [],
    missing: [],
    ...patch,
})

test("対象の資産は全件が反映される側か反映されない側に入り、理由が付く", () => {
    const ref = (categoryId: number) => ({ categoryId, categoryName: `資産${categoryId}` })
    const zaim = ok({
        entries: [{ ...ref(1), sources: ["架空銀行"], amount: 100, lastUpdatedAt: null }],
        needsReview: [{ name: "架空証券/株", categories: [ref(3)], expectedRows: 2, foundRows: 1 }],
        shadowed: [ref(4)],
        missing: [{ ...ref(5), aliases: ["架空銀行"] }],
    })
    const rows = buildTestRows(
        [
            item(1),
            item(2, { valuationAlias: " " }),
            item(3),
            item(4),
            item(5),
            item(6),
            item(7, { valuationSource: "MONEYFORWARD", moneyForwardAlias: "架空銀行" }),
            item(8, { isValuationTarget: false }),
        ],
        { ZAIM: zaim, MONEYFORWARD: { success: false, error: "接続できません" } }
    )
    assert.deepEqual(rows.reflected.map((r) => r.id), [1])
    assert.deepEqual(rows.notReflected.map((r) => r.id), [2, 3, 4, 5, 6, 7])
    const reasons = rows.notReflected.map((r) => r.reason)
    for (const [index, pattern] of [/未設定/, /要確認/, /内訳/, /見つかりません/, /反映できません/, /取得に失敗/].entries()) {
        assert.match(reasons[index], pattern)
    }
})

test("使っていない側の名前しか無ければ未設定にする", () => {
    const rows = buildTestRows([item(1, { valuationSource: "MONEYFORWARD" })], { ZAIM: ok(), MONEYFORWARD: ok() })
    assert.match(rows.notReflected[0].reason, /未設定/)
})

test("連携トップの件数は、Zaimの名前が無い手入力の資産と読めていない取得元を数えない", () => {
    const rows = buildTestRows(
        [item(1, { valuationAlias: null }), item(2, { valuationSource: "MONEYFORWARD" }), item(3, { valuationAlias: "架空銀行" })],
        { ZAIM: ok(), MONEYFORWARD: ok() }
    )
    assert.deepEqual(rows.notReflected.filter((r) => r.actionable).map((r) => r.id), [2, 3])
    const failed = buildTestRows([item(3, { valuationAlias: "架空銀行" })], {
        ZAIM: { success: false, error: "接続できません" },
        MONEYFORWARD: ok(),
    })
    assert.equal(failed.notReflected[0].actionable, false)
})
