import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { canEarnPoints, countsManualPoints } from "@/lib/ledger-point-service"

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
