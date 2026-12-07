import { test } from "node:test"
import assert from "node:assert/strict"
import {
    aggregateLedgerActuals,
    annualLoanPayment,
    childCostAt,
    childStageAt,
    DEFAULT_LIFE_PLAN,
    currentYearOtherIncome,
    firstYearBreakdown,
    forecastCurrentSalary,
    formatManYen,
    lifePlanCsv,
    lifePlanChartPoints,
    mergePastActuals,
    confirmPastYear,
    setPastValue,
    unconfirmPastYear,
    manToYen,
    normalizeLifePlan,
    resolveHousingCategoryIds,
    simulateLifePlan,
    resolveStart,
    yearEndActuals,
    fiscalYearOfDay,
    ledgerYearActual,
    splitActualExpense,
    yenToManInput,
    type LifePlanChild,
    type LifePlanData,
} from "./life-plan"

const plan = (overrides: Partial<LifePlanData>): LifePlanData => ({ ...DEFAULT_LIFE_PLAN, returnRate: 0, inflationRate: 0, ...overrides })

test("normalizeLifePlan: 壊れた値は既定値に倒す", () => {
    assert.deepEqual(normalizeLifePlan(null), DEFAULT_LIFE_PLAN)
    assert.deepEqual(normalizeLifePlan("x"), DEFAULT_LIFE_PLAN)
    const p = normalizeLifePlan({ endAge: 300, returnRate: "abc", inflationRate: 99 })
    assert.equal(p.endAge, 120)
    assert.equal(p.returnRate, DEFAULT_LIFE_PLAN.returnRate)
    assert.equal(p.inflationRate, 20)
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
        { id: "a", name: "給与", amount: 5_000_000, fromAge: 35, toAge: 60, growthRate: 0 },
        { id: "a-2", name: "年金", amount: 0, fromAge: 65, toAge: 95, growthRate: 0 },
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
        fallbackAssets: 1_000_000,
        plan: plan({
            endAge: 38,
            incomes: [{ id: "i", name: "給与", amount: 500_000, fromAge: 35, toAge: 36, growthRate: 0 }],
            expenses: [{ id: "x", name: "生活費", amount: 300_000, fromAge: 0, toAge: 120, inflate: true }],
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
        fallbackAssets: 100_000,
        plan: plan({
            endAge: 32,
            returnRate: 10,
            inflationRate: 10,
            incomes: [{ id: "i", name: "収入", amount: 100_000, fromAge: 30, toAge: 32, growthRate: 0 }],
            expenses: [{ id: "x", name: "支出", amount: 200_000, fromAge: 30, toAge: 32, inflate: true }],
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

test("normalizeLifePlan: #1768 より前の保存データは、支出を物価連動・昇給0として読む", () => {
    const p = normalizeLifePlan({
        incomes: [{ id: "i1", name: "給与", amount: 1, fromAge: 30, toAge: 40 }],
        expenses: [{ id: "x1", name: "生活費", amount: 1, fromAge: 30, toAge: 40 }],
    })
    assert.equal(p.incomes[0].growthRate, 0)
    assert.equal(p.expenses[0].inflate, true)
    assert.deepEqual([p.housing, p.children], [[], []])
})

test("normalizeLifePlan: 生活費の実績指定（null）・住居・子どもを読む", () => {
    const p = normalizeLifePlan(
        {
            endAge: 90,
            expenses: [{ name: "生活費", amount: null, fromAge: 30, toAge: 90, inflate: false }],
            housing: [
                { id: "h2", kind: "own", fromAge: 40, price: 40_000_000, downPayment: 50_000_000, costRate: -3, loanYears: 99, loanRate: 1 },
                { id: "h1", kind: "rent", fromAge: 30, toAge: 39, monthlyRent: 120_000 },
            ],
            children: [{ name: "子1", courses: { high: "private", university: "privateScience" }, overrides: { university: 2_000_000, bad: 1 } }],
        },
        2026
    )
    assert.equal(p.expenses[0].amount, null)
    assert.equal(p.expenses[0].inflate, false)
    assert.deepEqual(
        p.housing.map((h) => [h.id, h.kind, h.fromAge, h.toAge]),
        [["h1", "rent", 30, 39], ["h2", "own", 40, 90]]
    )
    assert.equal(p.housing[1].downPayment, 40_000_000, "頭金は物件価格まで")
    assert.equal(p.housing[1].costRate, 0)
    assert.equal(p.housing[1].loanYears, 50)
    assert.equal(p.children[0].birthYear, 2026)
    assert.deepEqual(p.children[0].courses, { preschool: "public", elementary: "public", juniorHigh: "public", high: "private", university: "privateScience" })
    assert.deepEqual(p.children[0].overrides, { university: 2_000_000 })
})

test("simulateLifePlan: 昇給率は始まった年から、物価上昇は物価連動の支出だけに掛かる", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: null,
        currentYear: 2020,
        fallbackAssets: 0,
        actualLiving: 1_000_000,
        plan: plan({
            endAge: 32,
            inflationRate: 10,
            incomes: [
                { id: "s", name: "給与", amount: 1_000_000, fromAge: 0, toAge: 120, growthRate: 10 },
                { id: "p", name: "年金", amount: 500_000, fromAge: 31, toAge: 120, growthRate: 10 },
            ],
            expenses: [
                { id: "l", name: "生活費", amount: null, fromAge: 0, toAge: 120, inflate: true },
                { id: "f", name: "保険", amount: 100_000, fromAge: 0, toAge: 120, inflate: false },
            ],
        }),
    })
    assert.deepEqual(
        sim.rows.map((r) => [r.age, r.values["income:s"], r.values["income:p"], r.values["expense:l"], r.values["expense:f"]]),
        [
            [30, 1_000_000, 0, 1_000_000, 100_000],
            [31, 1_100_000, 500_000, 1_100_000, 100_000],
            [32, 1_210_000, 550_000, 1_210_000, 100_000],
        ]
    )
    assert.deepEqual(
        sim.lines.map((l) => [l.key, l.note]),
        [
            ["income:s", "昇給10%"],
            ["income:p", "昇給10%"],
            ["eventIncome", undefined],
            ["expense:l", "実績"],
            ["expense:f", undefined],
            ["eventExpense", undefined],
        ]
    )
})

test("annualLoanPayment: 元利均等。金利0なら元本を均等に割る", () => {
    assert.equal(annualLoanPayment(12_000_000, 0, 10), 1_200_000)
    // 3,500万円・35年・1% の月々の返済は約98,800円
    assert.equal(Math.round(annualLoanPayment(35_000_000, 1, 35) / 12), 98_800)
    assert.equal(annualLoanPayment(0, 1, 35), 0)
})

test("simulateLifePlan: 住居は家賃・購入の年の頭金と諸費用・ローンの利息・維持費を住居費の1行にまとめる（元本は借入の返済）", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: null,
        currentYear: 2028,
        fallbackAssets: 0,
        plan: plan({
            endAge: 42,
            housing: [
                { id: "r", kind: "rent", fromAge: 38, toAge: 39, monthlyRent: 100_000, price: 0, downPayment: 0, costRate: 0, loanYears: 0, loanRate: 0, upkeep: 0 },
                { id: "o", kind: "own", fromAge: 40, toAge: 41, monthlyRent: 0, price: 30_000_000, downPayment: 6_000_000, costRate: 5, loanYears: 2, loanRate: 0, upkeep: 200_000 },
            ],
        }),
    })
    assert.deepEqual(
        sim.rows.map((r) => [r.age, r.values.housing, r.events]),
        [
            [38, 1_200_000, []],
            [39, 1_200_000, []],
            // 頭金600万＋諸費用150万＋維持費20万（ローンの元本は支出に入れない）
            [40, 7_700_000, ["住宅購入"]],
            [41, 200_000, []],
            [42, 0, []],
        ]
    )
})

const child = (overrides: Partial<LifePlanChild> = {}): LifePlanChild => ({
    id: "c",
    name: "子1",
    birthYear: 2030,
    courses: { preschool: "public", elementary: "public", juniorHigh: "public", high: "public", university: "national" },
    overrides: {},
    ...overrides,
})

test("childCostAt: 年齢の段階・進路で年額が変わり、大学の初年度は入学費用を足す", () => {
    assert.equal(childStageAt(-1), null)
    assert.equal(childStageAt(2), "infant")
    assert.equal(childStageAt(21), "university")
    assert.equal(childStageAt(22), null)
    const c = child()
    assert.equal(childCostAt(c, 7), 800_000 + 350_000)
    assert.equal(childCostAt(child({ courses: { ...c.courses, elementary: "private" } }), 7), 800_000 + 1_670_000)
    assert.equal(childCostAt(c, 18), 600_000 + 1_040_000 + 670_000)
    assert.equal(childCostAt(c, 19), 600_000 + 1_040_000)
    assert.equal(childCostAt(child({ courses: { ...c.courses, university: "none" } }), 18), 0)
    assert.equal(childCostAt(child({ overrides: { elementary: 1_000_000 } }), 7), 1_000_000)
    assert.equal(childCostAt(c, 22), 0)
})

test("simulateLifePlan: 子どもは生まれた年から、物価上昇率を掛けて入る", () => {
    const sim = simulateLifePlan({
        birthYear: 1995,
        retirementAge: null,
        currentYear: 2029,
        fallbackAssets: 0,
        plan: plan({ endAge: 35, inflationRate: 10, children: [child()] }),
    })
    assert.deepEqual(
        sim.rows.map((r) => [r.year, r.childAges, r.values["child:c"], r.events]),
        [
            [2029, [null], 0, []],
            [2030, [0], 660_000, ["子1誕生"]],
        ]
    )
    assert.deepEqual(lifePlanCsv(sim, ["子1"]).split("\n").slice(0, 4), ["年,2029,2030", "本人の年齢,34,35", "子1の年齢,,0", "イベント,,子1誕生"])
})

test("simulateLifePlan: 起点の資産が未入力なら実績の純資産を使う", () => {
    const sim = simulateLifePlan({ birthYear: 1990, retirementAge: null, currentYear: 2025, fallbackAssets: -500_000, plan: plan({ endAge: 35 }) })
    assert.equal(sim.rows[0].balance, -500_000)
    assert.equal(sim.depletion?.age, 35)
})

test("住居費の実績: 指定が無ければ名前に「住」を含む大分類を数え、生活費はその残り", () => {
    const categories = [
        { id: 1, name: "食費", amount: 600_000 },
        { id: 2, name: "住まい", amount: 1_440_000 },
        { id: null, name: "未分類", amount: 10_000 },
    ]
    assert.deepEqual(resolveHousingCategoryIds(categories), [2])
    assert.deepEqual(splitActualExpense(3_000_000, categories, [2]), { housing: 1_440_000, living: 1_560_000 })
    assert.deepEqual(splitActualExpense(null, categories, [2]), { housing: null, living: null })
})

test("firstYearBreakdown: 1年目を収入・生活費とその他（子ども含む）・住居費に分ける（イベントは除く）", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: null,
        currentYear: 2030,
        fallbackAssets: 0,
        plan: plan({
            endAge: 41,
            incomes: [{ id: "s", name: "給与", amount: 5_000_000, fromAge: 0, toAge: 99, growthRate: 0 }],
            expenses: [{ id: "l", name: "生活費", amount: 2_000_000, fromAge: 0, toAge: 99, inflate: true }],
            housing: [{ id: "r", kind: "rent", fromAge: 0, toAge: 99, monthlyRent: 100_000, price: 0, downPayment: 0, costRate: 0, loanYears: 0, loanRate: 0, upkeep: 0 }],
            children: [child({ birthYear: 2025 })],
            events: [{ id: "e", name: "車", age: 40, amount: -1_000_000 }],
        }),
    })
    assert.deepEqual(firstYearBreakdown(sim), { income: 5_000_000, otherIncome: 0, living: 2_000_000 + 700_000 + 170_000, housing: 1_200_000 })
})

test("aggregateLedgerActuals: 大分類別の額からも特別な支出を除く（住居費の特別な支出を二重に引かない）", () => {
    const period = {
        income: 400_000,
        expense: 300_000,
        expenseSpecial: 100_000,
        expenseByCategory: [
            { id: 2, name: "住まい", amount: 150_000 },
            { id: 1, name: "食費", amount: 150_000 },
        ],
        expenseSpecialByCategory: [{ id: 2, name: "住まい", amount: 100_000 }],
    }
    const r = aggregateLedgerActuals([period])
    assert.equal(r.annualExpense, 200_000)
    assert.deepEqual(r.expenseByCategory, [
        { id: 1, name: "食費", amount: 150_000 },
        { id: 2, name: "住まい", amount: 50_000 },
    ])
    const split = splitActualExpense(r.annualExpense, r.expenseByCategory, [2])
    assert.deepEqual(split, { housing: 50_000, living: 150_000 })
})

test("aggregateLedgerActuals: 取引の無い期間を除いて年額にそろえ、特別な支出は支出から外す", () => {
    const empty = { income: 0, expense: 0, expenseSpecial: 0, expenseByCategory: [] }
    const month = (income: number, expense: number, special: number, housing: number) => ({
        income,
        expense,
        expenseSpecial: special,
        expenseByCategory: [
            { id: 2, name: "住まい", amount: housing },
            { id: 1, name: "食費", amount: expense - housing },
        ],
    })
    // 4期間のうち2期間だけ使っている → 2倍して4期間ぶんにする
    const r = aggregateLedgerActuals([empty, empty, month(500_000, 300_000, 50_000, 100_000), month(400_000, 200_000, 0, 100_000)])
    assert.equal(r.months, 2)
    assert.equal(r.annualIncome, 1_800_000)
    assert.equal(r.annualExpense, 900_000)
    assert.deepEqual(r.expenseByCategory, [
        { id: 1, name: "食費", amount: 600_000 },
        { id: 2, name: "住まい", amount: 400_000 },
    ])
    assert.deepEqual(aggregateLedgerActuals([empty]), { annualIncome: null, annualSalary: null, annualExpense: null, expenseByCategory: [], months: 0 })
})

test("simulateLifePlan: 住宅ローンの元本は支出に入れず、借入の残高と返済に出る（純資産は購入年に元本ぶん下がり、返済では動かない）", () => {
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: null,
        currentYear: 2028,
        fallbackAssets: 20_000_000,
        plan: plan({
            endAge: 40,
            returnRate: 0,
            housing: [{ id: "o", kind: "own", fromAge: 38, toAge: 40, monthlyRent: 0, price: 30_000_000, downPayment: 6_000_000, costRate: 0, loanYears: 2, loanRate: 0, upkeep: 0 }],
        }),
    })
    const [y38, y39, y40] = sim.rows
    assert.equal(y38.borrowed, 24_000_000)
    assert.equal(y38.repaid, 12_000_000)
    assert.equal(y38.loan, 12_000_000)
    assert.equal(y38.values.housing, 6_000_000)
    // 純資産は購入年に「頭金600万＋借入2,400万」ぶん下がる（家は資産に載せない）。その後の返済は現金と借入が同額減るので動かない
    assert.equal(y38.balance, 20_000_000 - 6_000_000 - 24_000_000)
    assert.equal(y39.loan, 0)
    assert.equal(y39.balance, y38.balance)
    assert.equal(y40.loan, 0)
})

test("simulateLifePlan: 運用益は投資にだけ付き、自動のときは現金を下限に残して余剰を投資へ回す", () => {
    const sim = simulateLifePlan({
        birthYear: 2000,
        retirementAge: null,
        currentYear: 2030,
        fallbackAssets: null,
        startActual: { investment: 1_000_000, cash: 500_000, loan: 0 },
        plan: plan({
            endAge: 31,
            returnRate: 10,
            incomes: [{ id: "i", name: "収入", amount: 300_000, fromAge: 30, toAge: 31, growthRate: 0 }],
        }),
    })
    // 30歳: 運用益10万。余剰30万は投資へ（現金は50万のまま）
    assert.deepEqual(
        sim.rows.map((r) => [r.gain, r.invested, r.investment, r.cash, r.balance]),
        [
            [100_000, 300_000, 1_400_000, 500_000, 1_900_000],
            [140_000, 300_000, 1_840_000, 500_000, 2_340_000],
        ]
    )
})

test("simulateLifePlan: 積立額を表へ入力すると、足りない分は投資を取り崩して現金を0に戻す", () => {
    const sim = simulateLifePlan({
        birthYear: 2000,
        retirementAge: null,
        currentYear: 2030,
        fallbackAssets: null,
        startActual: { investment: 1_000_000, cash: 100_000, loan: 0 },
        plan: plan({
            endAge: 30,
            returnRate: 0,
            cellOverrides: { "flow:invested": { "2030": 400_000 } },
            incomes: [{ id: "i", name: "収入", amount: 300_000, fromAge: 30, toAge: 30, growthRate: 0 }],
        }),
    })
    // 現金: 10万 + 30万 − 積立40万 = 0（ちょうど）。投資 100万 + 40万
    assert.deepEqual([sim.rows[0].cash, sim.rows[0].investment, sim.rows[0].invested], [0, 1_400_000, 400_000])
    const short = simulateLifePlan({
        birthYear: 2000,
        retirementAge: null,
        currentYear: 2030,
        fallbackAssets: null,
        startActual: { investment: 1_000_000, cash: 0, loan: 0 },
        plan: plan({ endAge: 30, returnRate: 0, cellOverrides: { "flow:invested": { "2030": 400_000 } }, incomes: [{ id: "i", name: "収入", amount: 300_000, fromAge: 30, toAge: 30, growthRate: 0 }] }),
    })
    // 現金は30万 − 40万 = −10万 → 投資から10万を戻し、積立の実額は30万
    assert.deepEqual([short.rows[0].cash, short.rows[0].investment, short.rows[0].invested], [0, 1_300_000, 300_000])
})

test("simulateLifePlan: 現在の借入は据え置き、返済を表へ入力すると元本が現金から減る", () => {
    const base = { birthYear: 2000, retirementAge: null, currentYear: 2030, fallbackAssets: null, startActual: { investment: 0, cash: 1_000_000, loan: 500_000 } }
    const hold = simulateLifePlan({ ...base, plan: plan({ endAge: 31, returnRate: 0 }) })
    assert.deepEqual(hold.rows.map((r) => [r.loan, r.balance]), [[500_000, 500_000], [500_000, 500_000]])
    const pay = simulateLifePlan({ ...base, plan: plan({ endAge: 32, returnRate: 0, cellOverrides: { "flow:repaid": { "2030": 300_000, "2031": 200_000 } } }) })
    assert.deepEqual(pay.rows.map((r) => [r.loan, r.repaid, r.balance]), [[200_000, 300_000, 500_000], [0, 200_000, 500_000], [0, 0, 500_000]])
})

test("resolveStart: 実績があればそのまま、無ければ純資産をすべて投資として扱う", () => {
    const actual = { investment: 3_000_000, cash: 1_000_000, loan: 500_000 }
    assert.deepEqual(resolveStart(0, actual), actual)
    assert.deepEqual(resolveStart(800_000, null), { investment: 800_000, cash: 0, loan: 0 })
    assert.deepEqual(resolveStart(null, null), { investment: 0, cash: 0, loan: 0 })
})

test("yearEndActuals: 年度（4月〜3月）ごとの最後の期間（3月分）の値を、古い順に最大3年度ぶん返す", () => {
    const v = (investment: number, cash: number, loan: number) => ({ investment, emergency: cash, savings: 0, living: 0, liability: loan, creditCard: 0 })
    const pt = (end: string, isCurrent: boolean, investment: number) => ({ end, isCurrent, values: v(investment, 10, 5), netWorth: investment + 5 })
    const points = [
        pt("2021-03-31", false, 1), // 2020年度末
        pt("2022-02-24", false, 99), // 2021年度の途中。同じ年度は後ろの点で上書き
        pt("2022-03-24", false, 2), // 2021年度の3月分（給料日区切り）
        pt("2022-04-24", false, 3), // 2022年度の始まり。2021年度には入らない
        pt("2023-03-31", false, 4),
        pt("2024-03-31", false, 5),
        pt("2025-03-31", false, 6),
        pt("2025-12-31", false, 7), // 2025年度の途中
        pt("2026-03-31", true, 8),
    ]
    // 今年度が2025なら、2025年度は過去に入れず、4月以降の点は次の年度へ数える
    assert.deepEqual(
        yearEndActuals(points, 2025).map((p) => [p.year, p.investment]),
        [[2022, 4], [2023, 5], [2024, 6]]
    )
})

test("fiscalYearOfDay: 1〜3月は前の年の年度", () => {
    assert.equal(fiscalYearOfDay("2026-03-31"), 2025)
    assert.equal(fiscalYearOfDay("2026-04-01"), 2026)
    assert.equal(fiscalYearOfDay("2026-12-06"), 2026)
    assert.equal(fiscalYearOfDay("2027-01-01"), 2026)
})

test("ledgerYearActual: 給与（給与＋賞与）と、それ以外の一時収入に分ける", () => {
    const summary = { income: 700, expense: 400, incomeByCategory: [{ name: "給与", amount: 500 }, { name: "賞与", amount: 120 }, { name: "副業", amount: 80 }] }
    assert.deepEqual(ledgerYearActual(2025, summary), { year: 2025, salary: 620, otherIncome: 80, expense: 400 })
})

test("mergePastActuals: 家計簿の年度集計を自動の値にし、手入力が優先。収入計は給与＋一時収入（家計簿の収入と一致）", () => {
    const ledger = [{ year: 2024, salary: 620, otherIncome: 80, expense: 400 }]
    const [auto] = mergePastActuals([], {}, 2026, 2, ledger)
    assert.deepEqual([auto.salary, auto.otherIncome, auto.income, auto.expense, auto.manual.length], [620, 80, 700, 400, 0])
    const [manual] = mergePastActuals([], { "2024": { salary: 600 } }, 2026, 2, ledger)
    assert.deepEqual([manual.salary, manual.income, manual.manual.join()], [600, 680, "salary"])
    assert.equal(mergePastActuals([], { "2024": { income: 1 } }, 2026, 2, ledger)[0].income, 1)
})

test("mergePastActuals: 家計簿の参考値は2026年度より前は出さず、補完値は残す（#1848）", () => {
    const ledger = [{ year: 2025, salary: 620, otherIncome: 80, expense: 400 }, { year: 2026, salary: 100, otherIncome: 10, expense: 50 }]
    const [y25, y26] = mergePastActuals([], {}, 2027, 2, ledger)
    assert.deepEqual([y25.ledgerIncome, y25.ledgerExpense, y25.income, y25.expense], [null, null, 700, 400])
    assert.deepEqual([y26.ledgerIncome, y26.ledgerExpense], [110, 50])
})

test("mergePastActuals: 生活費の行は支出計から他の行を引いた残りで、特別な支出を別の行へ分けても支出計は変わらない（#1849）", () => {
    const ledger = [{ year: 2024, salary: 0, otherIncome: 0, expense: 400 }]
    const key = "expense:1"
    const [none] = mergePastActuals([], {}, 2026, 2, ledger, key)
    assert.deepEqual([none.autoLines[key], none.expense], [400, 400])
    const [split] = mergePastActuals([], { "2024": { lines: { housing: 60, eventExpense: 100 } } }, 2026, 2, ledger, key)
    assert.deepEqual([split.autoLines[key], split.expense, split.manual.length], [240, 400, 0])
    const [manual] = mergePastActuals([], { "2024": { lines: { [key]: 300, housing: 60 } } }, 2026, 2, ledger, key)
    assert.deepEqual([manual.autoLines[key], manual.expense], [undefined, 360])
    const [noLedger] = mergePastActuals([], {}, 2026, 2, [], key)
    assert.deepEqual([noLedger.autoLines[key], noLedger.expense], [undefined, null])
})

test("mergePastActuals: 支出計は入力した行（その他支出を含む）の合計で、家計簿の値は参考として別に持つ（#1834）", () => {
    const ledger = [{ year: 2026, salary: 620, otherIncome: 80, expense: 400 }]
    const [none] = mergePastActuals([], {}, 2028, 2, ledger)
    assert.deepEqual([none.expense, none.ledgerExpense, none.ledgerIncome], [400, 400, 700])
    const [only] = mergePastActuals([], { "2026": { lines: { eventExpense: 50 } } }, 2028, 2, ledger)
    assert.deepEqual([only.expense, only.ledgerExpense], [400, 400])
    const [onlyNoLedger] = mergePastActuals([], { "2026": { lines: { eventExpense: 50 } } }, 2028, 2, [])
    assert.equal(onlyNoLedger.expense, 50)
    const [sum] = mergePastActuals([], { "2026": { lines: { housing: 100, eventExpense: 30 } } }, 2028, 2, ledger)
    assert.equal(sum.expense, 130)
    assert.equal(mergePastActuals([], {}, 2028, 2, [])[0].ledgerExpense, null)
})

test("normalizeLifePlan: 実績列のその他支出（eventExpense）は保存しても消えない（#1834）", () => {
    const plan = normalizeLifePlan({ pastEntries: { "2024": { lines: { eventExpense: 500000, "expense:ghost": 1 } } } })
    assert.deepEqual(plan.pastEntries["2024"], { lines: { eventExpense: 500000 } })
})

test("mergePastActuals: 手入力は自動集計より優先し、記録の無い年も列に出す", () => {
    const auto = [{ year: 2024, investment: 100, cash: 10, loan: 5, netWorth: 105 }]
    const merged = mergePastActuals(auto, { "2024": { investment: 200, income: 400 }, "2025": { income: 500, expense: 300 }, "2026": { income: 1 } }, 2026)
    assert.deepEqual(
        merged.map((p) => [p.year, p.investment, p.cash, p.loan, p.netWorth, p.income, p.expense, p.manual.join()]),
        [
            [2024, 200, 10, 5, 205, 400, null, "income,investment"],
            [2025, null, null, null, null, 500, 300, "income,expense"],
        ]
    )
    // 手入力が無い年は記録の純資産をそのまま使う
    assert.equal(mergePastActuals(auto, {}, 2026)[0].netWorth, 105)
})

test("mergePastActuals: 記録が無くても今年度の前の2年度を必ず空列で返し、それより古い年度は出さない", () => {
    assert.deepEqual(mergePastActuals([], {}, 2026).map((p) => [p.year, p.income, p.investment]), [[2024, null, null], [2025, null, null]])
    const old = [{ year: 2023, investment: 1, cash: 1, loan: 0, netWorth: 2 }]
    assert.deepEqual(mergePastActuals(old, { "2023": { income: 9 } }, 2026).map((p) => p.year), [2024, 2025])
})

test("normalizeLifePlan: 過去の実績は整数の年・0以上の金額だけ残す", () => {
    const p = normalizeLifePlan({ pastEntries: { "2025": { income: 5_000_000, cash: "x", loan: -1 }, abc: { income: 1 }, "2024": {} } })
    assert.deepEqual(p.pastEntries, { "2025": { income: 5_000_000, loan: 0 } })
})

test("simulateLifePlan: 手入力したセルはその年・項目だけ計算値の代わりになり、合計と資産へ反映される", () => {
    const base = {
        birthYear: 1990,
        retirementAge: null,
        currentYear: 2025,
        fallbackAssets: null,
        plan: plan({
            endAge: 37,
            incomes: [{ id: "i", name: "給与", amount: 500_000, fromAge: 35, toAge: 37, growthRate: 10 }],
            expenses: [{ id: "x", name: "生活費", amount: 300_000, fromAge: 0, toAge: 120, inflate: true }],
        }),
    }
    const without = simulateLifePlan(base)
    // 2026年の給与を 40万円（昇給した計算値 55万円の代わり）、2027年の生活費を 0 円にする
    const sim = simulateLifePlan({ ...base, plan: { ...base.plan, cellOverrides: { "income:i": { "2026": 400_000 }, "expense:x": { "2027": 0 } } } })
    assert.deepEqual(sim.rows.map((r) => r.values["income:i"]), [500_000, 400_000, 605_000])
    assert.deepEqual(sim.rows.map((r) => r.values["expense:x"]), [300_000, 300_000, 0])
    assert.equal(sim.rows[0].balance, without.rows[0].balance)
    assert.equal(sim.rows[1].income, 400_000)
    // 2026年は収入が15万円少なく、2027年は支出が30万円少ない。期末の資産へ積み上がる
    assert.equal(sim.rows[2].balance, without.rows[2].balance - 150_000 + 300_000)
})

test("simulateLifePlan: 住居費を手入力しても住宅ローンの元本返済・残高は計算値のまま", () => {
    const housing = [{ id: "h", kind: "own" as const, fromAge: 30, toAge: 40, monthlyRent: 0, price: 30_000_000, downPayment: 3_000_000, costRate: 0, loanYears: 30, loanRate: 1, upkeep: 0 }]
    const base = { birthYear: 2000, retirementAge: null, currentYear: 2030, fallbackAssets: null, plan: plan({ endAge: 31, housing }) }
    const without = simulateLifePlan(base)
    const sim = simulateLifePlan({ ...base, plan: { ...base.plan, cellOverrides: { housing: { "2031": 1_000_000 } } } })
    assert.equal(sim.rows[1].values.housing, 1_000_000)
    assert.equal(sim.rows[1].repaid, without.rows[1].repaid)
    assert.equal(sim.rows[1].loan, without.rows[1].loan)
})

test("normalizeLifePlan: 手入力のセルは、いまある項目・整数の西暦年・0以上だけ残す", () => {
    const p = normalizeLifePlan({
        incomes: [{ id: "i", name: "給与", amount: 1, fromAge: 30, toAge: 60 }],
        cellOverrides: {
            "income:i": { "2030": "4000000.4", "20x0": 1, "2030.5": 1, "1800": 1, "2031": -5, "2032": null },
            "income:gone": { "2030": 1 },
            housing: { "2030": 1 },
            "child:c": { "2030": 1 },
        },
    })
    assert.deepEqual(p.cellOverrides, { "income:i": { "2030": 4_000_000, "2031": 0 } })
    assert.deepEqual(normalizeLifePlan({ cellOverrides: "x" }).cellOverrides, {})
    // 旧データ（cellOverrides が無い）は空
    assert.deepEqual(normalizeLifePlan({ endAge: 90 }).cellOverrides, {})
})

test("mergePastActuals: 行ごとの手入力があれば支出は手入力の支出計 → 行の合計 → 家計簿の順で採る（#1821）", () => {
    const ledger = [{ year: 2024, salary: 0, otherIncome: 0, expense: 900 }]
    const lines = { "expense:a": 100, housing: 50 }
    const [byLines] = mergePastActuals([], { "2024": { lines } }, 2026, 2, ledger)
    assert.equal(byLines.expense, 150)
    assert.deepEqual(byLines.lines, lines)
    assert.equal(mergePastActuals([], { "2024": { lines, expense: 7 } }, 2026, 2, ledger)[0].expense, 7)
    assert.equal(mergePastActuals([], {}, 2026, 2, ledger)[0].expense, 900)
})

test("normalizeLifePlan: 行ごとの実績は、いまある支出の行だけ残す（#1821）", () => {
    const plan = normalizeLifePlan({
        expenses: [{ id: "a", name: "生活費", amount: 1, startAge: 0, endAge: 90, rate: 0, inflation: false }],
        pastEntries: { "2024": { lines: { "expense:a": 100, "expense:gone": 5 } }, "2025": { lines: { "expense:gone": 5 } } },
    })
    assert.deepEqual(plan.pastEntries["2024"]?.lines, { "expense:a": 100 })
    assert.equal(plan.pastEntries["2025"], undefined)
})

// 2026年度 = 2026年4月〜2027年3月。今は2026年12月（期間は月ごと、終了日で年度を決める）
const month = (end: string, salary: number, otherIncome = 0) => ({ end, salary, otherIncome })

test("forecastCurrentSalary: 今年度の実績＋去年度の残り期間×(1+昇給率)（#1830）", () => {
    const months = [
        month("2025-11-30", 100), month("2025-12-31", 300), month("2026-01-31", 100), month("2026-02-28", 100), month("2026-03-31", 100),
        month("2026-11-30", 110), month("2026-12-31", 0),
    ]
    // 今年度は11・12月まで。去年度のまだ来ていない1〜3月（計300）を昇給10%で足す: 110 + 0 + 300×1.1 = 440
    assert.equal(Math.round(forecastCurrentSalary(months, 2026, null, 10)), 440)
})

test("forecastCurrentSalary: 今年度の実績が無ければ去年度×(1+昇給率)、どちらも無ければ0", () => {
    assert.equal(Math.round(forecastCurrentSalary([], 2026, 4_640_000, 2)), 4_732_800)
    assert.equal(forecastCurrentSalary([], 2026, null, 2), 0)
})

test("currentYearOtherIncome: 今年度の給与・賞与以外の実績だけを足す", () => {
    const months = [month("2026-03-31", 0, 9), month("2026-04-30", 0, 5), month("2026-12-31", 0, 7)]
    assert.equal(currentYearOtherIncome(months, 2026), 12)
})

test("simulateLifePlan: 金額を空にした収入は、今年度が見込み・来年度以降が前年×(1+昇給率)。その他収入に今年度の実績が入る（#1830）", () => {
    const months = [month("2026-04-30", 400, 30), month("2025-05-31", 100)]
    const sim = simulateLifePlan({
        birthYear: 1990,
        retirementAge: 65,
        currentYear: 2026,
        fallbackAssets: 0,
        ledgerIncome: { previousYearSalary: 1000, months },
        plan: plan({ endAge: 38, incomes: [{ id: "i1", name: "給与", amount: null, fromAge: 0, toAge: 60, growthRate: 10 }], events: [{ id: "e1", name: "臨時", age: 37, amount: 50 }] }),
    })
    // 今年度は4月の実績400に、去年度の5月（今年度にはまだ無い月）100×1.1を足す
    assert.equal(sim.rows[0].values["income:i1"], 510)
    assert.equal(sim.rows[1].values["income:i1"], 561)
    assert.equal(sim.rows[0].values.eventIncome, 30)
    assert.equal(sim.rows[1].values.eventIncome, 50)
    assert.equal(sim.lines.find((l) => l.key === "eventIncome")?.label, "その他収入")
})

test("normalizeLifePlan: 収入の金額 null（実績から）は残し、無い・壊れた値は従来どおり", () => {
    const p = normalizeLifePlan({ incomes: [{ id: "a", name: "給与", amount: null, startAge: 20, endAge: 60 }, { id: "b", name: "年金", amount: 100, startAge: 65, endAge: 90 }] })
    assert.equal(p.incomes[0].amount, null)
    assert.equal(p.incomes[1].amount, 100)
})

test("simulateLifePlan: 借入・投資・現金の手入力（運用益・積立・年度末）が翌年度へ引き継がれる（#1839）", () => {
    // 自動の積立（現金の下限超過分）を外すため、積立は毎年0を入れておく
    const noInvest = { "2030": 0, "2031": 0, "2032": 0 }
    const base = { birthYear: 2000, retirementAge: null, currentYear: 2030, fallbackAssets: null, startActual: { investment: 10_000_000, cash: 1_000_000, loan: 5_000_000 }, plan: plan({ endAge: 32, returnRate: 5, cellOverrides: { "flow:invested": noInvest } }) }
    const without = simulateLifePlan(base)
    assert.equal(without.rows[0].investAmount, 10_000_000)
    assert.equal(without.rows[0].gain, 500_000)
    // 運用益を手入力すると、年度末評価額は投資額＋運用益になり、翌年へ引き継がれる
    const gain = simulateLifePlan({ ...base, plan: { ...base.plan, cellOverrides: { "flow:gain": { "2030": -1_000_000 }, "flow:invested": { ...noInvest, "2030": 600_000 } } } })
    assert.equal(gain.rows[0].investAmount, 10_600_000)
    assert.equal(gain.rows[0].investment, 9_600_000)
    assert.equal(gain.rows[0].cash, 400_000)
    assert.equal(gain.rows[1].investAmount, 9_600_000)
    // 返済・借入と年度末残高の手入力は借入残高へ持ち越される
    const loan = simulateLifePlan({ ...base, plan: { ...base.plan, cellOverrides: { "flow:invested": noInvest, "flow:repaid": { "2030": 1_000_000 }, "flow:loanEnd": { "2031": 2_000_000 } } } })
    assert.equal(loan.rows[0].loan, 4_000_000)
    assert.equal(loan.rows[0].cash, 0)
    assert.equal(loan.rows[1].loan, 2_000_000)
    assert.equal(loan.rows[2].loan, 2_000_000)
    // 現金・投資の年度末の手入力
    const end = simulateLifePlan({ ...base, plan: { ...base.plan, cellOverrides: { "flow:invested": noInvest, "flow:cashEnd": { "2030": 3_000_000 }, "flow:investmentEnd": { "2030": 12_000_000 } } } })
    assert.equal(end.rows[0].cash, 3_000_000)
    assert.equal(end.rows[0].investment, 12_000_000)
    assert.equal(end.rows[0].balance, 12_000_000 + 3_000_000 - 5_000_000)
    assert.equal(end.rows[1].investAmount, 12_000_000)
})

test("normalizeLifePlan: 借入・投資・現金の行の手入力は残し、積立・運用益・年度末はマイナスも許す（#1839）", () => {
    const p = normalizeLifePlan({ cellOverrides: { "flow:gain": { "2030": -5 }, "flow:repaid": { "2030": -5 }, "flow:bogus": { "2030": 1 } } })
    assert.deepEqual(p.cellOverrides, { "flow:gain": { "2030": -5 }, "flow:repaid": { "2030": 0 } })
})

test("mergePastActuals: 過去年度の積立・運用益を手入力でき、年度末評価額は前年度末＋積立＋運用益で出す（#1854）", () => {
    const auto = [{ year: 2024, investment: 1_000_000, cash: 500_000, loan: 0, netWorth: 1_500_000 }]
    const entries = { "2025": { invested: 200_000, gain: -50_000, borrowed: 300_000, repaid: 100_000 } }
    const [, y2025] = mergePastActuals(auto, entries, 2026, 2)
    assert.equal(y2025.investment, 1_150_000)
    assert.equal(y2025.invested, 200_000)
    assert.equal(y2025.gain, -50_000)
    assert.equal(y2025.borrowed, 300_000)
    assert.equal(y2025.repaid, 100_000)
    // 年度末評価額の手入力が優先
    const [, manual] = mergePastActuals(auto, { "2025": { ...entries["2025"], investment: 2_000_000 } }, 2026, 2)
    assert.equal(manual.investment, 2_000_000)
    // 前年度末が無ければ導出しない
    const [first] = mergePastActuals([], { "2024": { gain: 10_000 } }, 2026, 2)
    assert.equal(first.investment, null)
    // 前年度も導出値のとき、連鎖して引き継ぐ
    const auto2 = [{ year: 2023, investment: 900_000, cash: 0, loan: 0, netWorth: 900_000 }, ...auto]
    const [c24, c25] = mergePastActuals(auto2, { "2024": { gain: 100_000 }, "2025": { invested: 50_000, gain: 20_000 } }, 2026, 2)
    assert.equal(c24.investment, 1_000_000)
    assert.equal(c25.investment, 1_070_000)
})

test("mergePastActuals: 積立だけを入れた年度も、年度末評価額は前年度末＋積立で出す（運用益は0扱い）", () => {
    const auto = [{ year: 2024, investment: 1_000_000, cash: 500_000, loan: 0, netWorth: 1_500_000 }]
    const [, y2025] = mergePastActuals(auto, { "2025": { invested: 200_000 } }, 2026, 2)
    assert.equal(y2025.investment, 1_200_000)
})

test("mergePastActuals: 期初は手入力 → 前年度末の順で、手入力の期初が年度末の計算の元になる（#1867）", () => {
    const auto = [{ year: 2023, investment: 100, cash: 50, loan: 30, netWorth: 120 }]
    const [a24, a25] = mergePastActuals(auto, {}, 2026)
    assert.deepEqual([a24.investmentStart, a24.cashStart, a24.loanStart, a24.netWorthStart], [100, 50, 30, 120])
    assert.deepEqual([a25.investmentStart, a25.netWorthStart], [null, null])
    // 手入力の期初は記録より優先し、列から消えた年度でも翌年度へ引き継ぐ
    const entries = { "2024": { investmentStart: 500, invested: 20, loanStart: 200, borrowed: 40, repaid: 10, cashStart: 7, cash: 9 } }
    const [m24, m25] = mergePastActuals(auto, entries, 2026)
    assert.deepEqual([m24.investmentStart, m24.investment, m24.loanStart, m24.loan, m24.netWorthStart], [500, 520, 200, 230, 307])
    assert.deepEqual([m25.investmentStart, m25.cashStart, m25.loanStart], [520, 9, 230])
    assert.equal(mergePastActuals(auto, entries, 2027)[0].loanStart, 230)
    // 資産の記録がある年度の借入残高は、記録のまま
    const recorded = [{ year: 2024, investment: 0, cash: 0, loan: 246, netWorth: -246 }]
    assert.equal(mergePastActuals(recorded, entries, 2026)[0].loan, 246)
})

test("confirmPastYear: 表の値を固定し、解除は確定で入った値だけを消す（#1867）", () => {
    const auto = [
        { year: 2023, investment: 100, cash: 50, loan: 30, netWorth: 120 },
        { year: 2024, investment: 200, cash: 60, loan: 20, netWorth: 240 },
    ]
    const ledger = [{ year: 2024, salary: 620, otherIncome: 80, expense: 400 }]
    const key = "expense:1"
    const before = { "2024": { lines: { housing: 60 } } }
    const point = mergePastActuals(auto, before, 2026, 2, ledger, key)[0]
    const confirmed = confirmPastYear(before, point, { oldest: true, livingKey: key })
    // 記録・家計簿が変わっても値は変わらない
    const after = mergePastActuals([], confirmed, 2026, 2, [], key)[0]
    assert.deepEqual([after.salary, after.income, after.expense, after.investment, after.loan, after.investmentStart], [620, 700, 400, 200, 20, 100])
    assert.deepEqual(unconfirmPastYear(confirmed, 2024), before)
    // 確定後に直したセルは、解除しても残る
    const edited = setPastValue(setPastValue(confirmed, 2024, { kind: "entry", key: "salary" }, 630), 2024, { kind: "line", key }, 300)
    assert.deepEqual(unconfirmPastYear(edited, 2024), { "2024": { salary: 630, lines: { housing: 60, [key]: 300 } } })
    // 固定するものが無ければ、そのまま返す
    assert.equal(confirmPastYear(confirmed, after, { oldest: true, livingKey: key }), confirmed)
})

test("confirmPastYear: 生活費の行が無ければ支出計を固定し、古い列でなければ期初は固定しない（#1867）", () => {
    const ledger = [{ year: 2025, salary: 0, otherIncome: 0, expense: 400 }]
    const auto = [{ year: 2024, investment: 1, cash: 1, loan: 1, netWorth: 1 }]
    const point = mergePastActuals(auto, {}, 2026, 2, ledger)[1]
    const confirmed = confirmPastYear({}, point, { oldest: false })
    assert.equal(confirmed["2025"].expense, 400)
    assert.equal(confirmed["2025"].investmentStart, undefined)
})

test("normalizeLifePlan: 確定の印は、値が残っている項目と行だけ保存する（#1867）", () => {
    const p = normalizeLifePlan({ pastEntries: { "2024": { loanStart: 10, investmentStart: -5, lines: { eventExpense: 3 }, confirmed: ["loanStart", "salary", "line:eventExpense", "line:ghost", 1] } } })
    assert.deepEqual(p.pastEntries["2024"], { loanStart: 10, investmentStart: -5, lines: { eventExpense: 3 }, confirmed: ["loanStart", "line:eventExpense"] })
})

test("lifePlanChartPoints: 過去の実績の年度は収入・支出を入れ、値の無い年度は空白（#1868）", () => {
    const rows = [{ age: 33, year: 2026, income: 100, expense: 80, balance: 500, events: [] }]
    const past = [
        { year: 2024, income: null, expense: null },
        { year: 2025, income: 90, expense: null },
    ]
    const points = lifePlanChartPoints(rows, past, 30)
    assert.deepEqual(points.map((p) => [p.age, p.year, p.収入, p.支出, p.資産残高, p.actual ?? false, p.blank ?? false]), [
        [30, 2023, null, null, null, false, true],
        [31, 2024, null, null, null, false, true],
        [32, 2025, 90, null, null, true, false],
        [33, 2026, 100, 80, 500, false, false],
    ])
    // 左端の年齢より前の実績も落とさない
    assert.equal(lifePlanChartPoints(rows, past, 33)[0].age, 32)
    assert.deepEqual(lifePlanChartPoints([], past, 25), [])
})
