import assert from "node:assert/strict"
import { test } from "node:test"

import { usesZaimForLedger, type ZaimUsageAccount } from "./zaim-usage"

const account = (id: number, options: Partial<ZaimUsageAccount> = {}): ZaimUsageAccount => ({
    id,
    hasStatementFeed: false,
    importProvider: null,
    importSwitchDate: null,
    ...options,
})
const mf = (id: number, date = "2027-01-01") => account(id, { hasStatementFeed: true, importProvider: "mf", importSwitchDate: date })
const mapping = (accountId: number, retired = false) => ({ provider: "zaim", accountId, retired })
const TODAY = "2027-02-01"

test("MEへ切り替えた口座が無ければ、口座や対応が無くてもZaimを使う", () => {
    assert.equal(usesZaimForLedger([], [], TODAY), true)
    assert.equal(usesZaimForLedger([account(1)], [], TODAY), true)
    // 切り替え日が先の口座は、まだZaimから取り込む
    assert.equal(usesZaimForLedger([mf(1, "2027-03-01")], [], TODAY), true)
})

test("すべてMEへ切り替え、ほかが手入力の口座だけならZaimを使わない", () => {
    assert.equal(usesZaimForLedger([mf(1), account(2)], [mapping(1)], TODAY), false)
    assert.equal(usesZaimForLedger([mf(1), account(2)], [mapping(2, true)], TODAY), false)
})

test("MEでない口座に明細の連携かZaimの口座名の対応が残っていれば使う", () => {
    assert.equal(usesZaimForLedger([mf(1), account(2, { hasStatementFeed: true })], [], TODAY), true)
    assert.equal(usesZaimForLedger([mf(1), account(2)], [mapping(2)], TODAY), true)
})

test("Zaimとつながりの無い「取らない」の口座があっても、Zaimを使う（新しく作った現金）", () => {
    assert.equal(usesZaimForLedger([account(1, { importProvider: "none" })], [], TODAY), true)
})

test("つながっていた口座を「取らない」にし、ほかに無ければZaimを使わない。残高だけZaimなら使う", () => {
    assert.equal(usesZaimForLedger([account(1, { importProvider: "none" })], [mapping(1)], TODAY), false)
    assert.equal(usesZaimForLedger([account(1, { importProvider: "none", balanceProvider: "zaim" })], [mapping(1)], TODAY), true)
})
