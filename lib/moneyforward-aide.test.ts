import assert from "node:assert/strict"
import { test } from "node:test"

import { describeMoneyForwardHealth, parseMoneyForwardSummary } from "./moneyforward-aide"
import { resolveEntriesForSource, type SourcedAliasCategory } from "./zaim-match"

const AT = "2026-01-02T01:00:00+09:00"

const { snapshot } = parseMoneyForwardSummary({
    fetchedAt: AT,
    balances: [
        { name: "普通預金", account: "架空銀行", amount: 100, kind: "deposit", lastUpdatedAt: AT },
        { name: "普通預金", account: "架空銀行", amount: 20, kind: "deposit", lastUpdatedAt: AT },
        { name: "普通預金", account: "別の銀行", amount: 7, kind: "deposit", lastUpdatedAt: AT },
    ],
    holdings: [
        { account: "架空証券", name: "全世界株", amount: 100, lastUpdatedAt: AT },
        { account: "架空証券", name: "全世界株", amount: 200, lastUpdatedAt: AT },
    ],
})

const category = (id: number, patch: Partial<SourcedAliasCategory> = {}): SourcedAliasCategory => ({
    id,
    name: `資産${id}`,
    valuationAlias: null,
    valuationSource: "MONEYFORWARD",
    moneyForwardAlias: null,
    ...patch,
})

const amounts = (categories: SourcedAliasCategory[], source: "ZAIM" | "MONEYFORWARD" = "MONEYFORWARD") =>
    resolveEntriesForSource(categories, snapshot, source).entries.map((e) => [e.categoryId, e.amount])

test("同じ金融機関の同名の預金は合算し、別の金融機関とは分ける", () => {
    assert.deepEqual(amounts([category(1, { moneyForwardAlias: "架空銀行/普通預金" })]), [[1, 120]])
})

test("金融機関名だけなら、預金と銘柄の合計になる", () => {
    assert.deepEqual(amounts([category(1, { moneyForwardAlias: "架空証券" })]), [[1, 300]])
    assert.deepEqual(amounts([category(1, { moneyForwardAlias: "別の銀行" })]), [[1, 7]])
})

test("内訳を使った金融機関の合計は使わず、合計を指定した資産を shadowed で返す", () => {
    const result = resolveEntriesForSource(
        [category(1, { moneyForwardAlias: "架空銀行" }), category(2, { moneyForwardAlias: "架空銀行/普通預金" })],
        snapshot,
        "MONEYFORWARD"
    )
    assert.deepEqual(result.entries.map((e) => [e.categoryId, e.amount]), [[2, 120]])
    assert.deepEqual(result.shadowed.map((c) => c.categoryId), [1])
})

test("取得元を移した資産は元の取得元の行を使い続け、残る資産へ合算されない", () => {
    const shared = "架空証券/全世界株"
    const categories = [
        category(1, { valuationSource: "ZAIM", valuationAlias: shared }),
        category(2, { valuationSource: "MONEYFORWARD", valuationAlias: shared, moneyForwardAlias: "別の銀行" }),
    ]
    assert.deepEqual(amounts(categories, "ZAIM"), [[1, 100]])
    assert.deepEqual(amounts(categories), [[2, 7]])
})

test("MEの名称が未入力の資産と、見つからない資産を分けて返す", () => {
    const result = resolveEntriesForSource(
        [category(1), category(2, { moneyForwardAlias: "存在しない" }), category(3, { valuationSource: "ZAIM" })],
        snapshot,
        "MONEYFORWARD"
    )
    assert.deepEqual(result.aliasMissing.map((c) => c.categoryId), [1])
    assert.deepEqual(result.missing.map((c) => c.categoryId), [2])
})

test("停止の理由があれば再ログインを案内し、古いだけなら可能性として出す", () => {
    const stopped = parseMoneyForwardSummary({ stopped: { since: AT, reason: "ログインが切れています" } })
    assert.match(describeMoneyForwardHealth(stopped) ?? "", /ログインが切れています/)
    assert.match(describeMoneyForwardHealth(parseMoneyForwardSummary({ stale: true })) ?? "", /可能性/)
    assert.equal(describeMoneyForwardHealth(parseMoneyForwardSummary({})), null)
})

test("銘柄の評価損益は、数値のときだけ読み取る", () => {
    const holding = { account: "架空証券", name: "全世界株", amount: 100 }
    const parsed = parseMoneyForwardSummary({ holdings: [{ ...holding, profit: -3 }, { ...holding, profit: null }] })
    assert.deepEqual(parsed.snapshot.holdings.map((h) => h.profit), [-3, undefined])
})
