import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { canEarnPoints, countsManualEarning, countsManualPoints } from "@/lib/ledger-point-service"

describe("ポイント還元で選べる口座・残高に足す口座（#1583・#1971）", () => {
    const zaimLinked = new Set([2, 3])

    it("種類「ポイント」の口座は、Zaimと対応付けていても選べる", () => {
        assert.equal(canEarnPoints({ kind: "POINT" }), true)
        assert.equal(canEarnPoints({ kind: "BANK" }), false)
    })

    it("Zaimと対応付けた手入力の口座は、残高に足さない", () => {
        assert.equal(countsManualPoints({ id: 1, kind: "POINT", pointSourceAccountId: null }, zaimLinked), true)
        assert.equal(countsManualPoints({ id: 2, kind: "POINT", pointSourceAccountId: null }, zaimLinked), false)
    })

    it("自動計算の口座は、Zaimと対応付けていても数える", () => {
        assert.equal(countsManualPoints({ id: 3, kind: "POINT", pointSourceAccountId: 9 }, zaimLinked), true)
    })

    it("ポイント以外の口座は数えない", () => {
        assert.equal(countsManualPoints({ id: 4, kind: "CARD", pointSourceAccountId: null }, zaimLinked), false)
    })
})

describe("Zaimとの対応を外した口座の手入力のポイント（#1977）", () => {
    // JSTでは 2026-03-10 12:00
    const unlinkedAt = new Date("2026-03-10T03:00:00Z")
    const before = new Date("2026-03-10T02:00:00Z")
    const after = new Date("2026-03-10T04:00:00Z")

    it("外したことが無ければ数える", () => {
        assert.equal(countsManualEarning({ date: "2026-03-01", createdAt: before }, null), true)
    })

    it("対応中に入れた取引は、外した当日や先の日付でも数えない", () => {
        assert.equal(countsManualEarning({ date: "2026-03-01", createdAt: before }, unlinkedAt), false)
        assert.equal(countsManualEarning({ date: "2026-03-10", createdAt: before }, unlinkedAt), false)
        assert.equal(countsManualEarning({ date: "2026-03-20", createdAt: before }, unlinkedAt), false)
    })

    it("外した後に作った取引は、支払い日が外した日以降なら数える", () => {
        assert.equal(countsManualEarning({ date: "2026-03-10", createdAt: after }, unlinkedAt), true)
        assert.equal(countsManualEarning({ date: "2026-03-09", createdAt: after }, unlinkedAt), false)
    })
})
