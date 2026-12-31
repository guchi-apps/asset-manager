import { test } from "node:test"
import assert from "node:assert/strict"
import { accountRowTab, buildSourceMappingItems, buildSourceOptions, matchingAccountIds, NO_ACCOUNT_GROUP, type MatchableAccount } from "./data-fetch-mapping-view"
import { parseMoneyForwardSummary } from "./moneyforward-aide"
import { isOptionUsedBy, listSourceOptions, toggleAliasName, toggleSourceOption } from "./valuation-test-view"

const ids = new Set([1])
const row = { target: null, accountId: null, entryCount: 0 }

test("未対応は要対応、明細も残高も無い連携先は明細なしに分ける", () => {
    assert.equal(accountRowTab(row, ids), "attention")
    assert.equal(accountRowTab({ ...row, sourceCount: 0 }, ids), "empty")
    assert.equal(accountRowTab({ ...row, sourceCount: 0, balances: [{ kind: "deposit", amount: 100 }] }, ids), "attention")
    assert.equal(accountRowTab({ ...row, target: "ACCOUNT", accountId: 1 }, ids), "done")
    assert.equal(accountRowTab({ ...row, target: "ACCOUNT", accountId: 9 }, ids), "attention")
    assert.equal(accountRowTab({ ...row, target: "INFO_SOURCE" }, ids), "done")
    assert.equal(accountRowTab({ ...row, target: "UNUSED" }, ids), "done")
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

const sameNameOptions = () => {
    const holding = { account: "証券A", name: "投信X", amount: 100, lastUpdatedAt: null, occurrence: 1, occurrenceCount: 2 }
    return listSourceOptions({
        holdings: [{ ...holding, profit: 30 }, { ...holding, amount: 50, occurrence: 2, profit: -5 }],
        balances: [{ name: "銀行B", amount: 10, lastUpdatedAt: null }],
    })
}

test("同名の銘柄は、合計のあとに1行ずつの候補を並べる", () => {
    const base = { title: "証券A/投信X", holdingName: "投信X", rows: 2 }
    assert.deepEqual(sameNameOptions(), [
        { ...base, name: "証券A/投信X", amount: 150 },
        { ...base, name: "証券A/投信X#1", amount: 100, row: 1, profit: 30 },
        { ...base, name: "証券A/投信X#2", amount: 50, row: 2, profit: -5 },
        { name: "銀行B", title: "銀行B", amount: 10, rows: 1 },
    ])
})

test("合計と行の指定は入れ替え、行どうしは一緒に指定できる", () => {
    assert.deepEqual(toggleAliasName("証券A/投信X,銀行B", "証券A/投信X#1"), { alias: "銀行B,証券A/投信X#1" })
    assert.deepEqual(toggleAliasName("証券A/投信X#1", "証券A/投信X#2"), { alias: "証券A/投信X#1,証券A/投信X#2" })
    assert.deepEqual(toggleAliasName("証券A/投信X#1,証券A/投信X#2", "証券A/投信X"), { alias: "証券A/投信X" })
})

test("合計の指定と行の指定は、互いに使用中として扱う", () => {
    const [total, first, second] = sameNameOptions()
    for (const alias of ["証券A/投信X", "投信X"]) assert.equal(isOptionUsedBy(alias, second), true)
    assert.equal(isOptionUsedBy("証券A/投信X#1", total), true)
    assert.equal(isOptionUsedBy("証券A/投信X#1", first), true)
    assert.equal(isOptionUsedBy("証券A/投信X#1", second), false)
    assert.equal(isOptionUsedBy(null, total), false)
})

test("口座を指定して足すと、銘柄名だけの指定は外す。同じ名前の残高があるときは残す（#2190）", () => {
    const option = { name: "証券A/投信X#1", title: "証券A/投信X", holdingName: "投信X", amount: 100, rows: 2, row: 1 }
    assert.deepEqual(toggleSourceOption("投信X,銀行B", option, [option]), { alias: "銀行B,証券A/投信X#1" })
    const balance = { name: "投信X", title: "投信X", amount: 1, rows: 1 }
    assert.deepEqual(toggleSourceOption("投信X", option, [option, balance]), { alias: "投信X,証券A/投信X#1" })
})

test("MEの明細と残高を連携先でまとめ、銘柄の行番号と照合用の名前を区別する", () => {
    const names = buildSourceMappingItems(
        [{
            provider: "mf", externalName: "架空証券", target: "ACCOUNT", accountId: 7,
            entryCount: 1, retired: false, zaimHidden: false, lastEntryDate: "2026-12-29", balanceOnly: false, balanceAmount: null,
        }, {
            provider: "mf", externalName: "架空証券／預り金", target: null, accountId: null,
            entryCount: 0, retired: false, zaimHidden: false, lastEntryDate: null, balanceOnly: true, balanceAmount: 10,
        }],
        [
            { source: "MONEYFORWARD", name: "架空証券/預り金", group: "架空証券", amount: 10, amountKind: "balance", updated: null, stale: false },
            { source: "MONEYFORWARD", name: "架空証券/投信#1", group: "架空証券", amount: 100, amountKind: "valuation", updated: null, stale: false },
            { source: "MONEYFORWARD", name: "架空証券/投信#2", group: "架空証券", amount: 100, amountKind: "valuation", updated: null, stale: false },
        ],
        [
            { id: 1, name: "積立", valuationSource: "MONEYFORWARD", isValuationTarget: true, moneyForwardAlias: "架空証券/投信#1", valuationAlias: "旧名称" },
            { id: 2, name: "運用", valuationSource: "MONEYFORWARD", isValuationTarget: true, moneyForwardAlias: "架空証券/投信#1", valuationAlias: null },
        ],
        [],
        "2026-12-31",
    )
    const me = names.filter((item) => item.source === "MONEYFORWARD")
    assert.equal(me.length, 4)
    assert.deepEqual(new Set(me.map((item) => item.group)), new Set(["架空証券"]))
    const cash = me.find((item) => item.name === "架空証券／預り金")
    assert.equal(cash?.aliasName, "架空証券/預り金")
    assert.equal(cash?.account?.balanceAmount, 10)
    assert.deepEqual(me.find((item) => item.name.endsWith("#1"))?.assets.map((asset) => asset.name), ["積立", "運用"])
    assert.deepEqual(me.find((item) => item.name.endsWith("#2"))?.assets, [])
    const reference = names.find((item) => item.name === "旧名称")
    assert.deepEqual(reference?.referenceAssets, ["積立"])
    assert.deepEqual(reference?.assets, [])
})

test("MEの預金・負債の行は残高にし、銘柄だけを評価額にする（#2239）", () => {
    const { snapshot } = parseMoneyForwardSummary({
        balances: [
            { account: "架空銀行", name: "普通預金", amount: 500 },
            { account: "架空カード", name: "利用残高", amount: -200, kind: "liability" },
            { account: "架空証券", name: "預り金", amount: 10 },
        ],
        holdings: [{ account: "架空証券", name: "全世界株", amount: 100, profit: 5 }],
    })
    const options = new Map(buildSourceOptions("MONEYFORWARD", snapshot, [], "2026-12-31").map((option) => [option.name, option]))
    assert.equal(options.get("架空銀行/普通預金")?.amountKind, "balance")
    assert.equal(options.get("架空カード/利用残高")?.amountKind, "balance")
    assert.equal(options.get("架空証券/全世界株")?.amountKind, "valuation")
    assert.equal(options.get("架空証券/全世界株")?.profit, 5)
    assert.equal(options.get("架空銀行")?.amountKind, "balance")
    assert.equal(options.get("架空証券")?.amountKind, "mixed")
    assert.equal(options.get("架空証券/全世界株")?.group, "架空証券")
})

test("銘柄名だけの指定は全口座の合計を出し、口座指定なしにまとめる。行番号の指定も足す（#2239）", () => {
    const holding = { name: "投信X", lastUpdatedAt: null, occurrence: 1, occurrenceCount: 1 }
    const snapshot = {
        balances: [{ name: "銀行B", amount: 10, lastUpdatedAt: null }],
        holdings: [{ ...holding, account: "証券A", amount: 100 }, { ...holding, account: "証券C", amount: 50 }],
    }
    const options = buildSourceOptions("ZAIM", snapshot, ["投信X", "証券A/投信X#1", "存在しない"], "2026-12-31")
    const total = options.find((option) => option.name === "投信X")
    assert.deepEqual([total?.amount, total?.group, total?.crossAccount, total?.amountKind], [150, NO_ACCOUNT_GROUP, true, "valuation"])
    assert.equal(options.find((option) => option.name === "証券A/投信X#1")?.amount, 100)
    assert.equal(options.find((option) => option.name === "銀行B")?.amountKind, "balance")
    assert.equal(options.some((option) => option.name === "存在しない"), false)
})
