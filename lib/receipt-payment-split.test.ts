import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildReceiptSplit, planSplitAttach, resolveReceiptSplit, splitTargetKind, type ResolvedReceiptSplit, type SplitTargetEntry } from "@/lib/receipt-payment-split"

const CARD = 1
const CASH = 2
const POINT = 3
const hasFeed = (id: number) => id === CARD

const account = (accountId: number | null, amount: number | null) => ({ point: false, accountId, amount })
const point = (amount: number | null) => ({ point: true, accountId: null, amount })

const resolve = (payments: { accountId: number; amount: number }[], later: boolean, paid: number): ResolvedReceiptSplit => {
    const result = resolveReceiptSplit({ payments, later }, paid, hasFeed)
    assert.ok(result.ok)
    return result.value
}

const entry = (over: Partial<SplitTargetEntry>): SplitTargetEntry => ({
    amount: 1000,
    status: "CONFIRMED",
    fromAccountId: CARD,
    fromHasStatementFeed: true,
    payments: [],
    ...over,
})

describe("buildReceiptSplit", () => {
    it("1行目が残りを持ち、ポイントは支払額から引く", () => {
        const draft = buildReceiptSplit(CARD, [point(100), account(CASH, 200)], 1000)
        assert.equal(draft.error, null)
        assert.equal(draft.paid, 900)
        assert.equal(draft.primaryAmount, 700)
        assert.deepEqual(draft.split, { payments: [{ accountId: CARD, amount: 700 }, { accountId: CASH, amount: 200 }], later: false })
    })

    it("1行目が「あとで決める」なら、決めた分だけを送る", () => {
        const draft = buildReceiptSplit(null, [account(CASH, 200)], 1000)
        assert.deepEqual(draft.split, { payments: [{ accountId: CASH, amount: 200 }], later: true })
    })

    it("口座の行が無ければ分けない。空行は読み飛ばす", () => {
        assert.equal(buildReceiptSplit(CARD, [point(100), account(null, null)], 1000).split, null)
        assert.equal(buildReceiptSplit(CARD, [account(null, null)], 1000).error, null)
    })

    it("登録できない入力は理由を返す", () => {
        assert.ok(buildReceiptSplit(CARD, [account(null, 100)], 1000).error)
        assert.ok(buildReceiptSplit(CARD, [account(CASH, null)], 1000).error)
        assert.ok(buildReceiptSplit(CARD, [account(CARD, 100)], 1000).error)
        assert.ok(buildReceiptSplit(CARD, [account(CASH, 1000)], 1000).error)
        assert.ok(buildReceiptSplit(null, [account(CASH, 1000)], 1000).error)
        assert.ok(buildReceiptSplit(CARD, [point(1000), account(CASH, 100)], 1000).error)
        assert.ok(buildReceiptSplit(CARD, [point(1001)], 1000).error)
    })
})

describe("resolveReceiptSplit", () => {
    it("明細が届く口座が1つなら、その口座の反映待ち", () => {
        const split = resolve([{ accountId: CASH, amount: 300 }, { accountId: CARD, amount: 700 }], false, 1000)
        assert.equal(split.status, "PENDING_STATEMENT")
        assert.equal(split.fromAccountId, CARD)
        assert.equal(split.awaitedAmount, 700)
    })

    it("明細が届く口座が無ければ、先頭の口座で確定", () => {
        const split = resolve([{ accountId: CASH, amount: 300 }, { accountId: POINT, amount: 700 }], false, 1000)
        assert.equal(split.status, "CONFIRMED")
        assert.equal(split.fromAccountId, CASH)
        assert.equal(split.awaitedAmount, null)
    })

    it("「あとで決める」は残りを待つ反映待ち", () => {
        const split = resolve([{ accountId: CASH, amount: 300 }], true, 1000)
        assert.equal(split.status, "PENDING_STATEMENT")
        assert.equal(split.fromAccountId, null)
        assert.equal(split.awaitedAmount, 700)
    })

    it("合計が合わない・1行だけの分割は断る", () => {
        assert.equal(resolveReceiptSplit({ payments: [{ accountId: CARD, amount: 900 }, { accountId: CASH, amount: 200 }] }, 1000, hasFeed).ok, false)
        assert.equal(resolveReceiptSplit({ payments: [{ accountId: CARD, amount: 1000 }] }, 1000, hasFeed).ok, false)
        assert.equal(resolveReceiptSplit({ payments: [] }, 1000, hasFeed).ok, false)
    })
})

describe("splitTargetKind / planSplitAttach", () => {
    const cardAndCash = () => resolve([{ accountId: CARD, amount: 700 }, { accountId: CASH, amount: 300 }], false, 1000)

    it("カードの分と同じ金額の明細は、確定のまま支払いに分ける", () => {
        const statement = entry({ amount: 700 })
        assert.equal(splitTargetKind(statement, cardAndCash(), 1000), "reshape")
        assert.deepEqual(planSplitAttach(statement, cardAndCash(), 1000), {
            amount: 1000,
            status: "CONFIRMED",
            fromAccountId: CARD,
            payments: [{ accountId: CARD, amount: 700 }, { accountId: CASH, amount: 300 }],
        })
    })

    it("全額のカード明細には付けない", () => {
        assert.equal(splitTargetKind(entry({ amount: 1000 }), cardAndCash(), 1000), null)
    })

    it("1口座で記録した手入力は、レシートの支払いに分け直す", () => {
        const manual = entry({ fromAccountId: CASH, fromHasStatementFeed: false })
        assert.equal(splitTargetKind(manual, cardAndCash(), 1000), "reshape")
        assert.equal(planSplitAttach(manual, cardAndCash(), 1000).status, "PENDING_STATEMENT")
    })

    it("もう分けてある取引は、支払いを変えない", () => {
        const split = entry({ payments: [{ accountId: CARD, amount: 600 }, { accountId: CASH, amount: 400 }] })
        assert.equal(splitTargetKind(split, cardAndCash(), 1000), "keep")
        assert.equal(splitTargetKind({ ...split, amount: 900 }, cardAndCash(), 1000), null)
    })

    it("「あとで決める」の分は、付けたカード明細の口座に決まる", () => {
        const later = resolve([{ accountId: CASH, amount: 300 }], true, 1000)
        const statement = entry({ amount: 700 })
        assert.equal(splitTargetKind(statement, later, 1000), "reshape")
        assert.deepEqual(planSplitAttach(statement, later, 1000).payments, [{ accountId: CARD, amount: 700 }, { accountId: CASH, amount: 300 }])
    })

    it("口座未定の反映待ちは、支払額か待つ分の金額なら付けられる", () => {
        const unassigned = entry({ status: "PENDING_STATEMENT", fromAccountId: null, fromHasStatementFeed: false })
        assert.equal(splitTargetKind(unassigned, cardAndCash(), 1000), "reshape")
        assert.equal(splitTargetKind({ ...unassigned, amount: 700 }, cardAndCash(), 1000), "reshape")
        assert.equal(splitTargetKind({ ...unassigned, amount: 800 }, cardAndCash(), 1000), null)
        assert.equal(splitTargetKind({ ...unassigned, status: "CONFIRMED" }, cardAndCash(), 1000), null)
    })
})
