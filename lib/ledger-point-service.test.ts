import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { canEarnPoints, countedManualPoints, countsManualPoints, isRemovedPointEarning } from "@/lib/ledger-point-service"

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

    it("外したことが無ければ数える", () => {
        assert.equal(countedManualPoints({ points: 10, zaimCountedPoints: 0 }, null), 10)
    })

    it("対応中に入れたポイントは数えない", () => {
        assert.equal(countedManualPoints({ points: 10, zaimCountedPoints: 10 }, unlinkedAt), 0)
    })

    it("外した後に入れたポイントは、支払い日によらず数える", () => {
        assert.equal(countedManualPoints({ points: 10, zaimCountedPoints: 0 }, unlinkedAt), 10)
    })

    it("外した後に直した・消したポイントは、差分を数える", () => {
        assert.equal(countedManualPoints({ points: 15, zaimCountedPoints: 10 }, unlinkedAt), 5)
        assert.equal(countedManualPoints({ points: 8, zaimCountedPoints: 10 }, unlinkedAt), -2)
        assert.equal(countedManualPoints({ points: 0, zaimCountedPoints: 10 }, unlinkedAt), -10)
    })

    it("消した行は、基準値のある手入力の口座の 0pt だけ", () => {
        const manual = { pointSourceAccountId: null }
        assert.equal(isRemovedPointEarning({ points: 0, zaimCountedPoints: 10 }, manual), true)
        assert.equal(isRemovedPointEarning({ points: 0, zaimCountedPoints: 0 }, manual), false)
        assert.equal(isRemovedPointEarning({ points: 0, zaimCountedPoints: 10 }, { pointSourceAccountId: 9 }), false)
    })
})
