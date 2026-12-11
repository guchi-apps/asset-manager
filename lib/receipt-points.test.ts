import assert from "node:assert/strict"
import test from "node:test"

import { buildReceiptPointEarnings, receiptAutoPoint } from "@/lib/receipt-points"

const accounts = [
    { id: 1, hasStatementFeed: false }, // PayPay
    { id: 2, hasStatementFeed: true }, // カード
    { id: 3, hasStatementFeed: false }, // 現金
]
const pointAccounts = [
    { id: 10, pointSourceAccountId: 1 },
    { id: 11, pointSourceAccountId: 2 },
    { id: 12, pointSourceAccountId: null },
]
const base = { accounts, pointAccounts, split: null, paid: 1208 }

test("自動計算の行は、貯まる元の口座で確定する支払いに出す", () => {
    assert.deepEqual(receiptAutoPoint({ ...base, accountId: 1 }), { account: pointAccounts[0], paid: 1208 })
})

test("あとで決める・明細が届くカード・貯まる元でない口座・0円には出さない", () => {
    assert.equal(receiptAutoPoint({ ...base, accountId: null }), null)
    assert.equal(receiptAutoPoint({ ...base, accountId: 2 }), null)
    assert.equal(receiptAutoPoint({ ...base, accountId: 3 }), null)
    assert.equal(receiptAutoPoint({ ...base, accountId: 1, paid: 0 }), null)
    assert.equal(receiptAutoPoint({ ...base, accountId: 1, paid: null }), null)
})

test("支払いを分けたときは、その口座が払う分で計算する。反映待ちになる分け方には出さない", () => {
    const split = { payments: [{ accountId: 3, amount: 208 }, { accountId: 1, amount: 1000 }], later: false }
    assert.deepEqual(receiptAutoPoint({ ...base, accountId: 3, split }), { account: pointAccounts[0], paid: 1000 })
    const withCard = { payments: [{ accountId: 2, amount: 208 }, { accountId: 1, amount: 1000 }], later: false }
    assert.equal(receiptAutoPoint({ ...base, accountId: 2, split: withCard }), null)
    const later = { payments: [{ accountId: 1, amount: 1000 }], later: true }
    assert.equal(receiptAutoPoint({ ...base, accountId: null, split: later }), null)
})

test("送るのは入れた分だけ。0は「付かなかった」として送り、自動計算の行が無ければ自動の値は送らない", () => {
    const rows = [
        { accountId: "12", points: " 3 " },
        { accountId: "", points: "5" },
        { accountId: "13", points: "" },
    ]
    assert.deepEqual(buildReceiptPointEarnings(10, "0", rows), [
        { accountId: 10, points: "0" },
        { accountId: 12, points: "3" },
    ])
    assert.deepEqual(buildReceiptPointEarnings(10, "", []), [])
    assert.deepEqual(buildReceiptPointEarnings(null, "60", []), [])
})
