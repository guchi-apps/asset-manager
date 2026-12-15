import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { planSubscriptionSplit, splitBlockReason, validateSplitParts, type SplitBlockFacts } from "@/lib/ledger-subscription-split"

const clean: SplitBlockFacts = { payments: 0, advances: 0, receipts: 0, pointEarnings: 0, refunds: 0, spreadMonths: null, hasReceiptSplitRestore: false, subscriptionId: null }

describe("validateSplitParts", () => {
    it("合計が明細の金額以下の2件以上は通す", () => {
        assert.equal(validateSplitParts(3360, [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 360 }]), null)
        assert.equal(validateSplitParts(3360, [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 100 }]), null)
    })
    it("1件・重複・0円・小数・超過は弾く", () => {
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: 3360 }]), null)
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: 1 }, { subscriptionId: 1, amount: 2 }]), null)
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: 0 }, { subscriptionId: 2, amount: 2 }]), null)
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: 1.5 }, { subscriptionId: 2, amount: 2 }]), null)
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 361 }]), null)
        assert.notEqual(validateSplitParts(3360, [{ subscriptionId: 1, amount: NaN }, { subscriptionId: 2, amount: 2 }]), null)
    })
})

describe("splitBlockReason", () => {
    it("付随データが無ければ分けられる", () => assert.equal(splitBlockReason(clean), null))
    it("付随データがあれば理由を返す", () => {
        for (const patch of [{ payments: 1 }, { advances: 1 }, { receipts: 1 }, { hasReceiptSplitRestore: true }, { spreadMonths: 3 }, { pointEarnings: 1 }, { refunds: 1 }, { subscriptionId: 5 }]) {
            assert.notEqual(splitBlockReason({ ...clean, ...patch }), null, JSON.stringify(patch))
        }
    })
})

describe("planSubscriptionSplit", () => {
    const two = [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 360 }]
    it("合計が一致すれば元の明細が最後の1件を引き受ける", () => {
        const plan = planSubscriptionSplit(3360, [{ id: 10, amount: 3360 }], two)
        assert.deepEqual(plan.created, [{ subscriptionId: 1, amount: 3000 }])
        assert.deepEqual(plan.original, { amount: 360, subscriptionId: 2 })
        assert.deepEqual(plan.lines, { removeLineIds: [], updates: [{ id: 10, amount: 360 }], gapLine: null })
    })
    it("足りなければ残りが元の明細に残り、定期払いは付かない", () => {
        const plan = planSubscriptionSplit(3360, [{ id: 10, amount: 3360 }], [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 300 }])
        assert.equal(plan.created.length, 2)
        assert.deepEqual(plan.original, { amount: 60, subscriptionId: null })
        assert.deepEqual(plan.lines.updates, [{ id: 10, amount: 60 }])
    })
    it("同じ金額の品目は外し、残りの合計が合わなければ差額の行を足す", () => {
        const plan = planSubscriptionSplit(3360, [{ id: 1, amount: 3000 }, { id: 2, amount: 200 }, { id: 3, amount: 100 }], two)
        assert.deepEqual(plan.lines.removeLineIds, [1])
        assert.equal(plan.lines.gapLine, 360 - (200 + 100))
    })
    it("品目がすべて切り出した行なら、1行を残して書き換える", () => {
        const plan = planSubscriptionSplit(3360, [{ id: 1, amount: 3000 }, { id: 2, amount: 360 }], [{ subscriptionId: 1, amount: 3000 }, { subscriptionId: 2, amount: 300 }])
        assert.equal(plan.lines.removeLineIds.length, 1)
        assert.equal(plan.lines.updates.length, 1)
        assert.equal(plan.lines.updates[0].amount, 60)
    })
})
