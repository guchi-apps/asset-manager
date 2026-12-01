import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    isSkippedItemOutdated,
    resolveSkippedItemAction,
    resolveTargetValue,
    shouldRecordSaleFirst,
} from "./data-fetch-resolve"

const base = { outcome: "SKIPPED", reason: "largeDiff", amount: 0, categoryId: 1, resolvedAt: null }

describe("resolveSkippedItemAction", () => {
    it("直近から大きく乖離した項目は、取得した値で記録できる（金額0も含む）", () => {
        assert.equal(resolveSkippedItemAction(base), "acceptValue")
    })

    it("Zaimに見当たらない項目は、0円で記録して外せる", () => {
        assert.equal(resolveSkippedItemAction({ ...base, reason: "sourceMissing", amount: null }), "zeroAndDetach")
    })

    it("対応付けの確認が必要・既存優先・鮮度の見送りには操作を出さない", () => {
        for (const reason of ["needsReview", "existing", "staleSource", "writeFailed"]) {
            assert.equal(resolveSkippedItemAction({ ...base, reason }), null)
        }
    })

    it("片付け済み・カテゴリの無い古い記録・見送り以外には操作を出さない", () => {
        assert.equal(resolveSkippedItemAction({ ...base, resolvedAt: "2026-12-01T00:00:00Z" }), null)
        assert.equal(resolveSkippedItemAction({ ...base, categoryId: null }), null)
        assert.equal(resolveSkippedItemAction({ ...base, outcome: "REFLECTED" }), null)
        assert.equal(resolveSkippedItemAction({ ...base, amount: null }), null)
    })
})

describe("resolveTargetValue", () => {
    it("記録するのは取得した値、外すときは0", () => {
        assert.equal(resolveTargetValue("acceptValue", 1234), 1234)
        assert.equal(resolveTargetValue("zeroAndDetach", null), 0)
    })
})

describe("isSkippedItemOutdated", () => {
    it("記録日時点の値が明細のままなら古くない", () => {
        assert.equal(
            isSkippedItemOutdated({ recordDay: "2026-11-30", previousValue: 216, latest: { dayKey: "2026-11-29", value: 216 } }),
            false
        )
    })

    it("記録日より後の記録があれば古い", () => {
        assert.equal(
            isSkippedItemOutdated({ recordDay: "2026-11-30", previousValue: 216, latest: { dayKey: "2026-12-01", value: 216 } }),
            true
        )
    })

    it("記録日時点の値が明細から変わっていれば古い（手で直した後）", () => {
        assert.equal(
            isSkippedItemOutdated({ recordDay: "2026-11-30", previousValue: 216, latest: { dayKey: "2026-11-30", value: 0 } }),
            true
        )
    })

    it("記録が無いまま、明細を作ったときも無かったなら古くない", () => {
        assert.equal(isSkippedItemOutdated({ recordDay: "2026-11-30", previousValue: null, latest: null }), false)
        assert.equal(isSkippedItemOutdated({ recordDay: "2026-11-30", previousValue: 5, latest: null }), true)
    })
})

describe("shouldRecordSaleFirst", () => {
    it("下がる値を入れるとき、取得原価が残っていれば先に売却の記録を案内する", () => {
        assert.equal(shouldRecordSaleFirst({ target: 0, previousValue: 216, costBasis: 50000, isCash: false }), true)
    })

    it("取得原価が無い・現金・値が上がるときは案内しない", () => {
        assert.equal(shouldRecordSaleFirst({ target: 0, previousValue: 216, costBasis: 0, isCash: false }), false)
        assert.equal(shouldRecordSaleFirst({ target: 0, previousValue: 216, costBasis: 50000, isCash: true }), false)
        assert.equal(shouldRecordSaleFirst({ target: 500, previousValue: 216, costBasis: 50000, isCash: false }), false)
    })
})
