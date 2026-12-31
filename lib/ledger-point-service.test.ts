import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { canEarnPoints, countedManualPoints, countsManualPoints, earnedPoints, isFeedSynced, isRemovedPointEarning, removedPointBaseAdjustments } from "@/lib/ledger-point-service"

describe("Zaimとの対応を外した後に、取引の種類を変える・取引を消す（#1977）", () => {
    const account = { id: 1, kind: "POINT", pointSourceAccountId: null, openingDate: "2026-03-01", pointZaimUnlinkedAt: new Date("2026-03-10T03:00:00Z") }
    const row = (date: string) => ({ accountId: 1, zaimCountedPoints: 10, entry: { date, status: "CONFIRMED" } })

    it("支出以外へ変えた取引は基準値を差し引き、支出へ戻すと元に戻る", () => {
        const counted = (kind: string) => countedManualPoints({ points: earnedPoints(kind, 10), zaimCountedPoints: 10 }, account.pointZaimUnlinkedAt)
        assert.equal(counted("INCOME"), -10)
        assert.equal(counted("TRANSFER"), -10)
        assert.equal(counted("EXPENSE"), 0)
    })

    it("取引を消すと、基準値を差し引く残高調整を残す", () => {
        const [adjustment, ...rest] = removedPointBaseAdjustments("u", [row("2026-03-01")], [account], new Set())
        assert.equal(rest.length, 0)
        assert.equal(adjustment.amount, 10)
        assert.equal(adjustment.fromAccountId, 1)
        assert.equal(adjustment.date, "2026-03-01")
    })

    it("初期残高の基準日より前の明細は調整しない", () => {
        assert.deepEqual(removedPointBaseAdjustments("u", [row("2026-02-28")], [account], new Set()), [])
    })

    it("Zaimと対応付けている口座・外したことのない口座は調整しない", () => {
        assert.deepEqual(removedPointBaseAdjustments("u", [row("2026-03-05")], [account], new Set([1])), [])
        assert.deepEqual(removedPointBaseAdjustments("u", [row("2026-03-05")], [{ ...account, pointZaimUnlinkedAt: null }], new Set()), [])
    })
})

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

describe("明細の同期で残高が動く口座か（#2195）", () => {
    const today = "2026-12-31"
    const zaim = { id: 1, importProvider: null, importSwitchDate: null }
    const mf = { id: 1, importProvider: "mf", importSwitchDate: "2026-12-01" }

    it("明細を取らない口座は、対応が残っていても動かない", () => {
        assert.equal(isFeedSynced({ ...zaim, importProvider: "none" }, new Set(["zaim", "mf"]), today), false)
    })

    it("Zaimの口座は、Zaimの対応があるときだけ動く", () => {
        assert.equal(isFeedSynced(zaim, new Set(["zaim"]), today), true)
        assert.equal(isFeedSynced(zaim, new Set(["mf"]), today), false)
        assert.equal(isFeedSynced(zaim, new Set(), today), false)
    })

    it("MEへ切り替えた口座は、MEの対応で動く。切り替え日より前はZaimとして見る", () => {
        assert.equal(isFeedSynced(mf, new Set(["mf"]), today), true)
        assert.equal(isFeedSynced(mf, new Set(["zaim"]), today), true)
        assert.equal(isFeedSynced({ ...mf, importSwitchDate: "2027-01-10" }, new Set(["mf"]), today), false)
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
