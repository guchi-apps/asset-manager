import { describe, it } from "node:test"
import assert from "node:assert/strict"

import { buildLedgerNameIndex, classifyUnmatchedItems, excludeLedgerManagedUnmatched, holdingAccountName } from "./data-fetch-unmatched"

const accounts = [
    { name: "三井住友銀行", zaimNames: [] },
    { name: "現金", zaimNames: ["財布"] },
    { name: "PayPay", zaimNames: [] },
    { name: "SBI証券", zaimNames: ["SBI 証券"] },
]

describe("holdingAccountName", () => {
    it("口座名/銘柄名 から口座名を取る", () => {
        assert.equal(holdingAccountName("SBI 証券/eMAXIS Slim 全世界株式(オール・カントリー)#2"), "SBI 証券")
    })
    it("残高一覧の名前は null", () => {
        assert.equal(holdingAccountName("三井住友銀行"), null)
        assert.equal(holdingAccountName("/先頭が区切り"), null)
    })
})

describe("buildLedgerNameIndex", () => {
    it("口座名と対応付けたZaim名の両方で引ける", () => {
        const index = buildLedgerNameIndex(accounts)
        assert.equal(index.get("財布"), "現金")
        assert.equal(index.get("現金"), "現金")
        assert.equal(index.get("SBI 証券"), "SBI証券")
    })
    it("同じ名前が複数口座に当たれば先の口座を採る", () => {
        const index = buildLedgerNameIndex([
            { name: "A", zaimNames: ["共通"] },
            { name: "B", zaimNames: ["共通"] },
        ])
        assert.equal(index.get("共通"), "A")
    })
})

describe("classifyUnmatchedItems", () => {
    const items = ["三井住友銀行", " 財布 ", "PayPay", "カフェテリアポイント", "SBI 証券/SBI証券口座分", "楽天証券/預り金"]
    const result = classifyUnmatchedItems(items, (name) => name, accounts)

    it("家計簿の口座名・対応付けたZaim名と一致すれば家計簿で管理中（明細が届くかは問わない）", () => {
        assert.deepEqual(
            result.ledger.map((r) => [r.item, r.ledgerAccount]),
            [
                ["三井住友銀行", "三井住友銀行"],
                [" 財布 ", "現金"],
                ["PayPay", "PayPay"],
            ]
        )
    })

    it("証券口座の銘柄は未対応に残し、口座が家計簿にあれば口座名を添える", () => {
        assert.deepEqual(
            result.unmatched.map((r) => [r.item, r.ledgerAccount]),
            [
                ["カフェテリアポイント", null],
                ["SBI 証券/SBI証券口座分", "SBI証券"],
                ["楽天証券/預り金", null],
            ]
        )
    })

    it("家計簿の口座が無ければすべて未対応", () => {
        const none = classifyUnmatchedItems(items, (name) => name, [])
        assert.equal(none.ledger.length, 0)
        assert.equal(none.unmatched.length, items.length)
    })
})

describe("excludeLedgerManagedUnmatched", () => {
    const run = { job: "ZAIM_VALUATION", status: "PARTIAL", reflected: 7, skipped: 0, unmatched: 3, failed: 0 }

    it("家計簿で管理中の口座だけが未対応なら、未対応0・成功に直す", () => {
        const result = excludeLedgerManagedUnmatched(run, ["三井住友銀行", "財布", "PayPay"], accounts)
        assert.equal(result.unmatched, 0)
        assert.equal(result.status, "SUCCESS")
    })
    it("本当に対応付かない項目が残れば、一部未反映のまま", () => {
        const result = excludeLedgerManagedUnmatched(run, ["三井住友銀行", "謎の口座", "SBI証券/銘柄"], accounts)
        assert.equal(result.unmatched, 2)
        assert.equal(result.status, "PARTIAL")
    })
    it("見送りが残っていれば、未対応が0でも一部未反映", () => {
        const result = excludeLedgerManagedUnmatched({ ...run, skipped: 1, unmatched: 1 }, ["現金"], accounts)
        assert.equal(result.unmatched, 0)
        assert.equal(result.status, "PARTIAL")
    })
    it("Zaim取得以外・取得元が古くて見送った実行は変えない", () => {
        const other = { ...run, job: "RECURRING_DEPOSIT" }
        assert.equal(excludeLedgerManagedUnmatched(other, ["現金"], accounts), other)
        const skipped = excludeLedgerManagedUnmatched({ ...run, status: "SKIPPED" }, ["現金", "PayPay", "三井住友銀行"], accounts)
        assert.equal(skipped.status, "SKIPPED")
    })
})
