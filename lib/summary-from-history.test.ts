import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { HistoryPoint } from "@/types/asset"
import {
    availableProfitPeriods,
    buildCategoryProfitRows,
    computeCategoryProfitChanges,
    computePortfolioPerformanceFromHistory,
} from "./summary-from-history"
import { computeHistoryPoints, type HistoryAssetRecord, type HistoryCategory } from "./history-compute"

function point(date: string, totalAssets: number, totalCost: number, totalRealizedGain = 0): HistoryPoint {
    return { date, totalAssets, totalCost, totalRealizedGain, timestamp: new Date(`${date}T00:00:00+09:00`).getTime() }
}

describe("computePortfolioPerformanceFromHistory", () => {
    it("売却で含み損益が実現益へ移っただけでは損益額推移を変動させない", () => {
        // 前日: 評価額1200・取得額1000（含み益200）、実現益0
        // 当日: 売却により評価額・取得額とも0（現金化）、実現益200
        //   → 含み益200が実現益200へ移っただけで、実質的な損益は変化していない
        const history = [
            point("2026-07-10", 1200, 1000, 0),
            point("2026-07-11", 0, 0, 200),
        ]
        const { dailyChange } = computePortfolioPerformanceFromHistory(history)
        assert.equal(dailyChange, 0)
    })

    it("実際の含み益・実現益の変化は推移に反映される", () => {
        const history = [
            point("2026-07-10", 1200, 1000, 0),
            point("2026-07-11", 1300, 1000, 0),
        ]
        const { dailyChange } = computePortfolioPerformanceFromHistory(history)
        assert.equal(dailyChange, 100)
    })
})

describe("weeklyChange（7日前比）", () => {
    it("7日前以前で最も新しい記録との損益差を出す", () => {
        const history = [
            point("2026-07-01", 1000, 1000),
            point("2026-07-04", 1100, 1000), // 7日前（07-11 - 7）
            point("2026-07-08", 1150, 1000),
            point("2026-07-11", 1300, 1000),
        ]
        const { weeklyChange } = computePortfolioPerformanceFromHistory(history)
        assert.equal(weeklyChange, 200)
    })

    it("記録が土日で空いていても、7日前以前の直近の記録と比べる", () => {
        const history = [
            point("2026-07-02", 1000, 1000),
            point("2026-07-10", 1500, 1000),
            point("2026-07-11", 1600, 1000),
        ]
        const { weeklyChange } = computePortfolioPerformanceFromHistory(history)
        assert.equal(weeklyChange, 600)
    })

    it("7日前以前の記録が無ければ0", () => {
        const history = [
            point("2026-07-09", 1000, 1000),
            point("2026-07-11", 1300, 1000),
        ]
        const { weeklyChange } = computePortfolioPerformanceFromHistory(history)
        assert.equal(weeklyChange, 0)
    })
})

const jst = (dayKey: string) => new Date(`${dayKey}T12:00:00+09:00`)
const cat = (id: number, overrides: Partial<HistoryCategory> = {}): HistoryCategory => ({
    id,
    name: `cat-${id}`,
    isLiability: false,
    isCash: false,
    parentId: null,
    tags: [],
    transactions: [],
    ...overrides,
})

/**
 * アセット別の損益増減（#1879）。全体の損益額推移と同じ基準日で、アセットごとの損益額の差を出す。
 * 負債以外のアセットを足すと全体の値に一致すること（一覧の「合計」行が全体と食い違わないこと）を確かめる。
 */
describe("computeCategoryProfitChanges（アセット別の損益増減）", () => {
    const categories: HistoryCategory[] = [
        // 保有中。期間中に入金があるが、入金ぶんは損益の増減に入らない
        cat(1, {
            transactions: [
                { transactedAt: jst("2026-10-01"), amount: 1000, type: "DEPOSIT", realizedGain: null },
                { transactedAt: jst("2026-10-30"), amount: 500, type: "DEPOSIT", realizedGain: null },
            ],
        }),
        // 期間中に実現益80で全部売った（現在の評価額は0）
        cat(2, {
            transactions: [
                { transactedAt: jst("2026-10-01"), amount: 2000, type: "DEPOSIT", realizedGain: null },
                { transactedAt: jst("2026-11-05"), amount: 2000, type: "WITHDRAW", realizedGain: 80 },
            ],
        }),
        // 現金扱い
        cat(3, { isCash: true }),
        // 負債。全体の損益に入らないので一覧にも出さない
        cat(4, { isLiability: true }),
    ]
    const records: HistoryAssetRecord[] = [
        { categoryId: 1, currentValue: 1000, recordedAt: jst("2026-10-01") },
        { categoryId: 2, currentValue: 2000, recordedAt: jst("2026-10-01") },
        { categoryId: 3, currentValue: 300, recordedAt: jst("2026-10-01") },
        { categoryId: 4, currentValue: -5000, recordedAt: jst("2026-10-01") },
        { categoryId: 2, currentValue: 2020, recordedAt: jst("2026-10-20") },
        { categoryId: 1, currentValue: 1600, recordedAt: jst("2026-10-30") },
        { categoryId: 2, currentValue: 0, recordedAt: jst("2026-11-05") },
        { categoryId: 1, currentValue: 1650, recordedAt: jst("2026-11-05") },
        { categoryId: 1, currentValue: 1700, recordedAt: jst("2026-11-10") },
        { categoryId: 3, currentValue: 400, recordedAt: jst("2026-11-10") },
        { categoryId: 1, currentValue: 1720, recordedAt: jst("2026-11-11") },
    ]
    const history = computeHistoryPoints(records, categories)
    const ids = [1, 2, 3, 4]
    const changes = computeCategoryProfitChanges(history, ids)
    const total = computePortfolioPerformanceFromHistory(history)

    it("入出金を除いた損益額の差を、全体と同じ基準日で出す", () => {
        // 最新 11-11: 1720 - 1500 = 220。1日前 11-10: 200。7日前(11-04以前の最新=10-30): 1600-1500=100。30日前(10-12以前=10-01): 0
        assert.deepEqual(changes.get(1), { dailyChange: 20, weeklyChange: 120, monthlyChange: 220 })
        // 売り切ったアセットは最新の損益が実現益80。7日前(10-30)は 2020-2000=20、30日前(10-01)は0
        assert.deepEqual(changes.get(2), { dailyChange: 0, weeklyChange: 60, monthlyChange: 80 })
    })

    it("負債以外のアセットを足すと全体の損益額推移に一致する", () => {
        const sum = (key: "dailyChange" | "weeklyChange" | "monthlyChange") =>
            [1, 2, 3].reduce((acc, id) => acc + (changes.get(id)?.[key] ?? 0), 0)
        assert.equal(sum("dailyChange"), total.dailyChange)
        assert.equal(sum("weeklyChange"), total.weeklyChange)
        assert.equal(sum("monthlyChange"), total.monthlyChange)
    })

    it("一覧の行は、売り切ったアセットを残し、負債を外し、現金扱いを「その他」にまとめる", () => {
        const rows = buildCategoryProfitRows(
            [
                { id: 1, name: "A", currentValue: 1720 },
                { id: 2, name: "B", currentValue: 0 },
                { id: 3, name: "現金", currentValue: 400, isCash: true },
                { id: 4, name: "借入", currentValue: -5000, isLiability: true },
            ],
            changes,
        )
        // 現金扱いは原価＝評価額なので増減が0になり、「その他」の行は出ない
        assert.deepEqual(rows.map((r) => r.id), [1, 2])
        const sum = (key: "dailyChange" | "weeklyChange" | "monthlyChange") =>
            rows.reduce((acc, r) => acc + (r[key] ?? 0), 0)
        assert.equal(sum("dailyChange"), total.dailyChange)
        assert.equal(sum("weeklyChange"), total.weeklyChange)
        assert.equal(sum("monthlyChange"), total.monthlyChange)
    })
})

describe("buildCategoryProfitRows", () => {
    const changes = new Map([
        [1, { dailyChange: 10, weeklyChange: 20, monthlyChange: 30 }],
        [2, { dailyChange: 0, weeklyChange: 0, monthlyChange: 0 }],
        [3, { dailyChange: 5, weeklyChange: null, monthlyChange: null }],
        [4, { dailyChange: -2, weeklyChange: 1, monthlyChange: null }],
    ])

    it("評価額0で増減もすべて0のアセットは出さない。非表示は「その他」に足し合わせる", () => {
        const rows = buildCategoryProfitRows(
            [
                { id: 1, name: "A", currentValue: 100 },
                { id: 2, name: "売却済み", currentValue: 0 },
                { id: 3, name: "非表示", currentValue: 50, hidden: true },
                { id: 4, name: "現金", currentValue: 70, isCash: true },
            ],
            changes,
        )
        assert.deepEqual(rows.map((r) => r.id), [1, null])
        assert.deepEqual(
            { d: rows[1].dailyChange, w: rows[1].weeklyChange, m: rows[1].monthlyChange },
            { d: 3, w: 1, m: null },
        )
    })
})

describe("比べる記録が無い期間", () => {
    it("30日前の記録が無ければ、アセット別は null・availableProfitPeriods は false", () => {
        const history = [
            { date: "2026-11-01", totalAssets: 100, totalCost: 100, category_1: 100, category_cost_1: 100 },
            { date: "2026-11-10", totalAssets: 150, totalCost: 100, category_1: 150, category_cost_1: 100 },
        ]
        assert.deepEqual(computeCategoryProfitChanges(history, [1]).get(1), {
            dailyChange: 50,
            weeklyChange: 50,
            monthlyChange: null,
        })
        assert.deepEqual(availableProfitPeriods(history), { daily: true, weekly: true, monthly: false })
    })

    it("履歴が無ければすべて null", () => {
        assert.deepEqual(computeCategoryProfitChanges([], [1]).get(1), {
            dailyChange: null,
            weeklyChange: null,
            monthlyChange: null,
        })
    })
})
