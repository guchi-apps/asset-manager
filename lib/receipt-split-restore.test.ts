import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { buildSplitMark, buildSplitRestore, isUntouchedSplit, pickRestoreRecord, planSplitRestore, remapSplitRestoreAccount } from "@/lib/receipt-split-restore"

const before = { amount: 2000, status: "CONFIRMED", fromAccountId: 1, counterparty: null, editedFields: [] as string[] }
const payments = [
    { accountId: 1, amount: 2000 },
    { accountId: 2, amount: 360 },
]
const after = { amount: 2360, status: "CONFIRMED", fromAccountId: 1, counterparty: null, payments }
const current = { ...after, kind: "EXPENSE" }

describe("planSplitRestore", () => {
    it("分けた直後のままなら、分ける前の内容に戻す", () => {
        assert.deepEqual(planSplitRestore(buildSplitRestore(before, after), current, 2000), {
            amount: 2000,
            status: "CONFIRMED",
            fromAccountId: 1,
            counterparty: null,
            revertedFields: ["amount", "accounts"],
        })
    })

    it("支払いの並びが違うだけなら戻す", () => {
        assert.ok(planSplitRestore(buildSplitRestore(before, after), { ...current, payments: [...payments].reverse() }, 2000))
    })

    it("記録の無い取引（紐付けの前から分けてある）は戻さない", () => {
        assert.equal(planSplitRestore(null, current, 2000), null)
        assert.equal(planSplitRestore({ before: {} }, current, 2000), null)
    })

    it("分けたあとに金額・口座・状態・支払いが変わっていたら戻さない", () => {
        const restore = buildSplitRestore(before, after)
        for (const changed of [
            { amount: 2400 },
            { fromAccountId: 2 },
            { status: "PENDING_STATEMENT" },
            { counterparty: "友人" },
            { payments: [{ accountId: 1, amount: 1900 }, { accountId: 2, amount: 460 }] },
            { payments: [] },
            { kind: "TRANSFER" },
        ]) {
            assert.equal(planSplitRestore(restore, { ...current, ...changed }, 2000), null, JSON.stringify(changed))
        }
    })

    it("分ける前に金額を手直ししていたら、取り込み元ではなく手直しした金額に戻し、手直しの印を残す", () => {
        const restore = buildSplitRestore({ ...before, amount: 2100, editedFields: ["amount"] }, after)
        const plan = planSplitRestore(restore, current, 2000)
        assert.equal(plan?.amount, 2100)
        assert.deepEqual(plan?.revertedFields, ["accounts"])
    })

    it("手直ししていない金額は、紐付けのあとに変わった取り込み元の値に合わせる", () => {
        assert.equal(planSplitRestore(buildSplitRestore(before, after), current, 2050)?.amount, 2050)
    })
})

describe("isUntouchedSplit", () => {
    const mark = buildSplitMark(after)

    it("登録で分けた直後のままなら true。印は戻し先が無いので何も戻さない", () => {
        assert.equal(isUntouchedSplit(mark, current), true)
        assert.equal(planSplitRestore(mark, current, 2000), null)
    })

    it("手で分けた取引（印が無い）と、分けたあとに直した取引は false", () => {
        assert.equal(isUntouchedSplit(null, current), false)
        assert.equal(isUntouchedSplit(mark, { ...current, payments: [{ accountId: 1, amount: 1900 }, { accountId: 2, amount: 460 }] }), false)
    })
})

describe("remapSplitRestoreAccount", () => {
    it("分ける前と分けた直後の口座を結合先へ付け替える", () => {
        const restore = buildSplitRestore({ ...before, fromAccountId: 3 }, after)
        assert.deepEqual(remapSplitRestoreAccount(restore, 3, 9), buildSplitRestore({ ...before, fromAccountId: 9 }, after))
        assert.deepEqual(
            remapSplitRestoreAccount(restore, 2, 9),
            buildSplitRestore({ ...before, fromAccountId: 3 }, { ...after, payments: [{ accountId: 1, amount: 2000 }, { accountId: 9, amount: 360 }] })
        )
    })

    it("支払いが結合先と同じ口座になったら合算し、1行なら分けるのをやめる（取引の付け替えと同じ）", () => {
        const next = remapSplitRestoreAccount(buildSplitRestore(before, after), 2, 1)
        assert.deepEqual(next, buildSplitRestore(before, { ...after, fromAccountId: 1, payments: [] }))
        // 付け替えたあとの取引（支払いは1口座・出金元だけ）とは一致し、外せば戻る
        assert.ok(planSplitRestore(next, { ...after, payments: [], kind: "EXPENSE" }, 2000))
    })

    it("印（分けた直後だけ）も付け替える。結合元に触れなければ null", () => {
        assert.deepEqual(remapSplitRestoreAccount(buildSplitMark(after), 2, 9), buildSplitMark({ ...after, payments: [{ accountId: 1, amount: 2000 }, { accountId: 9, amount: 360 }] }))
        assert.equal(remapSplitRestoreAccount(buildSplitRestore(before, after), 5, 9), null)
        assert.equal(remapSplitRestoreAccount({ foo: 1 }, 2, 9), null)
    })
})

describe("pickRestoreRecord", () => {
    it("金額が取引の金額に最も近い記録、同じなら古い記録を選ぶ", () => {
        const records = [
            { id: 7, amount: 360 },
            { id: 4, amount: 2360 },
        ]
        assert.equal(pickRestoreRecord(records, 2360)?.id, 4)
        assert.equal(pickRestoreRecord([{ id: 8, amount: 100 }, { id: 5, amount: 100 }], 100)?.id, 5)
        assert.equal(pickRestoreRecord([], 100), null)
    })
})
