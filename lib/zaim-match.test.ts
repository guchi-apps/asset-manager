import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    buildZaimAliasTargets,
    matchZaimSnapshot,
    resolveZaimEntries,
    toMatchKey,
} from "./zaim-match"
import type { ZaimSnapshot } from "./zaim-aide"

function aliasKeys(...aliases: string[]): string[] {
    return aliases.map(toMatchKey)
}

/** 同一口座内の同名行がない前提で occurrence を埋める。最終更新は指定が無ければ「連携なし」扱い。 */
function snapshotOf(
    balances: { name: string; amount: number; lastUpdatedAt?: string | null }[],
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
            return {
                lastUpdatedAt: null,
                ...row,
                occurrence,
                occurrenceCount: counts.get(key) ?? 1,
            }
        }),
        points: [],
    }
}

const SNAPSHOT: ZaimSnapshot = snapshotOf(
    [
        { name: "三菱UFJ銀行", amount: 1000 },
        { name: "SBI証券", amount: 5000000 },
        { name: "楽天証券", amount: 800000 },
    ],
    [
        { account: "SBI証券", name: "eMAXIS Slim 全世界株式", amount: 3000000 },
        { account: "SBI証券", name: "楽天VTI", amount: 2000000 },
        { account: "楽天証券", name: "eMAXIS Slim 全世界株式", amount: 500000 },
        { account: "楽天証券", name: "楽天VTI", amount: 300000 },
    ]
)

describe("matchZaimSnapshot", () => {
    it("口座名付きaliasで同じ銘柄を証券口座ごとに分けて対応付ける", () => {
        const result = matchZaimSnapshot(
            SNAPSHOT,
            aliasKeys("SBI証券/eMAXIS Slim 全世界株式", "楽天証券/eMAXIS Slim 全世界株式")
        )

        assert.deepEqual(
            result.matched.map((entry) => [entry.name, entry.amount]),
            [
                ["SBI証券/eMAXIS Slim 全世界株式", 3000000],
                ["楽天証券/eMAXIS Slim 全世界株式", 500000],
            ]
        )
    })

    it("銘柄名だけのaliasは口座をまたいで合算する", () => {
        const result = matchZaimSnapshot(SNAPSHOT, aliasKeys("eMAXIS Slim 全世界株式"))

        assert.deepEqual(
            result.matched.map((entry) => [entry.name, entry.amount]),
            [["eMAXIS Slim 全世界株式", 3500000]]
        )
    })

    it("空白・改行が混ざった名称でもaliasと一致する", () => {
        const snapshot = snapshotOf(
            [{ name: "楽天カー ド", amount: -45600 }],
            [{ account: "SBI 証券", name: "eMAXIS Slim\n全世界株式", amount: 3000000 }]
        )
        const result = matchZaimSnapshot(
            snapshot,
            aliasKeys("楽天カード", "SBI証券/eMAXIS Slim 全世界株式")
        )

        assert.equal(result.matched.length, 2)
        assert.deepEqual(result.unmatched, [])
    })

    it("銘柄を反映した証券口座の残高合計は二重計上しないよう除外する", () => {
        const result = matchZaimSnapshot(
            SNAPSHOT,
            aliasKeys("SBI証券/eMAXIS Slim 全世界株式", "SBI証券")
        )

        assert.deepEqual(
            result.matched.map((entry) => entry.name),
            ["SBI証券/eMAXIS Slim 全世界株式"]
        )
        // 合計側は候補から外れるため、未対応としても報告しない
        assert.ok(!result.unmatched.includes("SBI証券"))
    })

    it("銘柄を反映していない証券口座は残高合計で対応付けられる", () => {
        const result = matchZaimSnapshot(SNAPSHOT, aliasKeys("楽天証券"))

        assert.deepEqual(
            result.matched.map((entry) => [entry.name, entry.amount]),
            [["楽天証券", 800000]]
        )
    })

    it("同じ銘柄の一部だけ口座名付きで一致した場合、残りを合算しない", () => {
        const result = matchZaimSnapshot(
            SNAPSHOT,
            aliasKeys("SBI証券/eMAXIS Slim 全世界株式", "eMAXIS Slim 全世界株式")
        )

        assert.deepEqual(
            result.matched.map((entry) => [entry.name, entry.amount]),
            [["SBI証券/eMAXIS Slim 全世界株式", 3000000]]
        )
        assert.ok(result.unmatched.includes("楽天証券/eMAXIS Slim 全世界株式"))
    })

    it("未対応の銘柄は口座名付きの表記で報告する", () => {
        const result = matchZaimSnapshot(SNAPSHOT, aliasKeys("三菱UFJ銀行"))

        assert.deepEqual(result.matched.map((entry) => entry.name), ["三菱UFJ銀行"])
        assert.deepEqual(result.unmatched, [
            "SBI証券/eMAXIS Slim 全世界株式",
            "SBI証券/楽天VTI",
            "楽天証券/eMAXIS Slim 全世界株式",
            "楽天証券/楽天VTI",
            "SBI証券",
            "楽天証券",
        ])
    })

    it("残高一覧の名称で銀行等を対応付ける", () => {
        const result = matchZaimSnapshot(SNAPSHOT, aliasKeys("三菱UFJ銀行"))

        assert.deepEqual(
            result.matched.map((entry) => [entry.name, entry.amount]),
            [["三菱UFJ銀行", 1000]]
        )
    })

    it("aliasが1件も設定されていない場合はすべて未対応になる", () => {
        const result = matchZaimSnapshot(SNAPSHOT, [])

        assert.deepEqual(result.matched, [])
        assert.equal(result.unmatched.length, 7)
    })

    it("同一口座内の同名銘柄を出現順の接尾辞で個別に対応付ける", () => {
        const snapshot = snapshotOf(
            [{ name: "SBI証券", amount: 5000000 }],
            [
                { account: "SBI証券", name: "オルカン", amount: 3000000 },
                { account: "SBI証券", name: "オルカン", amount: 1200000 },
            ]
        )
        const result = matchZaimSnapshot(
            snapshot,
            aliasKeys("SBI証券/オルカン#1", "SBI証券/オルカン#2")
        )

        assert.deepEqual(
            result.matched.map((e) => [e.name, e.amount]),
            [
                ["SBI証券/オルカン#1", 3000000],
                ["SBI証券/オルカン#2", 1200000],
            ]
        )
        assert.deepEqual(result.unmatched, [])
    })

    it("出現順で一致した銘柄は口座単位・銘柄単位の合計に含めない", () => {
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "オルカン", amount: 3000000 },
                { account: "SBI証券", name: "オルカン", amount: 1200000 },
            ]
        )
        const result = matchZaimSnapshot(
            snapshot,
            aliasKeys("SBI証券/オルカン#1", "SBI証券/オルカン", "オルカン")
        )

        assert.deepEqual(
            result.matched.map((e) => [e.name, e.amount]),
            [["SBI証券/オルカン#1", 3000000]]
        )
        assert.deepEqual(result.unmatched, ["SBI証券/オルカン#2"])
    })

    it("同名行が1つだけなら接尾辞なしの表記で報告する", () => {
        const result = matchZaimSnapshot(SNAPSHOT, [])

        assert.ok(result.unmatched.includes("SBI証券/eMAXIS Slim 全世界株式"))
        assert.ok(!result.unmatched.some((name) => name.includes("#")))
    })

    it("同名行が複数ある場合は出現順つきの表記で報告する", () => {
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "オルカン", amount: 100 },
                { account: "SBI証券", name: "オルカン", amount: 200 },
            ]
        )
        const result = matchZaimSnapshot(snapshot, [])

        assert.deepEqual(result.unmatched, ["SBI証券/オルカン#1", "SBI証券/オルカン#2"])
    })
})

describe("resolveZaimEntries", () => {
    it("Zaim表示名が一致したカテゴリへ評価額を割り当てる", () => {
        const { entries, unmatched } = resolveZaimEntries(
            [
                { id: 1, name: "オルカン", valuationAlias: "SBI証券/eMAXIS Slim 全世界株式" },
                { id: 2, name: "未設定", valuationAlias: null },
            ],
            SNAPSHOT
        )

        assert.deepEqual(
            entries.map((e) => [e.categoryId, e.categoryName, e.amount]),
            [[1, "オルカン", 3000000]]
        )
        assert.ok(unmatched.includes("楽天証券/eMAXIS Slim 全世界株式"))
    })

    it("区切り文字で複数のZaim表示名を設定でき、複数一致した場合は合算する", () => {
        const { entries } = resolveZaimEntries(
            [
                {
                    id: 1,
                    name: "投資信託まとめ",
                    valuationAlias: "SBI証券/eMAXIS Slim 全世界株式|楽天証券/楽天VTI",
                },
            ],
            SNAPSHOT
        )

        assert.equal(entries.length, 1)
        assert.equal(entries[0].amount, 3300000)
        assert.deepEqual(entries[0].sources, [
            "SBI証券/eMAXIS Slim 全世界株式",
            "楽天証券/楽天VTI",
        ])
    })

    it("同じZaim表示名が複数カテゴリにある場合は先の1件だけへ割り当てる", () => {
        const { entries } = resolveZaimEntries(
            [
                { id: 1, name: "先", valuationAlias: "三菱UFJ銀行" },
                { id: 2, name: "後", valuationAlias: "三菱UFJ銀行" },
            ],
            SNAPSHOT
        )

        assert.deepEqual(
            entries.map((e) => e.categoryId),
            [1]
        )
    })
})

describe("resolveZaimEntries: 同名行の自動割り当て", () => {
    const DUP = snapshotOf(
        [{ name: "SBI証券", amount: 4200000 }],
        [
            { account: "SBI証券", name: "オルカン", amount: 3000000 },
            { account: "SBI証券", name: "オルカン", amount: 1200000 },
        ]
    )

    it("同じZaim表示名を2カテゴリに設定すると、表示順に1件ずつ割り当てる", () => {
        const { entries, unmatched } = resolveZaimEntries(
            [
                { id: 1, name: "旧NISA オルカン", valuationAlias: "SBI証券/オルカン" },
                { id: 2, name: "新NISA オルカン", valuationAlias: "SBI証券/オルカン" },
            ],
            DUP
        )

        assert.deepEqual(
            entries.map((e) => [e.categoryName, e.amount, e.sources[0]]),
            [
                ["旧NISA オルカン", 3000000, "SBI証券/オルカン#1"],
                ["新NISA オルカン", 1200000, "SBI証券/オルカン#2"],
            ]
        )
        assert.deepEqual(unmatched, [])
    })

    it("1カテゴリだけなら従来どおり同名行の合計になる", () => {
        const { entries } = resolveZaimEntries(
            [{ id: 1, name: "オルカン", valuationAlias: "SBI証券/オルカン" }],
            DUP
        )

        assert.deepEqual(
            entries.map((e) => [e.categoryName, e.amount]),
            [["オルカン", 4200000]]
        )
    })

    it("銘柄名だけの指定でも口座をまたいで表示順に割り当てる", () => {
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "オルカン", amount: 3000000 },
                { account: "確定拠出年金", name: "オルカン", amount: 500000 },
            ]
        )
        const { entries } = resolveZaimEntries(
            [
                { id: 1, name: "特定口座", valuationAlias: "オルカン" },
                { id: 2, name: "確定拠出年金", valuationAlias: "オルカン" },
            ],
            snapshot
        )

        assert.deepEqual(
            entries.map((e) => [e.categoryName, e.amount]),
            [
                ["特定口座", 3000000],
                ["確定拠出年金", 500000],
            ]
        )
    })

    it("行数よりカテゴリが多い場合は、どれを売ったか判別できないため全体を見送る（#1724）", () => {
        const { entries, needsReview, missing, unmatched } = resolveZaimEntries(
            [
                { id: 1, name: "A", valuationAlias: "SBI証券/オルカン" },
                { id: 2, name: "B", valuationAlias: "SBI証券/オルカン" },
                { id: 3, name: "C", valuationAlias: "SBI証券/オルカン" },
            ],
            DUP
        )

        assert.deepEqual(entries, [])
        assert.deepEqual(
            needsReview.map((g) => [g.name, g.categories.map((c) => c.categoryName), g.expectedRows, g.foundRows]),
            [["SBI証券/オルカン", ["A", "B", "C"], 3, 2]]
        )
        assert.deepEqual(missing, [])
        // 行はまとまりに割り当て済みとして扱い、「対応付かなかった」には出さない
        assert.deepEqual(unmatched, [])
    })

    it("同名行の片方を売って1行だけ残っても、先のカテゴリへ入れない（#1724）", () => {
        const sold = snapshotOf(
            [{ name: "SBI証券", amount: 300 }],
            [{ account: "SBI証券", name: "オルカン", amount: 300 }]
        )
        const { entries, needsReview, missing } = resolveZaimEntries(
            [
                { id: 1, name: "旧NISA", valuationAlias: "SBI証券/オルカン" },
                { id: 2, name: "新NISA", valuationAlias: "SBI証券/オルカン" },
            ],
            sold
        )

        assert.deepEqual(entries, [])
        assert.deepEqual(needsReview.map((g) => g.categories.map((c) => c.categoryId)), [[1, 2]])
        assert.deepEqual(missing, [])
    })

    it("#N で分けて指定した同名行の片方を売っても、#1 へ入れずに全体を見送る（#1724）", () => {
        const sold = snapshotOf(
            [{ name: "SBI証券", amount: 300 }],
            [{ account: "SBI証券", name: "オルカン", amount: 300 }]
        )
        const { entries, needsReview, missing } = resolveZaimEntries(
            [
                { id: 1, name: "旧NISA", valuationAlias: "SBI証券/オルカン#1" },
                { id: 2, name: "新NISA", valuationAlias: "SBI証券/オルカン#2" },
            ],
            sold
        )

        assert.deepEqual(entries, [])
        assert.deepEqual(
            needsReview.map((g) => [g.name, g.categories.map((c) => c.categoryId), g.expectedRows, g.foundRows]),
            [["SBI証券/オルカン", [1, 2], 2, 1]]
        )
        assert.deepEqual(missing, [])
    })

    it("分割できる行が無い場合は先の1カテゴリだけへ割り当てる", () => {
        const { entries } = resolveZaimEntries(
            [
                { id: 1, name: "先", valuationAlias: "SBI証券" },
                { id: 2, name: "後", valuationAlias: "SBI証券" },
            ],
            snapshotOf([{ name: "SBI証券", amount: 1000 }], [])
        )

        assert.deepEqual(
            entries.map((e) => [e.categoryName, e.amount]),
            [["先", 1000]]
        )
    })

    it("手動で指定した #N は引き続き優先される", () => {
        const { entries } = resolveZaimEntries(
            [
                { id: 1, name: "2行目を明示", valuationAlias: "SBI証券/オルカン#2" },
                { id: 2, name: "1行目を明示", valuationAlias: "SBI証券/オルカン#1" },
            ],
            DUP
        )

        // entries は行の出現順に並ぶため、カテゴリ名で引いて確認する
        const byName = new Map(entries.map((e) => [e.categoryName, e.amount]))
        assert.equal(byName.get("1行目を明示"), 3000000)
        assert.equal(byName.get("2行目を明示"), 1200000)
    })
})

describe("resolveZaimEntries: 反映元の最終更新", () => {
    const YESTERDAY = "2026-08-24T23:20:00+09:00"
    const TODAY = "2026-08-25T23:20:00+09:00"

    it("反映元が1件ならその行の最終更新をそのまま持つ", () => {
        const snapshot = snapshotOf([{ name: "三菱UFJ銀行", amount: 1000, lastUpdatedAt: TODAY }], [])
        const { entries } = resolveZaimEntries(
            [{ id: 1, name: "銀行", valuationAlias: "三菱UFJ銀行" }],
            snapshot
        )

        assert.equal(entries[0].lastUpdatedAt, TODAY)
    })

    it("合算した場合はいちばん古い最終更新を代表にする", () => {
        // 1件でも当日になっていなければ、合計そのものが当日の残高ではない。
        const snapshot = snapshotOf(
            [],
            [
                { account: "SBI証券", name: "オルカン", amount: 100, lastUpdatedAt: TODAY },
                { account: "楽天証券", name: "オルカン", amount: 200, lastUpdatedAt: YESTERDAY },
            ]
        )
        const { entries } = resolveZaimEntries(
            [{ id: 1, name: "オルカン", valuationAlias: "オルカン" }],
            snapshot
        )

        assert.equal(entries[0].amount, 300)
        assert.equal(entries[0].lastUpdatedAt, YESTERDAY)
    })

    it("連携していない行だけなら null（鮮度で除外しない）", () => {
        const snapshot = snapshotOf([{ name: "財布", amount: 6578 }], [])
        const { entries } = resolveZaimEntries(
            [{ id: 1, name: "現金", valuationAlias: "財布" }],
            snapshot
        )

        assert.equal(entries[0].lastUpdatedAt, null)
    })

    it("連携している行と手入力の行を合算したら、連携側の最終更新を採る", () => {
        const snapshot = snapshotOf(
            [
                { name: "財布", amount: 6578 },
                { name: "三菱UFJ銀行", amount: 1000, lastUpdatedAt: YESTERDAY },
            ],
            []
        )
        const { entries } = resolveZaimEntries(
            [{ id: 1, name: "現金と銀行", valuationAlias: "財布,三菱UFJ銀行" }],
            snapshot
        )

        assert.equal(entries[0].amount, 7578)
        assert.equal(entries[0].lastUpdatedAt, YESTERDAY)
    })
})

describe("toMatchKey", () => {
    it("DOM分割で混ざった空白・改行を除去する", () => {
        assert.equal(toMatchKey("楽天カー ド"), toMatchKey("楽天カード"))
        assert.equal(toMatchKey(" eMAXIS Slim\n 全世界株式 "), "eMAXISSlim全世界株式")
    })
})

describe("buildZaimAliasTargets", () => {
    const categories = [
        { id: 1, name: "旧NISA オルカン", valuationAlias: "SBI証券/オルカン" },
        { id: 2, name: "新NISA オルカン", valuationAlias: "SBI証券/オルカン" },
        { id: 3, name: "現金", valuationAlias: null },
    ]

    it("設定の並び順をそのまま保つ（同名行の割り当て順を画面の並びで決めるため）", () => {
        const targets = buildZaimAliasTargets(
            [
                { id: 2, valuationAlias: "SBI証券/オルカン", isValuationTarget: true },
                { id: 1, valuationAlias: "SBI証券/オルカン", isValuationTarget: true },
            ],
            categories
        )

        assert.deepEqual(
            targets.map((target) => target.id),
            [2, 1]
        )
    })

    it("名称はDB側から取り、編集中のZaim表示名だけを反映する", () => {
        const targets = buildZaimAliasTargets(
            [{ id: 1, valuationAlias: "楽天証券/オルカン", isValuationTarget: true }],
            categories
        )

        assert.deepEqual(targets, [
            { id: 1, name: "旧NISA オルカン", valuationAlias: "楽天証券/オルカン" },
        ])
    })

    it("対象外の項目とDBに無いIDは落とす", () => {
        const targets = buildZaimAliasTargets(
            [
                { id: 1, valuationAlias: "SBI証券/オルカン", isValuationTarget: false },
                { id: 999, valuationAlias: "何か", isValuationTarget: true },
                { id: 3, valuationAlias: null, isValuationTarget: true },
            ],
            categories
        )

        assert.deepEqual(
            targets.map((target) => target.id),
            [3]
        )
    })
})

describe("resolveZaimEntries: 取得元に見当たらないカテゴリ（#1724）", () => {
    const SNAPSHOT = snapshotOf(
        [
            { name: "SBI証券", amount: 500 },
            { name: "三井住友銀行", amount: 1000 },
        ],
        [{ account: "SBI証券", name: "オルカン", amount: 400 }]
    )

    it("表示名のどれもが取得元に無いカテゴリを返す", () => {
        const { missing } = resolveZaimEntries(
            [
                { id: 1, name: "オルカン", valuationAlias: "SBI証券/オルカン" },
                { id: 2, name: "トヨタ", valuationAlias: "SBI証券/トヨタ自動車" },
                { id: 3, name: "銀行", valuationAlias: "三井住友銀行" },
            ],
            SNAPSHOT
        )

        assert.deepEqual(
            missing.map((m) => [m.categoryId, m.categoryName]),
            [[2, "トヨタ"]]
        )
    })

    it("二重計上の防止で合計を使わなかった証券口座は、口座が残っているので見当たらないにしない", () => {
        const { entries, missing } = resolveZaimEntries(
            [
                { id: 1, name: "オルカン", valuationAlias: "SBI証券/オルカン" },
                { id: 2, name: "SBI証券の合計", valuationAlias: "SBI証券" },
            ],
            SNAPSHOT
        )

        assert.deepEqual(entries.map((e) => e.categoryId), [1])
        assert.deepEqual(missing, [])
    })

    it("表示名の無いカテゴリ・複数の表示名の一部が残っているカテゴリは対象外", () => {
        const { missing } = resolveZaimEntries(
            [
                { id: 1, name: "表示名なし", valuationAlias: null },
                { id: 2, name: "一部だけ残る", valuationAlias: "三井住友銀行, 解約した銀行" },
            ],
            SNAPSHOT
        )

        assert.deepEqual(missing, [])
    })

    it("残高か銘柄の一覧が丸ごと空の取得結果では判定しない", () => {
        const categories = [{ id: 1, name: "トヨタ", valuationAlias: "SBI証券/トヨタ自動車" }]

        assert.deepEqual(resolveZaimEntries(categories, snapshotOf([{ name: "銀行", amount: 1 }], [])).missing, [])
        assert.deepEqual(
            resolveZaimEntries(categories, snapshotOf([], [{ account: "SBI証券", name: "オルカン", amount: 1 }])).missing,
            []
        )
    })
})
