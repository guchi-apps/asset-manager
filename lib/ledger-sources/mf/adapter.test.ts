import assert from "node:assert/strict"
import { test } from "node:test"

import { parseMfInstitutionBalances } from "@/lib/ledger-sources/mf/balances"
import { parseMfTransactions } from "@/lib/ledger-sources/mf/adapter"

const entry = (over: Record<string, unknown>) => ({
    id: 1,
    date: "2027-01-05",
    amount: 1200,
    category: "食費",
    genre: "外食",
    account: "サンプル銀行",
    toAccount: "",
    place: "",
    name: "テスト食堂",
    comment: "",
    mode: "payment",
    ...over,
})

test("内容をお店にし、未分類は分類なし、計算対象外は集計に含めない", () => {
    const snapshot = parseMfTransactions({
        fetchedAt: "2027-01-06T08:10:00+09:00",
        months: ["202612"],
        entries: [entry({}), entry({ id: 2, category: "未分類", genre: "未分類", excluded: true })],
    })
    assert.equal(snapshot.provider, "mf")
    assert.equal(snapshot.records[0].place, "テスト食堂")
    assert.equal(snapshot.records[0].excluded, null)
    assert.equal(snapshot.records[1].category, null)
    assert.equal(snapshot.records[1].excluded, true)
})

test("19桁の文字列のidは桁を落とさず、桁落ちした数値のidは取り込まない", () => {
    const snapshot = parseMfTransactions({
        entries: [
            entry({ id: "1234567890123456789" }),
            entry({ id: "1234567890123456788" }),
            entry({ id: Number("1234567890123456789") }),
            entry({ id: "abc" }),
        ],
    })
    assert.deepEqual(snapshot.records.map((r) => r.externalId), ["1234567890123456789", "1234567890123456788"])
    assert.equal(snapshot.skippedNoId, 2)
})

test("読めた月が無ければ、当月を推定せず「見当たらない」の対象にしない", () => {
    const snapshot = parseMfTransactions({ fetchedAt: "2027-01-06T08:10:00+09:00", months: [], entries: [] })
    assert.deepEqual(snapshot.coveredMonths, [])
})

test("振替は先の口座を出金元にする", () => {
    const [record] = parseMfTransactions({ entries: [entry({ mode: "transfer", toAccount: "テスト電子マネー" })] }).records
    assert.equal(record.kind, "TRANSFER")
    assert.equal(record.fromName, "サンプル銀行")
    assert.equal(record.toName, "テスト電子マネー")
})

test("残高は金融機関ごとに預金と負債を分けて合算し、銘柄は含めない", () => {
    const result = parseMfInstitutionBalances({
        balances: [
            { name: "普通", account: "サンプル銀行", amount: 1000, kind: "deposit", lastUpdatedAt: "2027-01-06T08:00:00+09:00" },
            { name: "定期", account: "サンプル銀行", amount: 500, kind: "deposit", lastUpdatedAt: "2027-01-05T08:00:00+09:00" },
            { name: "借入", account: "サンプル銀行", amount: -300, kind: "liability" },
        ],
        holdings: [{ name: "テスト投信", account: "サンプル銀行", amount: 9999 }],
    })
    assert.deepEqual(result.deposits, [{ name: "サンプル銀行", amount: 1500, lastUpdatedAt: "2027-01-05T08:00:00+09:00" }])
    assert.deepEqual(result.liabilities.map((l) => l.amount), [-300])
})
