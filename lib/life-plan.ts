/**
 * ライフプラン（生涯収支計画。Issue #1758・#1768）の型・正規化・試算。
 *
 * 計画は1ユーザー1行の `LifePlan.data`（JSON）に持つ。生年・退職年齢は投資プロフィール（#397）と
 * 同じ `User.birthYear` / `User.retirementAge` を使い、ここには持たない（二重管理を避ける）。
 * 試算モデル・子どもの費用の目安の出典は `docs/life-plan.md`。
 *
 * 試算は簡易モデル:
 * - 1年単位。年末資産 = 前年末資産 + 運用益（前年末資産がプラスのときだけ）+ 収入 − 支出 ± イベント
 * - 収入は項目ごとの昇給率を、始まった年（今年より前なら今年）から複利で掛ける
 * - 支出（物価連動の項目・子ども・持ち家の維持費）は物価上昇率を今年から複利で掛ける。家賃・ローン返済・保険のような
 *   額が決まっているものは掛けない
 * - 税・社会保険は計算しない（収入は手取りで入れる前提）
 */

export const LIFE_PLAN_LIMITS = {
    /** 収入・支出・イベントそれぞれの行数の上限 */
    maxItems: 50,
    /** 住居・子どもの行数の上限 */
    maxHousing: 10,
    maxChildren: 10,
    maxNameLength: 40,
    maxAge: 120,
    /** 金額（円）の絶対値の上限。1000億円 */
    maxAmount: 100_000_000_000,
    minRate: -10,
    maxRate: 20,
    maxLoanYears: 50,
    /** AIの見積もりに渡す地域・補足の文字数 */
    maxRegionLength: 40,
    maxNoteLength: 500,
} as const

export interface LifePlanIncome {
    id: string
    name: string
    /** 年額（円）。始まった年（今年より前なら今年）の額。0以上 */
    amount: number
    fromAge: number
    toAge: number
    /** 昇給率（年・%）。毎年この割合で増える */
    growthRate: number
}

export interface LifePlanExpense {
    id: string
    name: string
    /** 年額（円）。null なら家計簿の生活費の実績（特別な支出・住居費を除く）を使う */
    amount: number | null
    fromAge: number
    toAge: number
    /** 物価上昇率を掛けるか */
    inflate: boolean
}

/** 住まい。賃貸か持ち家（購入）を、住む期間ごとに並べる */
export interface LifePlanHousing {
    id: string
    kind: "rent" | "own"
    /** 賃貸は住み始め、持ち家は購入する年齢 */
    fromAge: number
    /** 住み終わる年齢（持ち家の維持費はここまで） */
    toAge: number
    /** 賃貸: 月額の家賃（円） */
    monthlyRent: number
    /** 持ち家: 物件価格（円） */
    price: number
    /** 持ち家: 頭金（円） */
    downPayment: number
    /** 持ち家: 諸費用（物件価格に対する%） */
    costRate: number
    /** 持ち家: ローンの年数。0ならローンを組まない（頭金を除いた残りも購入の年に払う） */
    loanYears: number
    /** 持ち家: ローンの金利（年・%） */
    loanRate: number
    /** 持ち家: 維持費（固定資産税・修繕など。年額・円）。物価上昇率を掛ける */
    upkeep: number
}

export const CHILD_STAGES = ["infant", "preschool", "elementary", "juniorHigh", "high", "university"] as const
export type ChildStage = (typeof CHILD_STAGES)[number]
export type SchoolCourse = "public" | "private"
export type UniversityCourse = "national" | "privateArts" | "privateScience" | "none"

export interface LifePlanChild {
    id: string
    name: string
    /** 生まれた（生まれる予定の）年 */
    birthYear: number
    courses: {
        preschool: SchoolCourse
        elementary: SchoolCourse
        juniorHigh: SchoolCourse
        high: SchoolCourse
        university: UniversityCourse
    }
    /** 段階ごとの年額（生活費＋教育費・円）の上書き。無い段階は目安を使う */
    overrides: Partial<Record<ChildStage, number>>
}

export interface LifePlanEvent {
    id: string
    name: string
    age: number
    /** 円。プラスは収入（退職金など）、マイナスは支出（車の買い替えなど） */
    amount: number
}

export interface LifePlanData {
    /** 何歳まで試算するか */
    endAge: number
    /** 試算の起点の資産（円）。null なら実績の純資産（金融資産＋現金・預金−負債）を使う */
    currentAssets: number | null
    /** 運用利回り（年・%） */
    returnRate: number
    /** 物価上昇率（年・%） */
    inflationRate: number
    /** 住居費とみなす家計簿の大分類。null なら名前に「住」を含む大分類 */
    housingCategoryIds: number[] | null
    incomes: LifePlanIncome[]
    expenses: LifePlanExpense[]
    housing: LifePlanHousing[]
    children: LifePlanChild[]
    events: LifePlanEvent[]
}

export const DEFAULT_LIFE_PLAN: LifePlanData = {
    endAge: 95,
    currentAssets: null,
    returnRate: 3,
    inflationRate: 1,
    housingCategoryIds: null,
    incomes: [],
    expenses: [],
    housing: [],
    children: [],
    events: [],
}

/* ---------------- 子どもの費用の目安 ---------------- */

export const CHILD_STAGE_LABELS: Record<ChildStage, string> = {
    infant: "乳幼児（0〜2歳）",
    preschool: "未就学（3〜5歳）",
    elementary: "小学校（6〜11歳）",
    juniorHigh: "中学校（12〜14歳）",
    high: "高校（15〜17歳）",
    university: "大学（18〜21歳）",
}

export const SCHOOL_COURSE_LABELS: Record<SchoolCourse, string> = { public: "公立", private: "私立" }
export const UNIVERSITY_COURSE_LABELS: Record<UniversityCourse, string> = {
    national: "国公立",
    privateArts: "私立文系",
    privateScience: "私立理系",
    none: "進学しない",
}

/** 年齢から段階。対象外（生まれる前・22歳以上）は null */
export function childStageAt(age: number): ChildStage | null {
    if (age < 0) return null
    if (age <= 2) return "infant"
    if (age <= 5) return "preschool"
    if (age <= 11) return "elementary"
    if (age <= 14) return "juniorHigh"
    if (age <= 17) return "high"
    if (age <= 21) return "university"
    return null
}

/** 教育費以外の養育費（食費・衣類・医療・おこづかいなど）の目安（年額・円）。大学は自宅から通う前提 */
const CHILD_LIVING: Record<ChildStage, number> = {
    infant: 600_000,
    preschool: 700_000,
    elementary: 800_000,
    juniorHigh: 950_000,
    high: 900_000,
    university: 600_000,
}

/** 学習費（学校・塾・習い事）の目安（年額・円）。文部科学省「子供の学習費調査」（令和3年度）を万円で丸めた値 */
const SCHOOL_EDUCATION: Record<"preschool" | "elementary" | "juniorHigh" | "high", Record<SchoolCourse, number>> = {
    preschool: { public: 170_000, private: 310_000 },
    elementary: { public: 350_000, private: 1_670_000 },
    juniorHigh: { public: 540_000, private: 1_440_000 },
    high: { public: 510_000, private: 1_050_000 },
}

/** 大学の在学費用（年額）と入学費用（初年度だけ）。日本政策金融公庫「教育費負担の実態調査」（令和3年度）を丸めた値 */
const UNIVERSITY_EDUCATION: Record<UniversityCourse, { annual: number; admission: number }> = {
    national: { annual: 1_040_000, admission: 670_000 },
    privateArts: { annual: 1_520_000, admission: 820_000 },
    privateScience: { annual: 1_830_000, admission: 890_000 },
    none: { annual: 0, admission: 0 },
}

/** 段階の年額の目安（生活費＋教育費・今の物価）。大学へ進学しないなら大学の段階は0 */
export function childStageEstimate(stage: ChildStage, courses: LifePlanChild["courses"]): number {
    switch (stage) {
        case "infant":
            return CHILD_LIVING.infant
        case "preschool":
        case "elementary":
        case "juniorHigh":
        case "high":
            return CHILD_LIVING[stage] + SCHOOL_EDUCATION[stage][courses[stage]]
        case "university":
            return courses.university === "none" ? 0 : CHILD_LIVING.university + UNIVERSITY_EDUCATION[courses.university].annual
    }
}

/** 段階の年額（上書きがあればそれ） */
export function childStageAmount(child: LifePlanChild, stage: ChildStage): number {
    return child.overrides[stage] ?? childStageEstimate(stage, child.courses)
}

/** その年齢の子どもにかかる年額（今の物価）。大学の初年度は入学費用を足す */
export function childCostAt(child: LifePlanChild, age: number): number {
    const stage = childStageAt(age)
    if (stage == null) return 0
    const base = childStageAmount(child, stage)
    return age === 18 ? base + UNIVERSITY_EDUCATION[child.courses.university].admission : base
}

/** 進路の短い説明。「公立→私立文系」のように、全部同じなら1つにまとめる */
export function describeCourses(courses: LifePlanChild["courses"]): string {
    const schools = (["preschool", "elementary", "juniorHigh", "high"] as const).map((s) => courses[s])
    const school = schools.every((c) => c === schools[0]) ? SCHOOL_COURSE_LABELS[schools[0]] : schools.map((c) => SCHOOL_COURSE_LABELS[c].slice(0, 2)).join("・")
    return `${school}→${courses.university === "none" ? "大学なし" : UNIVERSITY_COURSE_LABELS[courses.university]}`
}

/* ---------------- 住宅ローン ---------------- */

/** 元利均等返済の年額（月々の返済×12）。金利0なら元本を均等に割る */
export function annualLoanPayment(principal: number, ratePercent: number, years: number): number {
    if (principal <= 0 || years <= 0) return 0
    const n = years * 12
    const r = ratePercent / 100 / 12
    const monthly = r === 0 ? principal / n : (principal * r) / (1 - Math.pow(1 + r, -n))
    return monthly * 12
}

/* ---------------- 正規化 ---------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function toNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim() !== "") {
        const n = Number(value)
        return Number.isFinite(n) ? n : null
    }
    return null
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value))
}

function normalizeAge(value: unknown, fallback: number): number {
    const n = toNumber(value)
    return n == null ? fallback : clamp(Math.round(n), 0, LIFE_PLAN_LIMITS.maxAge)
}

function normalizeAmount(value: unknown, allowNegative: boolean): number {
    const n = toNumber(value)
    if (n == null) return 0
    const max = LIFE_PLAN_LIMITS.maxAmount
    return clamp(Math.round(n), allowNegative ? -max : 0, max)
}

function normalizeRate(value: unknown, fallback: number, min: number = LIFE_PLAN_LIMITS.minRate): number {
    const n = toNumber(value)
    if (n == null) return fallback
    // 小数第2位まで（3.25% など）
    return Math.round(clamp(n, min, LIFE_PLAN_LIMITS.maxRate) * 100) / 100
}

function normalizeName(value: unknown): string {
    return typeof value === "string" ? value.trim().slice(0, LIFE_PLAN_LIMITS.maxNameLength) : ""
}

function normalizeId(value: unknown, index: number, prefix: string): string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : `${prefix}${index + 1}`
}

/** id の重複を、後ろの行に連番を付けて解く（編集・削除を id で行うため） */
function uniqueIds<T extends { id: string }>(items: T[]): T[] {
    const seen = new Set<string>()
    return items.map((item) => {
        let id = item.id
        for (let n = 2; seen.has(id); n++) id = `${item.id}-${n}`
        seen.add(id)
        return id === item.id ? item : { ...item, id }
    })
}

function records(value: unknown, max: number): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter(isRecord).slice(0, max) : []
}

function ageRange(raw: Record<string, unknown>, defaultTo?: number): { fromAge: number; toAge: number } {
    const fromAge = normalizeAge(raw.fromAge, 0)
    const toAge = normalizeAge(raw.toAge, defaultTo ?? fromAge)
    return { fromAge: Math.min(fromAge, toAge), toAge: Math.max(fromAge, toAge) }
}

function normalizeIncomes(value: unknown): LifePlanIncome[] {
    const items = records(value, LIFE_PLAN_LIMITS.maxItems)
        .map((raw, index) => ({
            id: normalizeId(raw.id, index, "i"),
            name: normalizeName(raw.name),
            amount: normalizeAmount(raw.amount, false),
            ...ageRange(raw),
            growthRate: normalizeRate(raw.growthRate, 0),
        }))
        .filter((s) => s.name !== "")
    return uniqueIds(items)
}

function normalizeExpenses(value: unknown): LifePlanExpense[] {
    const items = records(value, LIFE_PLAN_LIMITS.maxItems)
        .map((raw, index) => ({
            id: normalizeId(raw.id, index, "x"),
            name: normalizeName(raw.name),
            amount: raw.amount === null ? null : normalizeAmount(raw.amount, false),
            ...ageRange(raw),
            // #1768 より前の支出はすべて物価上昇率を掛けていた
            inflate: typeof raw.inflate === "boolean" ? raw.inflate : true,
        }))
        .filter((s) => s.name !== "")
    return uniqueIds(items)
}

function normalizeHousing(value: unknown, endAge: number): LifePlanHousing[] {
    const items = records(value, LIFE_PLAN_LIMITS.maxHousing).map((raw, index) => {
        const kind = raw.kind === "own" ? "own" : "rent"
        const price = normalizeAmount(raw.price, false)
        return {
            id: normalizeId(raw.id, index, "h"),
            kind,
            ...ageRange(raw, endAge),
            monthlyRent: normalizeAmount(raw.monthlyRent, false),
            price,
            downPayment: Math.min(price, normalizeAmount(raw.downPayment, false)),
            costRate: normalizeRate(raw.costRate, 0, 0),
            loanYears: clamp(Math.round(toNumber(raw.loanYears) ?? 0), 0, LIFE_PLAN_LIMITS.maxLoanYears),
            loanRate: normalizeRate(raw.loanRate, 0, 0),
            upkeep: normalizeAmount(raw.upkeep, false),
        } satisfies LifePlanHousing
    })
    return uniqueIds(items).sort((a, b) => a.fromAge - b.fromAge)
}

function schoolCourse(value: unknown): SchoolCourse {
    return value === "private" ? "private" : "public"
}

function universityCourse(value: unknown): UniversityCourse {
    return value === "privateArts" || value === "privateScience" || value === "none" ? value : "national"
}

function normalizeChildren(value: unknown, currentYear: number): LifePlanChild[] {
    const items = records(value, LIFE_PLAN_LIMITS.maxChildren)
        .map((raw, index) => {
            const courses = isRecord(raw.courses) ? raw.courses : {}
            const overridesRaw = isRecord(raw.overrides) ? raw.overrides : {}
            const overrides: Partial<Record<ChildStage, number>> = {}
            for (const stage of CHILD_STAGES) {
                if (toNumber(overridesRaw[stage]) != null) overrides[stage] = normalizeAmount(overridesRaw[stage], false)
            }
            const birth = toNumber(raw.birthYear)
            return {
                id: normalizeId(raw.id, index, "c"),
                name: normalizeName(raw.name),
                birthYear: birth == null ? currentYear : clamp(Math.round(birth), 1900, 2200),
                courses: {
                    preschool: schoolCourse(courses.preschool),
                    elementary: schoolCourse(courses.elementary),
                    juniorHigh: schoolCourse(courses.juniorHigh),
                    high: schoolCourse(courses.high),
                    university: universityCourse(courses.university),
                },
                overrides,
            }
        })
        .filter((c) => c.name !== "")
    return uniqueIds(items)
}

function normalizeEvents(value: unknown): LifePlanEvent[] {
    const events = records(value, LIFE_PLAN_LIMITS.maxItems)
        .map((raw, index) => ({
            id: normalizeId(raw.id, index, "e"),
            name: normalizeName(raw.name),
            age: normalizeAge(raw.age, 0),
            amount: normalizeAmount(raw.amount, true),
        }))
        .filter((e) => e.name !== "")
    return uniqueIds(events)
}

function normalizeCategoryIds(value: unknown): number[] | null {
    if (!Array.isArray(value)) return null
    const ids = value.map(toNumber).filter((n): n is number => n != null && Number.isInteger(n) && n > 0)
    return [...new Set(ids)].slice(0, LIFE_PLAN_LIMITS.maxItems)
}

/**
 * DBのJSON・画面からの入力を、試算できる形へ揃える。読めない値は既定値に倒す。
 * #1768 より前の保存データ（昇給率・物価連動・住居・子どもが無い）もこのまま読める。
 */
export function normalizeLifePlan(value: unknown, currentYear: number = new Date().getFullYear()): LifePlanData {
    if (!isRecord(value)) return { ...DEFAULT_LIFE_PLAN }
    const assets = value.currentAssets == null || value.currentAssets === "" ? null : toNumber(value.currentAssets)
    const endAge = clamp(normalizeAge(value.endAge, DEFAULT_LIFE_PLAN.endAge), 1, LIFE_PLAN_LIMITS.maxAge)
    return {
        endAge,
        currentAssets: assets == null ? null : normalizeAmount(assets, true),
        returnRate: normalizeRate(value.returnRate, DEFAULT_LIFE_PLAN.returnRate),
        inflationRate: normalizeRate(value.inflationRate, DEFAULT_LIFE_PLAN.inflationRate),
        housingCategoryIds: normalizeCategoryIds(value.housingCategoryIds),
        incomes: normalizeIncomes(value.incomes),
        expenses: normalizeExpenses(value.expenses),
        housing: normalizeHousing(value.housing, endAge),
        children: normalizeChildren(value.children, currentYear),
        events: normalizeEvents(value.events),
    }
}

/* ---------------- 試算 ---------------- */

/** キャッシュフロー表の1行（項目） */
export interface LifePlanLine {
    /** `income:<id>`・`expense:<id>`・`housing`・`child:<id>`・`eventIncome`・`eventExpense` */
    key: string
    label: string
    group: "income" | "expense"
    /** 項目名の横に添える補足（「昇給2%」「物価連動」など） */
    note?: string
}

export interface LifePlanRow {
    year: number
    age: number
    /** その年の収入（収入の計画＋プラスのイベント） */
    income: number
    /** その年の支出（生活費・住居・子ども・マイナスのイベントの絶対値） */
    expense: number
    /** 運用益（前年末資産がプラスのときだけ） */
    gain: number
    /** 年末の資産 */
    balance: number
    /** その年のイベントの名前（住宅購入を含む） */
    events: string[]
    /** 項目ごとの金額（`LifePlanLine.key` → 円） */
    values: Record<string, number>
    /** 子どもの年齢（`children` の並び。生まれる前は null） */
    childAges: (number | null)[]
}

export interface LifePlanSimulation {
    startAge: number
    lines: LifePlanLine[]
    rows: LifePlanRow[]
    /** 退職年齢の年の行。退職年齢が無い・範囲外なら null */
    atRetirement: LifePlanRow | null
    /** 年末資産が最大の行 */
    peak: LifePlanRow | null
    last: LifePlanRow | null
    /** 年末資産が初めてマイナスになった行。尽きなければ null */
    depletion: LifePlanRow | null
}

export interface SimulateInput {
    birthYear: number
    retirementAge: number | null
    currentYear: number
    /** 計画の起点の資産が null のときに使う値（実績の純資産） */
    fallbackAssets: number | null
    /** 支出の年額が null の項目に使う値（家計簿の生活費の実績） */
    actualLiving?: number | null
    plan: LifePlanData
}

function pct(rate: number): string {
    return `${Math.round(rate * 100) / 100}%`
}

/** 住居のその年の費用と、その年に購入があるか */
function housingCostAt(h: LifePlanHousing, age: number, priceFactor: number): { cost: number; purchase: boolean } {
    if (h.kind === "rent") return { cost: h.fromAge <= age && age <= h.toAge ? h.monthlyRent * 12 : 0, purchase: false }
    let cost = 0
    const purchase = age === h.fromAge
    const principal = Math.max(0, h.price - h.downPayment)
    if (purchase) {
        cost += h.downPayment + (h.price * h.costRate) / 100
        if (h.loanYears === 0) cost += principal
    }
    if (h.loanYears > 0 && h.fromAge <= age && age < h.fromAge + h.loanYears) cost += annualLoanPayment(principal, h.loanRate, h.loanYears)
    if (h.fromAge <= age && age <= h.toAge) cost += h.upkeep * priceFactor
    return { cost, purchase }
}

/** 今年から最終年齢の年まで、1年ごとに項目別の収支と年末資産を出す */
export function simulateLifePlan(input: SimulateInput): LifePlanSimulation {
    const { birthYear, retirementAge, currentYear, plan } = input
    const startAge = currentYear - birthYear
    const growth = plan.returnRate / 100
    const inflation = plan.inflationRate / 100
    const actualLiving = input.actualLiving ?? 0
    let balance = plan.currentAssets ?? input.fallbackAssets ?? 0

    const lines: LifePlanLine[] = [
        ...plan.incomes.map((s) => ({ key: `income:${s.id}`, label: s.name, group: "income" as const, note: s.growthRate !== 0 ? `昇給${pct(s.growthRate)}` : undefined })),
        { key: "eventIncome", label: "一時収入", group: "income" },
        ...plan.expenses.map((s) => ({
            key: `expense:${s.id}`,
            label: s.name,
            group: "expense" as const,
            note: s.amount == null ? "実績" : s.inflate ? "物価連動" : undefined,
        })),
        ...(plan.housing.length > 0 ? [{ key: "housing", label: "住居費", group: "expense" as const }] : []),
        ...plan.children.map((c) => ({ key: `child:${c.id}`, label: `${c.name} 生活・教育費`, group: "expense" as const })),
        { key: "eventExpense", label: "一時支出", group: "expense" },
    ]

    const rows: LifePlanRow[] = []
    for (let age = Math.max(0, startAge); age <= plan.endAge; age++) {
        const year = birthYear + age
        const priceFactor = Math.pow(1 + inflation, age - startAge)
        const values: Record<string, number> = {}
        const inRange = (s: { fromAge: number; toAge: number }) => s.fromAge <= age && age <= s.toAge

        for (const s of plan.incomes) {
            values[`income:${s.id}`] = inRange(s) ? s.amount * Math.pow(1 + s.growthRate / 100, age - Math.max(s.fromAge, startAge)) : 0
        }
        for (const s of plan.expenses) {
            values[`expense:${s.id}`] = inRange(s) ? (s.amount ?? actualLiving) * (s.inflate ? priceFactor : 1) : 0
        }
        const events = plan.events.filter((e) => e.age === age)
        const eventNames = events.map((e) => e.name)
        if (plan.housing.length > 0) {
            let housing = 0
            for (const h of plan.housing) {
                const { cost, purchase } = housingCostAt(h, age, priceFactor)
                housing += cost
                if (purchase) eventNames.push("住宅購入")
            }
            values.housing = housing
        }
        const childAges = plan.children.map((c) => (year >= c.birthYear ? year - c.birthYear : null))
        plan.children.forEach((c, i) => {
            const childAge = childAges[i]
            values[`child:${c.id}`] = childAge == null ? 0 : childCostAt(c, childAge) * priceFactor
            if (childAge === 0) eventNames.push(`${c.name}誕生`)
        })
        values.eventIncome = events.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0)
        values.eventExpense = events.filter((e) => e.amount < 0).reduce((sum, e) => sum - e.amount, 0)

        for (const key of Object.keys(values)) values[key] = Math.round(values[key])
        const income = lines.filter((l) => l.group === "income").reduce((sum, l) => sum + (values[l.key] ?? 0), 0)
        const expense = lines.filter((l) => l.group === "expense").reduce((sum, l) => sum + (values[l.key] ?? 0), 0)
        const gain = balance > 0 ? balance * growth : 0
        balance = Math.round(balance + gain + income - expense)
        rows.push({ year, age, income, expense, gain: Math.round(gain), balance, events: eventNames, values, childAges })
    }

    const peak = rows.reduce<LifePlanRow | null>((best, row) => (best == null || row.balance > best.balance ? row : best), null)
    return {
        startAge,
        lines,
        rows,
        atRetirement: retirementAge == null ? null : rows.find((r) => r.age === retirementAge) ?? null,
        peak,
        last: rows.at(-1) ?? null,
        depletion: rows.find((r) => r.balance < 0) ?? null,
    }
}

/* ---------------- 実績との比較 ---------------- */

export interface LedgerCategoryTotal {
    id: number | null
    name: string
    /** 年額（円） */
    amount: number
}

/** 家計簿の期間ごとの集計のうち、実績に使う部分（`LedgerSummary` の一部） */
export interface LedgerPeriodTotals {
    income: number
    expense: number
    /** 特別な支出（実績の支出からは除く） */
    expenseSpecial: number
    expenseByCategory: readonly LedgerCategoryTotal[]
    /** `expenseByCategory` のうち特別な支出の分（実績の大分類別の額からも除く） */
    expenseSpecialByCategory?: readonly LedgerCategoryTotal[]
}

/**
 * 直近の期間（古い順・今の期間を除く）から年額の実績を出す。取引の無い期間は数えず、
 * 12期間に満たないときは、ある期間の平均を期間数ぶんに引き伸ばして年額にそろえる。
 */
export function aggregateLedgerActuals(periods: readonly LedgerPeriodTotals[]): {
    annualIncome: number | null
    annualExpense: number | null
    expenseByCategory: LedgerCategoryTotal[]
    months: number
} {
    const used = periods.filter((p) => p.income !== 0 || p.expense !== 0)
    if (used.length === 0) return { annualIncome: null, annualExpense: null, expenseByCategory: [], months: 0 }
    const scale = periods.length / used.length
    const income = used.reduce((sum, p) => sum + p.income, 0)
    const expense = used.reduce((sum, p) => sum + p.expense - p.expenseSpecial, 0)
    const byCategory = new Map<string, LedgerCategoryTotal>()
    for (const p of used) {
        for (const c of p.expenseByCategory) {
            const key = c.id == null ? "none" : String(c.id)
            const current = byCategory.get(key) ?? { id: c.id, name: c.name, amount: 0 }
            current.amount += c.amount
            byCategory.set(key, current)
        }
        // 総額（expense）は特別な支出を除いているので、大分類別も同じ基準にそろえる
        for (const c of p.expenseSpecialByCategory ?? []) {
            const key = c.id == null ? "none" : String(c.id)
            const current = byCategory.get(key) ?? { id: c.id, name: c.name, amount: 0 }
            current.amount -= c.amount
            byCategory.set(key, current)
        }
    }
    const expenseByCategory = [...byCategory.values()]
        .map((c) => ({ ...c, amount: Math.round(c.amount * scale) }))
        .filter((c) => c.amount !== 0)
        .sort((a, b) => b.amount - a.amount)
    return { annualIncome: Math.round(income * scale), annualExpense: Math.round(expense * scale), expenseByCategory, months: used.length }
}

/** 住居費とみなす大分類。指定が無ければ名前に「住」を含む大分類 */
export function resolveHousingCategoryIds(plan: Pick<LifePlanData, "housingCategoryIds">, categories: readonly LedgerCategoryTotal[]): number[] {
    if (plan.housingCategoryIds != null) return plan.housingCategoryIds
    return categories.filter((c) => c.id != null && c.name.includes("住")).map((c) => c.id as number)
}

/** 家計簿の実績を、住居費と生活費（住居費以外の通常の支出）に分ける */
export function splitActualExpense(
    annualExpense: number | null,
    categories: readonly LedgerCategoryTotal[],
    housingIds: readonly number[]
): { housing: number | null; living: number | null } {
    if (annualExpense == null) return { housing: null, living: null }
    const ids = new Set(housingIds)
    const housing = categories.filter((c) => c.id != null && ids.has(c.id)).reduce((sum, c) => sum + c.amount, 0)
    return { housing, living: Math.max(0, annualExpense - housing) }
}

/** 計画の1年目を、実績と並べる区分（収入・生活費とその他・住居費）に分ける */
export function firstYearBreakdown(sim: LifePlanSimulation): { income: number; living: number; housing: number } | null {
    const row = sim.rows[0]
    if (!row) return null
    let income = 0
    let living = 0
    for (const line of sim.lines) {
        const value = row.values[line.key] ?? 0
        if (line.key === "eventIncome" || line.key === "eventExpense" || line.key === "housing") continue
        if (line.group === "income") income += value
        else living += value
    }
    return { income, living, housing: row.values.housing ?? 0 }
}

/* ---------------- 表示 ---------------- */

/** 「1,234万円」「1億2,345万円」。1万円未満は四捨五入する。マイナスは「−1,234万円」 */
export function formatManYen(yen: number): string {
    const man = Math.round(yen / 10_000)
    const abs = Math.abs(man)
    const oku = Math.floor(abs / 10_000)
    const rest = abs % 10_000
    const text = oku > 0 ? `${oku.toLocaleString("ja-JP")}億${rest > 0 ? `${rest.toLocaleString("ja-JP")}万` : ""}円` : `${abs.toLocaleString("ja-JP")}万円`
    return man < 0 ? `−${text}` : text
}

/** 万円の入力値（小数可）を円にする。読めなければ null */
export function manToYen(value: string): number | null {
    const n = toNumber(value.replace(/,/g, ""))
    return n == null ? null : Math.round(n * 10_000)
}

/** 円を万円の入力値（小数第1位まで）にする */
export function yenToManInput(yen: number | null): string {
    if (yen == null) return ""
    return String(Math.round(yen / 1_000) / 10)
}

/** キャッシュフロー表のCSV（単位: 万円）。1行目が年、2行目が本人の年齢 */
export function lifePlanCsv(sim: LifePlanSimulation, childNames: readonly string[]): string {
    const man = (yen: number) => String(Math.round(yen / 10_000))
    const esc = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)
    const out: string[][] = [
        ["年", ...sim.rows.map((r) => String(r.year))],
        ["本人の年齢", ...sim.rows.map((r) => String(r.age))],
        ...childNames.map((name, i) => [`${name}の年齢`, ...sim.rows.map((r) => (r.childAges[i] == null ? "" : String(r.childAges[i])))]),
        ["イベント", ...sim.rows.map((r) => r.events.join("・"))],
        ...sim.lines.filter((l) => l.group === "income").map((l) => [l.label, ...sim.rows.map((r) => man(r.values[l.key] ?? 0))]),
        ["収入計", ...sim.rows.map((r) => man(r.income))],
        ...sim.lines.filter((l) => l.group === "expense").map((l) => [l.label, ...sim.rows.map((r) => man(r.values[l.key] ?? 0))]),
        ["支出計", ...sim.rows.map((r) => man(r.expense))],
        ["年間収支", ...sim.rows.map((r) => man(r.income - r.expense))],
        ["運用益", ...sim.rows.map((r) => man(r.gain))],
        ["年末資産", ...sim.rows.map((r) => man(r.balance))],
    ]
    return out.map((cols) => cols.map(esc).join(",")).join("\n")
}
