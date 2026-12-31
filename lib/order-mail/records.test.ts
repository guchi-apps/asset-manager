import assert from "node:assert/strict"
import { test } from "node:test"

import {
    judgeAgainstManual,
    judgeAgainstOrders,
    mailIdVariants,
    normalizeMailId,
    readZaimUsage,
    replayZaimUsage,
    sourceMailId,
    takeZaimMatch,
    type ImportedOrder,
    type ZaimAmazonReceipt,
} from "./records"

const line = (amount: number, adjustment = false) => ({ name: "架空の商品", quantity: 1, amount, adjustment })

test("メールidは主アカウントの接頭辞の有無をそろえて比べる", () => {
    assert.equal(normalizeMailId("main~18c0"), "18c0")
    assert.equal(normalizeMailId("18c0"), "18c0")
    assert.equal(normalizeMailId("sub1~18c0"), "sub1~18c0")
    assert.deepEqual(mailIdVariants("18c0"), ["18c0", "main~18c0"])
    assert.equal(sourceMailId({ source: "gmail", externalId: "18c0", sourceMetadata: null }), "18c0")
    assert.equal(sourceMailId({ source: "order-mail", externalId: "amazon:1", sourceMetadata: { messageId: "main~18c0" } }), "main~18c0")
    assert.equal(sourceMailId({ source: "car-care", externalId: "fuel:1", sourceMetadata: null }), undefined)
})

test("先に手で取り込まれたメールは、金額の同じ注文だけを取り込み済みにする", () => {
    assert.deepEqual(judgeAgainstManual([500, 800], []), ["new", "new"])
    // まとめて1件で取り込まれている
    assert.deepEqual(judgeAgainstManual([500, 800], [{ total: 1300 }]), ["skip", "skip"])
    // 片方だけ取り込まれている。残りは二重か分からないので確認待ち
    assert.deepEqual(judgeAgainstManual([500, 800], [{ total: 800 }]), ["hold", "skip"])
    // 同じ金額の注文が2件あっても、記録1件で両方を飛ばさない
    assert.deepEqual(judgeAgainstManual([500, 500], [{ total: 500 }]), ["skip", "hold"])
    // 取り込んだあとに消されたものは戻さない
    assert.deepEqual(judgeAgainstManual([500], [{ total: null }]), ["skip"])
})

test("Zaim経由のAmazonの明細は、合計か商品の金額と日付で照らし、1件を二度使わない", () => {
    const receipts: ZaimAmazonReceipt[] = [
        { id: 1, date: "2026-01-08", total: 500, amounts: [500] },
        { id: 2, date: "2026-01-06", total: 1200, amounts: [900, 300] },
    ]
    const small = { total: 500, lines: [line(500)] }
    assert.deepEqual(takeZaimMatch(small, "2026-01-05", receipts), { receiptId: 1, amounts: null })
    assert.equal(takeZaimMatch(small, "2026-01-05", receipts), null)
    // 同じ日の2つの注文が1件にまとまっている
    assert.deepEqual(takeZaimMatch({ total: 250, lines: [line(300), line(-50, true)] }, "2026-01-05", receipts), { receiptId: 2, amounts: [300] })
    assert.deepEqual(takeZaimMatch({ total: 900, lines: [line(900)] }, "2026-01-05", receipts), { receiptId: 2, amounts: [900] })
    assert.equal(takeZaimMatch({ total: 900, lines: [line(900)] }, "2026-01-05", receipts), null)
    // 日付が離れている
    assert.equal(takeZaimMatch(small, "2026-01-12", [{ id: 3, date: "2026-01-08", total: 500, amounts: [500] }]), null)
    assert.equal(takeZaimMatch(small, "2026-01-01", [{ id: 4, date: "2026-02-02", total: 500, amounts: [500] }]), null)
})

test("前の実行で注文が使ったZaimの明細は、次の実行で候補にしない", () => {
    const load = (): ZaimAmazonReceipt[] => [
        { id: 1, date: "2026-01-08", total: 500, amounts: [500] },
        { id: 2, date: "2026-01-06", total: 1200, amounts: [900, 300] },
    ]
    const receipts = load()
    const usages = [{ zaim: { receiptId: 1, amounts: null } }, { zaim: { receiptId: 2, amounts: [300] } }, { mailId: "18c0" }]
        .flatMap((metadata) => readZaimUsage(metadata) ?? [])
    replayZaimUsage(receipts, usages)
    assert.equal(takeZaimMatch({ total: 500, lines: [line(500)] }, "2026-01-05", receipts), null)
    assert.equal(takeZaimMatch({ total: 1200, lines: [line(1200)] }, "2026-01-05", receipts), null)
    assert.deepEqual(takeZaimMatch({ total: 900, lines: [line(900)] }, "2026-01-05", receipts), { receiptId: 2, amounts: [900] })
})

test("手での取り込みは、同じメールなら重複、金額と日付の近い別のメールなら確認待ちにする", () => {
    const orders: ImportedOrder[] = [
        { mailId: "18c0", date: "2026-01-05", total: 500, receiptId: 1 },
        { mailId: "18c0", date: "2026-01-05", total: 800, receiptId: 2 },
    ]
    const judge = (mailId: string, amount: number | null, date = "2026-01-05") => judgeAgainstOrders({ mailId, date, amount }, orders)
    assert.deepEqual(judge("main~18c0", 800), { duplicate: 2, needsCheck: false })
    assert.deepEqual(judge("18c0", 1300), { duplicate: 1, needsCheck: false })
    assert.deepEqual(judge("18c0", null), { duplicate: 1, needsCheck: false })
    // 自動で読めなかった残りの注文かもしれない
    assert.deepEqual(judge("18c0", 999), { duplicate: null, needsCheck: true })
    assert.deepEqual(judge("ffff", 500, "2026-01-08"), { duplicate: null, needsCheck: true })
    assert.deepEqual(judge("ffff", 500, "2026-01-09"), { duplicate: null, needsCheck: false })
    assert.deepEqual(judge("ffff", 501), { duplicate: null, needsCheck: false })
    assert.deepEqual(judge("ffff", null), { duplicate: null, needsCheck: false })
})
