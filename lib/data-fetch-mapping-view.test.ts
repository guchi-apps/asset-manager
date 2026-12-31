import { test } from "node:test"
import assert from "node:assert/strict"
import { accountRowTab, matchingAccountIds, type MatchableAccount } from "./data-fetch-mapping-view"
import { listSourceOptions, toggleAliasName } from "./valuation-test-view"

const ids = new Set([1])
const row = { target: null, accountId: null, entryCount: 0 }

test("未対応は要対応、明細も残高も無い連携先は明細なしに分ける", () => {
    assert.equal(accountRowTab(row, ids), "attention")
    assert.equal(accountRowTab({ ...row, sourceCount: 0 }, ids), "empty")
    assert.equal(accountRowTab({ ...row, sourceCount: 0, balances: [{ kind: "deposit", amount: 100 }] }, ids), "attention")
    assert.equal(accountRowTab({ ...row, target: "ACCOUNT", accountId: 1 }, ids), "done")
    assert.equal(accountRowTab({ ...row, target: "ACCOUNT", accountId: 9 }, ids), "attention")
    assert.equal(accountRowTab({ ...row, target: "INFO_SOURCE" }, ids), "done")
    assert.equal(accountRowTab({ ...row, followsBase: {}, sourceCount: 0 }, ids), "done")
})

test("残高の一致は預金と負債を取り違えず、0円は一致にしない", () => {
    const accounts: MatchableAccount[] = [
        { id: 1, kind: "BANK", purpose: null, hidden: false, balance: 5000 },
        { id: 2, kind: "CARD", purpose: null, hidden: false, balance: -5000 },
        { id: 3, kind: "CASH", purpose: null, hidden: false, balance: 0 },
        { id: 4, kind: "BANK", purpose: null, hidden: true, balance: 5000 },
    ]
    assert.deepEqual([...matchingAccountIds([{ kind: "deposit", amount: 5000 }], accounts)], [1])
    assert.deepEqual([...matchingAccountIds([{ kind: "liability", amount: -5000 }], accounts)], [2])
    assert.deepEqual([...matchingAccountIds([{ kind: "liability", amount: 5000 }], accounts)], [2])
    assert.deepEqual([...matchingAccountIds([{ kind: "any", amount: -5000 }], accounts)], [2])
    assert.deepEqual([...matchingAccountIds([{ kind: "any", amount: 0 }], accounts)], [])
})

test("項目を押すと足し、もう一度押すと外す", () => {
    assert.deepEqual(toggleAliasName(null, "証券A/投信X"), { alias: "証券A/投信X" })
    assert.deepEqual(toggleAliasName("証券A/投信X", "銀行B"), { alias: "証券A/投信X,銀行B" })
    assert.deepEqual(toggleAliasName("証券A/投信X、銀行B", "銀行B"), { alias: "証券A/投信X" })
    assert.deepEqual(toggleAliasName("銀行B", "銀行 B"), { alias: null })
})

test("区切り文字を含む項目と、名前欄の上限を超える追加は断る", () => {
    assert.ok("error" in toggleAliasName(null, "投信A,B"))
    assert.ok("error" in toggleAliasName("あ".repeat(190), "銀行B"))
})

test("取得できている項目は、同名の銘柄を合計して銘柄・残高の順に並べる", () => {
    const holding = { account: "証券A", name: "投信X", amount: 100, lastUpdatedAt: null, occurrence: 1, occurrenceCount: 2 }
    assert.deepEqual(
        listSourceOptions({ holdings: [holding, { ...holding, amount: 50, occurrence: 2 }], balances: [{ name: "銀行B", amount: 10, lastUpdatedAt: null }] }),
        [
            { name: "証券A/投信X", amount: 150, rows: 2 },
            { name: "銀行B", amount: 10, rows: 1 },
        ]
    )
})
