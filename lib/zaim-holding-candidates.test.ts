import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { buildZaimHoldingCandidates, findAccountTotalCategories } from "./zaim-holding-candidates"
import { resolveZaimEntries, type ZaimAliasCategory } from "./zaim-match"
import type { ZaimSnapshot } from "./zaim-aide"

/** 同一口座内の同名行の occurrence を埋める */
function snapshotOf(
    balances: { name: string; amount: number }[],
    rows: { account: string; name: string; amount: number; lastUpdatedAt?: string | null }[]
): ZaimSnapshot {
    const counts = new Map<string, number>()
    for (const row of rows) {
        const key = `${row.account}/${row.name}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const seen = new Map<string, number>()
    return {
        balances: balances.map((balance) => ({ lastUpdatedAt: null, ...balance })),
        holdings: rows.map((row) => {
            const key = `${row.account}/${row.name}`
            const occurrence = (seen.get(key) ?? 0) + 1
            seen.set(key, occurrence)
            return { lastUpdatedAt: null, ...row, occurrence, occurrenceCount: counts.get(key) ?? 1 }
        }),
        points: [],
    }
}

/** 画面のアクションと同じ手順で候補を作る（未対応はすべてのカテゴリ、口座合計は対象のカテゴリで解決する） */
function candidatesOf(snapshot: ZaimSnapshot, categories: ZaimAliasCategory[], targetIds?: number[]) {
    const { unmatched } = resolveZaimEntries(categories, snapshot)
    const targets = targetIds ? categories.filter((c) => targetIds.includes(c.id)) : categories
    const { entries } = resolveZaimEntries(targets, snapshot)
    return buildZaimHoldingCandidates(
        snapshot,
        unmatched,
        findAccountTotalCategories(snapshot, entries),
        categories.map((c) => c.name)
    )
}

const category = (id: number, name: string, valuationAlias: string | null): ZaimAliasCategory => ({
    id,
    name,
    valuationAlias,
})

describe("buildZaimHoldingCandidates", () => {
    it("未対応の銘柄だけを `口座名/銘柄名` で候補にする", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 500 }],
            [
                { account: "SBI証券", name: "オルカン", amount: 300 },
                { account: "SBI証券", name: "楽天VTI", amount: 200 },
            ]
        )
        const result = candidatesOf(snapshot, [category(1, "オルカン", "SBI証券/オルカン")])

        assert.deepEqual(
            result.map((c) => [c.alias, c.categoryName, c.amount, c.accountTotalCategory]),
            [["SBI証券/楽天VTI", "楽天VTI", 200, null]]
        )
    })

    it("同じ口座の同名銘柄（旧NISA・新NISA）は合計を1件にまとめ、最も古い最終更新を持つ", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 500 }],
            [
                { account: "SBI証券", name: "オルカン", amount: 300, lastUpdatedAt: "2026-12-01T10:00:00+09:00" },
                { account: "SBI証券", name: "オルカン", amount: 200, lastUpdatedAt: "2026-11-30T10:00:00+09:00" },
            ]
        )
        const [only, ...rest] = candidatesOf(snapshot, [])

        assert.equal(rest.length, 0)
        assert.equal(only.alias, "SBI証券/オルカン")
        assert.equal(only.amount, 500)
        assert.equal(only.rows, 2)
        assert.equal(only.lastUpdatedAt, "2026-11-30T10:00:00+09:00")
    })

    it("一部の行だけが `#N` で対応付いていれば、残りの行を `#N` のまま出す", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 500 }],
            [
                { account: "SBI証券", name: "オルカン", amount: 300 },
                { account: "SBI証券", name: "オルカン", amount: 200 },
            ]
        )
        const result = candidatesOf(snapshot, [category(1, "オルカン（旧NISA）", "SBI証券/オルカン#1")])

        assert.deepEqual(
            result.map((c) => [c.alias, c.categoryName, c.amount, c.rows]),
            [["SBI証券/オルカン#2", "オルカン#2", 200, 1]]
        )
    })

    it("口座の合計を反映しているアセットがあれば、その口座の銘柄に理由を付ける", () => {
        const snapshot = snapshotOf(
            [
                { name: "SBI証券", amount: 500 },
                { name: "楽天証券", amount: 100 },
            ],
            [
                { account: "SBI証券", name: "オルカン", amount: 500 },
                { account: "楽天証券", name: "楽天VTI", amount: 100 },
            ]
        )
        const result = candidatesOf(snapshot, [category(1, "SBI証券の口座", "SBI証券")])

        assert.deepEqual(
            result.map((c) => [c.alias, c.accountTotalCategory]),
            [
                ["SBI証券/オルカン", "SBI証券の口座"],
                ["楽天証券/楽天VTI", null],
            ]
        )
    })

    it("口座合計のアセットが自動取得の対象外なら、銘柄を登録できる", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 500 }],
            [{ account: "SBI証券", name: "オルカン", amount: 500 }]
        )
        const result = candidatesOf(snapshot, [category(1, "SBI証券の口座", "SBI証券")], [])

        assert.equal(result[0].accountTotalCategory, null)
    })

    it("口座の銘柄を一部でも反映済みなら、口座合計のアセットは使われていないので止めない", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 500 }],
            [
                { account: "SBI証券", name: "オルカン", amount: 300 },
                { account: "SBI証券", name: "楽天VTI", amount: 200 },
            ]
        )
        const result = candidatesOf(snapshot, [
            category(1, "SBI証券の口座", "SBI証券"),
            category(2, "オルカン", "SBI証券/オルカン"),
        ])

        assert.deepEqual(
            result.map((c) => [c.alias, c.accountTotalCategory]),
            [["SBI証券/楽天VTI", null]]
        )
    })

    it("銘柄名だけで区別できないときは口座名を添え、同名のアセットがあれば知らせる", () => {
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "オルカン", amount: 300 },
                { account: "楽天証券", name: "オルカン", amount: 200 },
                { account: "楽天証券", name: "楽天VTI", amount: 100 },
            ]
        )
        const result = candidatesOf(snapshot, [category(1, "楽天VTI", null)])

        assert.deepEqual(
            result.map((c) => [c.categoryName, c.sameNameCategory]),
            [
                ["オルカン（SBI証券）", null],
                ["オルカン（楽天証券）", null],
                ["楽天VTI（楽天証券）", "楽天VTI"],
            ]
        )
    })

    it("評価額が0以下の銘柄は出さず、長い名前は50文字で切る", () => {
        const longName = "あ".repeat(60)
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "売却済み", amount: 0 },
                { account: "SBI証券", name: longName, amount: 100 },
            ]
        )
        const result = candidatesOf(snapshot, [])

        assert.equal(result.length, 1)
        assert.equal(Array.from(result[0].categoryName).length, 50)
        assert.equal(result[0].alias, `SBI証券/${longName}`)
    })
})
