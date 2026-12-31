import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { externalSourceLabel, externalSourceLabels, isExternalBalanceStale, explainUnmatchedBalances,
    matchExternalBalances, parseReconcileMode, pickSavedBalances, planExternalReconciliation, unreadExternalSources, unreadSourceLabel } from "./ledger-external-balance"

const card = { id: 1, name: "三井住友カード", hasStatementFeed: true }
const bank = { id: 2, name: "住信SBIネット銀行", hasStatementFeed: true }
const cash = { id: 3, name: "財布", hasStatementFeed: false }

describe("matchExternalBalances", () => {
    it("旧口座の名前は候補にせず、口座名と同じでも除く（#2104）", () => {
        const result = matchExternalBalances(
            [{ id: 1, name: "旧カード", hasStatementFeed: true }],
            [
                { externalName: "旧カード", accountId: 1, retired: true },
                { externalName: "新カード", accountId: 1 },
            ],
            [
                { name: "旧カード", amount: 0, lastUpdatedAt: null },
                { name: "新カード", amount: -3000, lastUpdatedAt: null },
            ]
        )
        assert.equal(result.get(1)?.amount, -3000)
    })

    it("口座名の対応で対応付けたZaimの口座名の残高を使う", () => {
        const result = matchExternalBalances(
            [card],
            [{ externalName: "三井住友カード VISA", accountId: 1 }],
            [{ name: "三井住友カード VISA", amount: -184591, lastUpdatedAt: "2026-11-06T02:00:00Z" }]
        )
        assert.deepEqual(result.get(1), { accountId: 1, zaimName: "三井住友カード VISA", amount: -184591, lastUpdatedAt: "2026-11-06T02:00:00Z" })
    })

    it("対応が無くても、口座の名前が同じなら使う", () => {
        const result = matchExternalBalances([bank], [], [{ name: "住信SBIネット銀行", amount: 120000, lastUpdatedAt: null }])
        assert.equal(result.get(2)?.amount, 120000)
    })

    it("明細が届かない口座には使わない", () => {
        const result = matchExternalBalances([cash], [{ externalName: "財布", accountId: 3 }], [{ name: "財布", amount: 5000, lastUpdatedAt: null }])
        assert.equal(result.size, 0)
    })

    it("候補の残高が2つ以上あれば決められないので使わない", () => {
        const result = matchExternalBalances(
            [card],
            [{ externalName: "VISA", accountId: 1 }],
            [
                { name: "三井住友カード", amount: -1, lastUpdatedAt: null },
                { name: "VISA", amount: -2, lastUpdatedAt: null },
            ]
        )
        assert.equal(result.size, 0)
    })

    it("1つの残高が2つの口座の候補になったら、どちらにも使わない", () => {
        const result = matchExternalBalances(
            [card, bank],
            [
                { externalName: "共通", accountId: 1 },
                { externalName: "共通", accountId: 2 },
            ],
            [{ name: "共通", amount: 100, lastUpdatedAt: null }]
        )
        assert.equal(result.size, 0)
    })

    it("ほかの口座へ対応付けた名前は候補にしない", () => {
        const result = matchExternalBalances(
            [card, bank],
            [{ externalName: "三井住友カード VISA", accountId: 1 }],
            [{ name: "三井住友カード VISA", amount: -10, lastUpdatedAt: null }]
        )
        assert.equal(result.has(2), false)
        assert.equal(result.get(1)?.amount, -10)
    })
})

describe("unreadExternalSources", () => {
    const ok = { fetchedAt: "2026-01-01T00:00:00Z", warning: null }

    it("Zaimだけの失敗は、MEの口座には出さない", () => {
        const unread = unreadExternalSources({ error: "理由", zaimOnly: true, mf: ok })
        assert.deepEqual(unread, ["Zaim"])
        assert.equal(unreadSourceLabel(["mf"], unread), null)
        assert.equal(unreadSourceLabel(["mf", null], unread), "Zaim")
    })

    it("MEの読み取り失敗はMEの口座に出す。遅れの警告だけなら出さない", () => {
        const failed = unreadExternalSources({ error: null, zaimOnly: false, mf: { fetchedAt: null, warning: "理由" } })
        assert.equal(unreadSourceLabel(["mf"], failed), "ME")
        assert.deepEqual(unreadExternalSources({ error: null, zaimOnly: false, mf: { ...ok, warning: "遅れ" } }), [])
    })

    it("読み込み全体の失敗は両方", () => {
        assert.deepEqual(unreadExternalSources({ error: "理由", zaimOnly: false, mf: null }), ["Zaim", "ME"])
    })
})

describe("externalSourceLabel", () => {
    it("MEへ切り替えた口座の残高だけMEと呼ぶ", () => {
        assert.equal(externalSourceLabel("mf"), "ME")
        assert.equal(externalSourceLabel(undefined), "Zaim")
    })

    it("複数の口座は取り込み元を重ねずに並べる", () => {
        assert.equal(externalSourceLabels(["mf", undefined, "mf"]), "Zaim・ME")
        assert.equal(externalSourceLabels(["mf"]), "ME")
        assert.equal(externalSourceLabels([]), "Zaim")
    })
})

describe("isExternalBalanceStale", () => {
    const now = new Date("2026-11-06T12:00:00Z")
    it("3日以上前は古い", () => {
        assert.equal(isExternalBalanceStale("2026-11-03T12:00:00Z", now), true)
        assert.equal(isExternalBalanceStale("2026-11-04T12:00:00Z", now), false)
    })
    it("時刻が無い・読めないものは古いとしない", () => {
        assert.equal(isExternalBalanceStale(null, now), false)
        assert.equal(isExternalBalanceStale("x", now), false)
    })
})

describe("planExternalReconciliation", () => {
    const accounts = [
        { id: 1, name: "VNEO 代表口座", kind: "BANK", purpose: "LIVING", balance: 146662, openingBalance: 0, openingDate: "2024-04-01" },
        { id: 2, name: "三井住友カード", kind: "CARD", purpose: null, balance: 238991, openingBalance: -10000, openingDate: "2024-04-01" },
        { id: 3, name: "財布", kind: "CASH", purpose: null, balance: -11979, openingBalance: 0, openingDate: null },
        { id: 4, name: "ICOCA", kind: "EMONEY", purpose: null, balance: 5008, openingBalance: 0, openingDate: "2024-04-01" },
    ]

    it("Zaimの残高と差がある口座だけを、差と、差を足した初期残高とともに返す", () => {
        const external = new Map([
            [1, { amount: 302675 }],
            [2, { amount: -184761 }],
            [4, { amount: 5008 }],
        ])
        assert.deepEqual(planExternalReconciliation(accounts, external), [
            {
                accountId: 1, name: "VNEO 代表口座", current: 146662, target: 302675, diff: 156013,
                openingBalance: 0, openingDate: "2024-04-01", newOpeningBalance: 156013,
            },
            {
                accountId: 2, name: "三井住友カード", current: 238991, target: -184761, diff: -423752,
                openingBalance: -10000, openingDate: "2024-04-01", newOpeningBalance: -433752,
            },
        ])
    })

    it("Zaimの残高が無い口座（現金など）は含めない", () => {
        assert.deepEqual(planExternalReconciliation(accounts, new Map()), [])
    })

    it("証券口座・用途が投資の口座は、差があっても含めない（#970）", () => {
        const invest = [
            { id: 5, name: "SBI 証券", kind: "SECURITIES", purpose: null, balance: 0, openingBalance: 0, openingDate: null },
            { id: 6, name: "確定拠出年金", kind: "OTHER", purpose: "INVESTMENT", balance: 0, openingBalance: 0, openingDate: null },
        ]
        const external = new Map([
            [5, { amount: 2870000 }],
            [6, { amount: 1200000 }],
        ])
        assert.deepEqual(planExternalReconciliation(invest, external), [])
    })
})

describe("parseReconcileMode", () => {
    it("既定は初期残高へ足す", () => {
        assert.equal(parseReconcileMode(undefined), "opening")
        assert.equal(parseReconcileMode("x"), "opening")
        assert.equal(parseReconcileMode("adjustment"), "adjustment")
    })
})

it("残高の取得元が「取らない」の口座は使わず、指定した口座は明細が届かなくても使う（#2193）", () => {
    const balances = [{ name: "架空ローン", amount: -1000, lastUpdatedAt: null }]
    const loan = { id: 1, name: "架空ローン", hasStatementFeed: false }
    assert.equal(matchExternalBalances([loan], [], balances).size, 0)
    assert.equal(matchExternalBalances([{ ...loan, balanceProvider: "mf" }], [], balances).get(1)?.amount, -1000)
    assert.equal(matchExternalBalances([{ ...loan, hasStatementFeed: true, balanceProvider: "none" }], [], balances).size, 0)
})

it("残高を使えない理由を返す（同じ残高・契約全体だけ・名前なし。#2193）", () => {
    const card = (id: number, name: string) => ({ id, name, hasStatementFeed: true })
    const total = { name: "架空カード会社", amount: -3000, lastUpdatedAt: null }
    const shared = explainUnmatchedBalances(
        [card(1, "A"), card(2, "B")],
        [{ externalName: "架空カード会社", accountId: 1 }, { externalName: "架空カード会社", accountId: 2 }],
        [total]
    )
    assert.match(shared.get(1) ?? "", /「B」と同じ残高/)
    // 内訳に対応付けたが、残高は合計しか無い（内訳に分けるので合計は候補から外れている）
    const split = explainUnmatchedBalances([card(1, "A")], [{ externalName: "架空カード会社／一般", accountId: 1 }], [], [total])
    assert.match(split.get(1) ?? "", /契約全体/)
    assert.match(explainUnmatchedBalances([card(1, "A")], [], [], [total]).get(1) ?? "", /当たる名前がありません/)
    const parted = explainUnmatchedBalances([card(1, "A")], [{ externalName: "架空カード会社", accountId: 1 }], [], [total])
    assert.match(parted.get(1) ?? "", /内訳を別の口座にも/)
    assert.equal(explainUnmatchedBalances([card(1, "架空カード会社")], [], [total], [total]).size, 0)
})

describe("pickSavedBalances", () => {
    it("保存した残高は、今回読めなかった明細が届く口座だけに出す（#2194）", () => {
        const fetchedAt = new Date("2026-01-05T01:30:00Z")
        const row = (accountId: number, sourceUpdatedAt: Date | null) => ({ accountId, provider: "zaim", amount: 1000, sourceUpdatedAt, fetchedAt })
        const account = (id: number, hasStatementFeed: boolean) => ({ id, hasStatementFeed, importProvider: null, importSwitchDate: null })
        const result = pickSavedBalances(
            [account(1, true), account(2, true), account(3, false), account(4, true)],
            [{ accountId: 2 }],
            [row(1, new Date("2026-01-04T00:00:00Z")), row(2, null), row(3, null), row(4, null)],
            "2026-01-05"
        )
        assert.deepEqual(result, [
            { accountId: 1, provider: "zaim", amount: 1000, asOf: "2026-01-04T00:00:00.000Z" },
            { accountId: 4, provider: "zaim", amount: 1000, asOf: "2026-01-05T01:30:00.000Z" },
        ])
    })

    it("前の取得元で保存した残高は出さない（#2208）", () => {
        const row = (accountId: number, provider: string) => ({ accountId, provider, amount: 1000, sourceUpdatedAt: null, fetchedAt: new Date("2026-01-05T01:30:00Z") })
        const account = (id: number, balanceProvider: string | null, importProvider: string | null = null, importSwitchDate: string | null = null) => ({
            id,
            hasStatementFeed: true,
            balanceProvider,
            importProvider,
            importSwitchDate,
        })
        const result = pickSavedBalances(
            [account(1, "mf"), account(2, null, "mf", "2026-01-01"), account(3, null, "mf", "2026-02-01"), account(4, "none")],
            [],
            [row(1, "zaim"), row(2, "zaim"), row(3, "zaim"), row(4, "zaim")],
            "2026-01-05"
        )
        assert.deepEqual(result.map((b) => b.accountId), [3])
    })
})
