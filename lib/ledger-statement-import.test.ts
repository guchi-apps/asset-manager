import assert from "node:assert/strict"
import { test } from "node:test"

import {
    findRepeatedRows,
    judgeStatementRows,
    mergeStatementRows,
    statementDirection,
    suggestEntry,
    type CandidateRow,
    type ImportAccount,
    type Movement,
    type ReadStatementRow,
} from "@/lib/ledger-statement-import"

const accounts: ImportAccount[] = [
    { id: 1, name: "銀行A", kind: "BANK", withdrawalAccountId: null },
    { id: 2, name: "カードB", kind: "CARD", withdrawalAccountId: 1 },
    { id: 3, name: "財布", kind: "CASH", withdrawalAccountId: null },
    { id: 4, name: "銀行C", kind: "BANK", withdrawalAccountId: null },
    { id: 5, name: "カードD", kind: "CARD", withdrawalAccountId: 4 },
]

const read = (change: number, nature: ReadStatementRow["nature"], extra: Partial<ReadStatementRow> = {}): ReadStatementRow => ({
    date: "2026-05-10",
    change,
    balance: null,
    description: "",
    nature,
    counterAccountId: null,
    categoryId: null,
    ...extra,
})

test("種類の初期値: 入金は収入、ほかの出金は支出", () => {
    assert.deepEqual(suggestEntry(read(1000, "income"), 1, accounts), { kind: "INCOME", counterAccountId: null })
    assert.deepEqual(suggestEntry(read(-1000, "expense"), 1, accounts), { kind: "EXPENSE", counterAccountId: null })
})

test("カードの引き落としは、引き落とし口座に設定したカードへの振替", () => {
    assert.deepEqual(suggestEntry(read(-1000, "card_payment", { counterAccountId: 5 }), 1, accounts), { kind: "TRANSFER", counterAccountId: 2 })
    assert.deepEqual(suggestEntry(read(1000, "card_payment"), 2, accounts), { kind: "TRANSFER", counterAccountId: 1 })
})

test("現金の引き出しは財布への振替、預け入れは財布からの振替", () => {
    assert.deepEqual(suggestEntry(read(-1000, "cash_withdrawal"), 1, accounts), { kind: "TRANSFER", counterAccountId: 3 })
    assert.deepEqual(suggestEntry(read(1000, "cash_deposit"), 1, accounts), { kind: "TRANSFER", counterAccountId: 3 })
})

test("口座間の移動は振替。相手が分からなければ選んでもらう", () => {
    assert.deepEqual(suggestEntry(read(-1000, "transfer", { counterAccountId: 4 }), 1, accounts), { kind: "TRANSFER", counterAccountId: 4 })
    assert.deepEqual(suggestEntry(read(-1000, "transfer"), 1, accounts), { kind: "TRANSFER", counterAccountId: null })
})

test("振替の相手は、摘要に名前が出てくる口座が1つならそれ（#2231）", () => {
    const named = [...accounts, { id: 90, name: "架空銀行 旅行", kind: "BANK", withdrawalAccountId: null }]
    assert.deepEqual(suggestEntry(read(-1000, "transfer", { description: "普通 円 旅行" }), 1, named), { kind: "TRANSFER", counterAccountId: 90 })
})

test("カードの画面の利用は正の数でも支出、返金は収入。銀行の口座では符号のまま", () => {
    assert.equal(statementDirection(read(1000, "expense"), "CARD"), "out")
    assert.equal(statementDirection(read(-1000, "refund"), "CARD"), "in")
    assert.equal(statementDirection(read(1000, "expense"), "BANK"), "in")
    assert.deepEqual(suggestEntry(read(1000, "expense"), 2, accounts), { kind: "EXPENSE", counterAccountId: null })
})

test("画像の重なる行は、1枚の中の件数の最大に合わせる", () => {
    const row = read(-1000, "cash_withdrawal", { description: "ATM" })
    const twoInOne = mergeStatementRows([], [row, row])
    assert.equal(twoInOne.length, 2)
    assert.equal(mergeStatementRows(twoInOne, [row]).length, 2)
    assert.equal(mergeStatementRows(mergeStatementRows([], [row]), [row]).length, 1)
    assert.equal(mergeStatementRows([row], [row, row]).length, 2)
})

test("残高が違う行、摘要が違う行は別の取引", () => {
    assert.equal(mergeStatementRows([read(-1000, "expense", { balance: 5000 })], [read(-1000, "expense", { balance: 4000 })]).length, 2)
    assert.equal(mergeStatementRows([read(-1000, "expense", { description: "店A" })], [read(-1000, "expense", { description: "店B" })]).length, 2)
})

const row = (key: number, accountId: number, amount: number, extra: Partial<CandidateRow> = {}): CandidateRow => ({
    key,
    accountId,
    date: "2026-05-10",
    amount,
    kind: amount > 0 ? "INCOME" : "EXPENSE",
    counterAccountId: null,
    ...extra,
})
const movement = (entryId: number, accountId: number | null, amount: number, date = "2026-05-10"): Movement => ({ entryId, accountId, amount, date })

test("登録済みは件数を合わせる。3日を超えて離れた取引は別のもの", () => {
    const reasons = judgeStatementRows([row(1, 1, -1000), row(2, 1, -1000)], [movement(9, 1, -1000, "2026-05-12")])
    assert.equal(reasons.get(1), "registered")
    assert.equal(reasons.has(2), false)
    assert.equal(judgeStatementRows([row(1, 1, -1000)], [movement(9, 1, -1000, "2026-05-14")]).size, 0)
    assert.equal(judgeStatementRows([row(1, 1, -1000)], [movement(9, 1, 1000)]).size, 0)
})

test("両方の口座の画像にある同じ振替は、出金側だけを残す", () => {
    const reasons = judgeStatementRows([row(1, 4, 1000), row(2, 1, -1000, { kind: "TRANSFER", counterAccountId: 4 })], [])
    assert.equal(reasons.get(1), "paired")
    assert.equal(reasons.has(2), false)
})

test("振替の相手の口座に同じ額の取引があれば外す", () => {
    const reasons = judgeStatementRows([row(1, 1, -1000, { kind: "TRANSFER", counterAccountId: 4 })], [movement(9, 4, 1000)])
    assert.equal(reasons.get(1), "counterpart")
})

test("口座未定の反映待ちに同じ額があれば外す", () => {
    assert.equal(judgeStatementRows([row(1, 2, -1000)], [movement(9, null, -1000)]).get(1), "pendingReceipt")
})

test("登録した振替は、両方の口座の画像を読み直しても登録済み", () => {
    const movements = [movement(9, 1, -1000), movement(9, 4, 1000)]
    const reasons = judgeStatementRows([row(1, 1, -1000, { kind: "TRANSFER", counterAccountId: 4 }), row(2, 4, 1000)], movements)
    assert.equal(reasons.get(1), "registered")
    assert.equal(reasons.get(2), "registered")
})

test("別々の欄になった画像は、同じ口座なら重なる行を除く", () => {
    const first = [read(-1000, "expense"), read(-1000, "expense")]
    const second = [read(-1000, "expense"), read(-2000, "expense")]
    const repeated = findRepeatedRows([
        { group: "1", rows: first },
        { group: "1", rows: second },
    ])
    assert.equal(repeated.size, 1)
    assert.ok(repeated.has(second[0]))
    assert.equal(findRepeatedRows([{ group: "1", rows: first }, { group: "2", rows: second }]).size, 0)
    assert.equal(findRepeatedRows([{ group: null, rows: first }, { group: null, rows: second }]).size, 0)
})
