import { test } from "node:test"
import assert from "node:assert/strict"

import {
    NO_LABEL,
    buildAccountsSummary,
    buildCreditCardsSummary,
    buildInvestmentsSummary,
    buildSubscriptionBreakdown,
    sharePercent,
    type FinanceAccountInput,
} from "./finance-summary"
import type { Category, HistoryPoint } from "@/types/asset"

test("割合は小数1桁の%で、全体が0なら0", () => {
    assert.equal(sharePercent(1, 3), 33.3)
    assert.equal(sharePercent(2, 3), 66.7)
    assert.equal(sharePercent(5, 0), 0)
})

const account = (over: Partial<FinanceAccountInput>): FinanceAccountInput => ({
    id: 1,
    name: "銀行A",
    shortName: null,
    groupName: null,
    kind: "BANK",
    purpose: "LIVING",
    hidden: false,
    order: 0,
    balance: 0,
    holdings: null,
    pointAccrual: null,
    ...over,
})

test("口座: 非表示を除き、証券の口座は中身の評価額、それ以外は家計簿の残高で数える", () => {
    const result = buildAccountsSummary([
        account({ id: 1, balance: 120_000, order: 1 }),
        account({ id: 2, name: "隠し口座", hidden: true, balance: 999 }),
        account({
            id: 3,
            name: "証券B",
            kind: "SECURITIES",
            purpose: "INVESTMENT",
            balance: 500_000,
            order: 0,
            holdings: { total: 640_000, items: [{ categoryId: 9, name: "投信", value: 640_000, recordedOn: "2026-12-10" }] },
        }),
        account({ id: 4, name: "財布", kind: "CASH", purpose: null, balance: 3_000, order: 2, shortName: "現金" }),
    ])
    assert.deepEqual(
        result.accounts.map((a) => [a.id, a.name, a.purpose, a.amountJpy, a.valuationRecordedOn]),
        [
            [3, "証券B", "INVESTMENT", 640_000, "2026-12-10"],
            [1, "銀行A", "LIVING", 120_000, null],
            // 用途が未設定なら種類から決める（`suggestPurposeForKind`）。短い名前があればそれを出す
            [4, "現金", "LIVING", 3_000, null],
        ]
    )
    assert.deepEqual(result.byPurpose, [
        { purpose: "INVESTMENT", label: "投資", count: 1, totalJpy: 640_000 },
        { purpose: "LIVING", label: "生活資金", count: 2, totalJpy: 123_000 },
    ])
})

test("口座: 用途で絞れる", () => {
    const result = buildAccountsSummary(
        [account({ id: 1, purpose: "SAVINGS", balance: 10 }), account({ id: 2, purpose: "LIVING", balance: 20 })],
        "SAVINGS"
    )
    assert.deepEqual(result.accounts.map((a) => a.id), [1])
    assert.deepEqual(result.byPurpose.map((p) => p.purpose), ["SAVINGS"])
})

test("口座: ポイント口座は円の口座と合計に入れず、付与済みを足したptで返す", () => {
    const rows = [
        account({ id: 1, balance: 1_000 }),
        account({ id: 2, name: "ポイントA", kind: "POINT", purpose: null, balance: 300, pointAccrual: { granted: 45 } }),
        account({ id: 3, name: "隠しポイント", kind: "POINT", hidden: true, balance: 99 }),
    ]
    const result = buildAccountsSummary(rows)
    assert.deepEqual(result.accounts.map((a) => a.id), [1])
    assert.deepEqual(result.byPurpose, [{ purpose: "LIVING", label: "生活資金", count: 1, totalJpy: 1_000 }])
    assert.deepEqual(result.pointAccounts, [{ id: 2, name: "ポイントA", groupName: null, points: 345, unit: "point" }])
    assert.deepEqual(buildAccountsSummary(rows, "LIVING").pointAccounts, [])
})

test("投資: 非表示・現金扱いは「その他」の行に評価額と割合を出し、増減が無くても行を残す", () => {
    const categories: Category[] = [
        { id: 1, name: "株式", currentValue: 300_000, costBasis: 200_000, purpose: "INVESTMENT" },
        { id: 2, name: "非表示", currentValue: 60_000, costBasis: 60_000, hidden: true, purpose: "INVESTMENT" },
        { id: 3, name: "待機資金", currentValue: 40_000, costBasis: 40_000, isCash: true, purpose: "INVESTMENT" },
    ]
    const point = (date: string): HistoryPoint => ({
        date,
        totalAssets: 400_000,
        totalCost: 300_000,
        category_1: 300_000,
        category_cost_1: 200_000,
        category_2: 60_000,
        category_cost_2: 60_000,
        category_3: 40_000,
        category_cost_3: 40_000,
    })
    const result = buildInvestmentsSummary(categories, [point("2026-12-09"), point("2026-12-10")])
    assert.deepEqual(
        result.categories.map((c) => [c.id, c.valueJpy, c.sharePercent]),
        [
            [1, 300_000, 75],
            [null, 100_000, 25],
        ]
    )
    assert.deepEqual(result.categories[1].changes, { sincePreviousRecordJpy: 0, sevenDaysJpy: null, thirtyDaysJpy: null })
})

test("投資: 投資用途のトップレベルだけで評価額・損益を出し、増減は画面と同じ基準日で比べる", () => {
    const categories: Category[] = [
        { id: 1, name: "株式", currentValue: 300_000, costBasis: 200_000, purpose: "INVESTMENT" },
        { id: 2, name: "債券", currentValue: 100_000, costBasis: 100_000, purpose: "INVESTMENT" },
        { id: 3, name: "子", currentValue: 50_000, costBasis: 40_000, parentId: 1, purpose: "INVESTMENT" },
        { id: 4, name: "生活口座", currentValue: 80_000, costBasis: 80_000, purpose: "LIVING" },
    ]
    const point = (date: string, a1: number, a2: number): HistoryPoint => ({
        date,
        totalAssets: a1 + a2,
        totalCost: 300_000,
        category_1: a1,
        category_cost_1: 200_000,
        category_2: a2,
        category_cost_2: 100_000,
    })
    const history = [point("2026-11-01", 250_000, 100_000), point("2026-12-08", 290_000, 100_000), point("2026-12-10", 300_000, 100_000)]
    const result = buildInvestmentsSummary(categories, history)
    assert.equal(result.asOf, "2026-12-10")
    assert.equal(result.totalValueJpy, 400_000)
    assert.equal(result.totalCostJpy, 300_000)
    assert.equal(result.profitJpy, 100_000)
    assert.equal(result.profitRatePercent, 33.3)
    // 前日の記録が無いので直前の記録（12/08）と比べる。7日前・30日前は 11/01 の記録
    assert.deepEqual(result.changes, { sincePreviousRecordJpy: 10_000, sevenDaysJpy: 50_000, thirtyDaysJpy: 50_000 })
    const stock = result.categories.find((c) => c.id === 1)
    assert.equal(stock?.valueJpy, 300_000)
    assert.equal(stock?.sharePercent, 75)
    assert.deepEqual(stock?.changes, { sincePreviousRecordJpy: 10_000, sevenDaysJpy: 50_000, thirtyDaysJpy: 50_000 })
})

test("投資: 記録が無ければ増減は null", () => {
    const result = buildInvestmentsSummary([], [])
    assert.equal(result.asOf, null)
    assert.deepEqual(result.changes, { sincePreviousRecordJpy: null, sevenDaysJpy: null, thirtyDaysJpy: null })
})

test("定期払い: 解約済みを除き、支払い方法・ラベル・契約ごとの月額と割合を出す", () => {
    const result = buildSubscriptionBreakdown(
        [
            { name: "動画", status: "AUTO_RENEWING", paymentMethodName: "カードA", monthlyAmountJpy: 1_500, labels: [{ name: "娯楽" }] },
            { name: "音楽", status: "SCHEDULED_TO_END", paymentMethodName: "カードA", monthlyAmountJpy: 1_000, labels: [{ name: "娯楽" }, { name: "家族" }] },
            { name: "保険", status: "AUTO_RENEWING", paymentMethodName: "口座振替", monthlyAmountJpy: 2_500, labels: [] },
            { name: "旧契約", status: "ENDED", paymentMethodName: "カードA", monthlyAmountJpy: 9_999, labels: [] },
            { name: "海外", status: "AUTO_RENEWING", paymentMethodName: "カードB", monthlyAmountJpy: null, labels: [] },
        ],
        2
    )
    assert.equal(result.monthlyTotalJpy, 5_000)
    assert.equal(result.activeCount, 4)
    assert.deepEqual(result.byPaymentMethod, [
        { name: "カードA", count: 2, monthlyJpy: 2_500, sharePercent: 50 },
        { name: "口座振替", count: 1, monthlyJpy: 2_500, sharePercent: 50 },
    ])
    assert.deepEqual(result.byLabel, [
        // 同額なら名前順
        { name: NO_LABEL, count: 1, monthlyJpy: 2_500, sharePercent: 50 },
        { name: "娯楽", count: 2, monthlyJpy: 2_500, sharePercent: 50 },
        { name: "家族", count: 1, monthlyJpy: 1_000, sharePercent: 20 },
    ])
    assert.deepEqual(result.top.map((t) => [t.name, t.sharePercent]), [
        ["保険", 50],
        ["動画", 30],
    ])
    assert.deepEqual(result.unconvertedNames, ["海外"])
})

test("カード: 還元率と利用額の割合。口座を共有するカードの利用額は合計に二重に数えない", () => {
    const result = buildCreditCardsSummary(
        [
            { id: 1, name: "カードA", numberTail4: "1111", rewardRateBp: 100, accountId: 10 },
            { id: 2, name: "カードA家族", numberTail4: "2222", rewardRateBp: 100, accountId: 10 },
            { id: 3, name: "カードB", numberTail4: "3333", rewardRateBp: 50, accountId: 20 },
            { id: 4, name: "カードC", numberTail4: "4444", rewardRateBp: null, accountId: null },
        ],
        new Map([
            [10, "A"],
            [20, "B"],
        ]),
        new Map([
            [10, 30_000],
            [20, 10_000],
        ]),
        { from: "2026-11-13", to: "2026-12-12" }
    )
    assert.equal(result.totalSpendingJpy, 40_000)
    assert.deepEqual(
        result.cards.map((c) => [c.id, c.rewardRatePercent, c.spendingJpy, c.sharePercent, c.sharedAccount, c.estimatedRewardJpy]),
        [
            [1, 1, 30_000, 75, true, 300],
            [2, 1, 30_000, 75, true, 300],
            [3, 0.5, 10_000, 25, false, 50],
            [4, null, null, null, false, null],
        ]
    )
    // (30000×1% + 10000×0.5%) / 40000 = 0.875%
    assert.equal(result.weightedRewardRatePercent, 0.88)
})
