import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_LIFE_PLAN, formatManYen, manToYen, normalizeLifePlan, simulateLifePlan, yenToManInput, type LifePlanData } from "./life-plan"

const plan = (overrides: Partial<LifePlanData>): LifePlanData => ({ ...DEFAULT_LIFE_PLAN, returnRate: 0, inflationRate: 0, ...overrides })

test("normalizeLifePlan: 壊れた値は既定値に倒す", () => {
    assert.deepEqual(normalizeLifePlan(null), DEFAULT_LIFE_PLAN)
    assert.deepEqual(normalizeLifePlan("x"), DEFAULT_LIFE_PLAN)
    const p = normalizeLifePlan({ endAge: 300, returnRate: "abc", inflationRate: 99, currentAssets: "" })
    assert.equal(p.endAge, 120)
    assert.equal(p.returnRate, DEFAULT_LIFE_PLAN.returnRate)
    assert.equal(p.inflationRate, 20)
    assert.equal(p.currentAssets, null)
})

test("normalizeLifePlan: 名前の無い行を落とし、年齢の逆転を直し、id の重複を解く", () => {
    const p = normalizeLifePlan({
        incomes: [
            { id: "a", name: " 給与 ", amount: 5_000_000.4, fromAge: 60, toAge: 35 },
            { id: "a", name: "年金", amount: -1, fromAge: 65, toAge: 95 },
            { name: "", amount: 1 },
        ],
        events: [{ name: "退職金", age: 60, amount: 15_000_000 }, { name: "車", age: 42, amount: -3_000_000 }],
    })
    assert.deepEqual(p.incomes, [
        { id: "a", name: "給与", amount: 5_000_000, fromAge: 35, toAge: 60 },
        { id: "a-2", name: "年金", amount: 0, fromAge: 65, toAge: 95 },
    ])
    assert.deepEqual(
        p.events.map((e) => [e.id, e.amount]),
        [["e1", 15_000_000], ["e2", -3_000_000]]
    )
})

test("simulateLifePlan: 収入・支出・イベントを年ごとに積み上げる", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: 37,
        currentYear: 2025,
        fallbackAssets: 999,
        plan: plan({
            endAge: 38,
            currentAssets: 1_000_000,
            incomes: [{ id: "i", name: "給与", amount: 500_000, fromAge: 35, toAge: 36 }],
            expenses: [{ id: "x", name: "生活費", amount: 300_000, fromAge: 0, toAge: 120 }],
            events: [
                { id: "e1", name: "退職金", age: 37, amount: 2_000_000 },
                { id: "e2", name: "車", age: 37, amount: -500_000 },
            ],
        }),
    })
    assert.equal(sim.startAge, 35)
    assert.deepEqual(
        sim.rows.map((r) => [r.year, r.age, r.income, r.expense, r.balance]),
        [
            [2025, 35, 500_000, 300_000, 1_200_000],
            [2026, 36, 500_000, 300_000, 1_400_000],
            [2027, 37, 2_000_000, 800_000, 2_600_000],
            [2028, 38, 0, 300_000, 2_300_000],
        ]
    )
    assert.deepEqual(sim.rows[2].events, ["退職金", "車"])
    assert.equal(sim.atRetirement?.age, 37)
    assert.equal(sim.peak?.age, 37)
    assert.equal(sim.last?.age, 38)
    assert.equal(sim.depletion, null)
})

test("simulateLifePlan: 運用益はプラスの残高にだけ付き、物価上昇は支出にだけ掛かる", () => {
    const sim = simulateLifePlan({
        birthYear: 2000,
        retirementAge: null,
        currentYear: 2030,
        fallbackAssets: null,
        plan: plan({
            endAge: 32,
            currentAssets: 100_000,
            returnRate: 10,
            inflationRate: 10,
            incomes: [{ id: "i", name: "収入", amount: 100_000, fromAge: 30, toAge: 32 }],
            expenses: [{ id: "x", name: "支出", amount: 200_000, fromAge: 30, toAge: 32 }],
        }),
    })
    // 30歳: 100000 + 10000 + 100000 − 200000 = 10000
    // 31歳: 10000 + 1000 + 100000 − 220000 = −109000（尽きる）
    // 32歳: マイナスには運用益を付けない。−109000 + 100000 − 242000 = −251000
    assert.deepEqual(
        sim.rows.map((r) => [r.age, r.gain, r.expense, r.balance]),
        [
            [30, 10_000, 200_000, 10_000],
            [31, 1_000, 220_000, -109_000],
            [32, 0, 242_000, -251_000],
        ]
    )
    assert.equal(sim.depletion?.age, 31)
    assert.equal(sim.atRetirement, null)
})

test("simulateLifePlan: 現在の資産が未入力なら実績を使う", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: 60,
        currentYear: 2025,
        fallbackAssets: 5_000_000,
        plan: plan({ endAge: 35 }),
    })
    assert.equal(sim.rows[0].balance, 5_000_000)
    assert.equal(sim.atRetirement, null)
})

test("simulateLifePlan: 最終年齢を過ぎていれば行が無い", () => {
    const sim = simulateLifePlan({ birthYear: 1900, retirementAge: 60, currentYear: 2025, fallbackAssets: 0, plan: plan({ endAge: 95 }) })
    assert.equal(sim.rows.length, 0)
    assert.equal(sim.peak, null)
    assert.equal(sim.last, null)
})

test("formatManYen・manToYen・yenToManInput", () => {
    assert.equal(formatManYen(12_345_678), "1,235万円")
    assert.equal(formatManYen(-3_000_000), "−300万円")
    assert.equal(formatManYen(171_770_000), "1億7,177万円")
    assert.equal(formatManYen(200_000_000), "2億円")
    assert.equal(formatManYen(-123_456_789), "−1億2,346万円")
    assert.equal(manToYen("1,234.5"), 12_345_000)
    assert.equal(manToYen("abc"), null)
    assert.equal(yenToManInput(12_345_000), "1234.5")
    assert.equal(yenToManInput(null), "")
})
