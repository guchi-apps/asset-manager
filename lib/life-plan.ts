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
    /** 手入力するセルの年（西暦）の範囲 */
    minYear: 1900,
    maxYear: 2300,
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
    /**
     * 年額（円）。始まった年（今年より前なら今年）の額。0以上。
     * null なら家計簿の給与の実績から求める（今年度は見込み、来年度以降は前年×(1+昇給率)。#1830）
     */
    amount: number | null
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
    /** 運用利回り（年・%） */
    returnRate: number
    /** 物価上昇率（年・%） */
    inflationRate: number
    incomes: LifePlanIncome[]
    expenses: LifePlanExpense[]
    housing: LifePlanHousing[]
    children: LifePlanChild[]
    events: LifePlanEvent[]
    /**
     * キャッシュフロー表のセルを手で入れた金額（円）。`項目キー（LifePlanLine.key）→ 西暦年 → 円`。
     * 計算値の代わりにその年・項目の値として使う（昇給・物価連動は掛けない）。年は西暦で持ち、生年を変えても動かさない
     */
    cellOverrides: Record<string, Record<string, number>>
    /** 過去の年の実績を手で入れた値（円）。`西暦年 → 項目`。入れた項目は資産の記録・家計簿の自動集計より優先する */
    pastEntries: Record<string, LifePlanPastEntry>
}

/**
 * 過去の年度の実績の項目。借入は正の値。入れていない項目は含めない。
 * `salary`（給与＋賞与）と `otherIncome`（一時収入）は #1812 で足した。`income` は収入計を直接入れる口（旧データも読める）
 */
export const PAST_ENTRY_KEYS = ["salary", "otherIncome", "income", "expense", "investment", "cash", "loan", "borrowed", "repaid", "invested", "gain", "loanStart", "investmentStart", "cashStart"] as const
export type PastEntryKey = (typeof PAST_ENTRY_KEYS)[number]
/** 過去の実績でマイナスを入れられる項目（積立の取り崩し・運用の損失・マイナスの残高。#1854・#1867） */
export const PAST_NEGATIVE_KEYS: ReadonlySet<string> = new Set(["invested", "gain", "investment", "cash", "investmentStart", "cashStart"])
export type LifePlanPastEntry = Partial<Record<PastEntryKey, number>> & {
    /** 支出の行（`LifePlanLine.key`: 生活費・住居費・子ども）ごとの実績（円）。入れた行だけ持つ */
    lines?: Record<string, number>
    /** 年度の「確定」で入った値の印（項目名、支出の行は `line:<行キー>`）。「解除」で消す対象（#1867） */
    confirmed?: string[]
}

/** 実績列のセル1つの入力先。`entry` は `pastEntries[年]` の項目、`line` は支出の行（`LifePlanLine.key`） */
export type PastField = { kind: "entry"; key: PastEntryKey } | { kind: "line"; key: string }

export const DEFAULT_LIFE_PLAN: LifePlanData = {
    endAge: 95,
    returnRate: 3,
    inflationRate: 1,
    incomes: [],
    expenses: [],
    housing: [],
    children: [],
    events: [],
    cellOverrides: {},
    pastEntries: {},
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
            amount: raw.amount === null ? null : normalizeAmount(raw.amount, false),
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

/** 手入力した過去の実績のうち、整数の西暦年・読める金額（0以上）だけ残す */
function normalizePastEntries(value: unknown, lineKeys: ReadonlySet<string>): Record<string, LifePlanPastEntry> {
    if (!isRecord(value)) return {}
    const result: Record<string, LifePlanPastEntry> = {}
    for (const [year, entry] of Object.entries(value)) {
        const y = Number(year)
        if (!Number.isInteger(y) || y < LIFE_PLAN_LIMITS.minYear || y > LIFE_PLAN_LIMITS.maxYear || !isRecord(entry)) continue
        const kept: LifePlanPastEntry = {}
        for (const key of PAST_ENTRY_KEYS) {
            const n = entry[key] == null || entry[key] === "" ? null : toNumber(entry[key])
            if (n != null) kept[key] = normalizeAmount(n, PAST_NEGATIVE_KEYS.has(key))
        }
        // 行ごとの実績は、いまある支出の行だけ残す（項目を削除したら値も消える）
        if (isRecord(entry.lines)) {
            const lines: Record<string, number> = {}
            for (const [k, amount] of Object.entries(entry.lines)) {
                const n = amount == null || amount === "" ? null : toNumber(amount)
                if (lineKeys.has(k) && n != null) lines[k] = normalizeAmount(n, false)
            }
            if (Object.keys(lines).length > 0) kept.lines = lines
        }
        // 確定の印は、値が残っているものだけ
        if (Array.isArray(entry.confirmed)) {
            const marks = [...new Set(entry.confirmed)].filter((m): m is string =>
                typeof m === "string" && (m.startsWith("line:") ? kept.lines?.[m.slice(5)] != null : PAST_ENTRY_KEYS.some((k) => k === m && kept[k] != null)))
            if (marks.length > 0) kept.confirmed = marks
        }
        if (Object.keys(kept).length > 0) result[String(y)] = kept
    }
    return result
}

/**
 * DBのJSON・画面からの入力を、試算できる形へ揃える。読めない値は既定値に倒す。
 * #1768 より前の保存データ（昇給率・物価連動・住居・子どもが無い）もこのまま読める。
 */
/** 借入・投資・現金のブロックのセルを手入力するときの `cellOverrides` のキー（#1839） */
export const FLOW_OVERRIDE_KEYS = ["flow:borrowed", "flow:repaid", "flow:invested", "flow:gain", "flow:loanEnd", "flow:investmentEnd", "flow:cashEnd"] as const
export type FlowOverrideKey = (typeof FLOW_OVERRIDE_KEYS)[number]
/** マイナスを入れられる行（積立の取り崩し・運用の損失・マイナスの残高） */
const NEGATIVE_FLOW_KEYS: ReadonlySet<string> = new Set(["flow:invested", "flow:gain", "flow:investmentEnd", "flow:cashEnd"])
export function allowsNegativeCell(key: string): boolean {
    return NEGATIVE_FLOW_KEYS.has(key)
}

/** キャッシュフロー表の借入・投資・現金の行の、手入力が無いときの値（円） */
export function flowComputedValue(row: LifePlanRow, key: string): number {
    switch (key) {
        case "flow:borrowed": return row.borrowed
        case "flow:repaid": return row.repaid
        case "flow:invested": return row.invested
        case "flow:gain": return row.gain
        case "flow:loanEnd": return row.loan
        case "flow:investmentEnd": return row.investment
        case "flow:cashEnd": return row.cash
        default: return row.values[key] ?? 0
    }
}

/** 手入力したセルのうち、いまある項目（収入・支出・住居費・子ども）と借入・投資・現金の行の、整数の西暦年のものだけ残す */
function normalizeCellOverrides(value: unknown, plan: Pick<LifePlanData, "incomes" | "expenses" | "housing" | "children">): Record<string, Record<string, number>> {
    if (!isRecord(value)) return {}
    const keys = new Set<string>([
        ...FLOW_OVERRIDE_KEYS,
        ...plan.incomes.map((s) => `income:${s.id}`),
        ...plan.expenses.map((s) => `expense:${s.id}`),
        ...(plan.housing.length > 0 ? ["housing"] : []),
        ...plan.children.map((c) => `child:${c.id}`),
    ])
    const result: Record<string, Record<string, number>> = {}
    for (const [key, years] of Object.entries(value)) {
        if (!keys.has(key) || !isRecord(years)) continue
        const kept: Record<string, number> = {}
        for (const [year, amount] of Object.entries(years)) {
            const y = Number(year)
            const n = toNumber(amount)
            if (!Number.isInteger(y) || y < LIFE_PLAN_LIMITS.minYear || y > LIFE_PLAN_LIMITS.maxYear || n == null) continue
            kept[String(y)] = normalizeAmount(n, allowsNegativeCell(key))
        }
        if (Object.keys(kept).length > 0) result[key] = kept
    }
    return result
}

export function normalizeLifePlan(value: unknown, currentYear: number = new Date().getFullYear()): LifePlanData {
    if (!isRecord(value)) return { ...DEFAULT_LIFE_PLAN }
    const endAge = clamp(normalizeAge(value.endAge, DEFAULT_LIFE_PLAN.endAge), 1, LIFE_PLAN_LIMITS.maxAge)
    const incomes = normalizeIncomes(value.incomes)
    const expenses = normalizeExpenses(value.expenses)
    const housing = normalizeHousing(value.housing, endAge)
    const children = normalizeChildren(value.children, currentYear)
    return {
        endAge,
        returnRate: normalizeRate(value.returnRate, DEFAULT_LIFE_PLAN.returnRate),
        inflationRate: normalizeRate(value.inflationRate, DEFAULT_LIFE_PLAN.inflationRate),
        incomes,
        expenses,
        housing,
        children,
        events: normalizeEvents(value.events),
        cellOverrides: normalizeCellOverrides(value.cellOverrides, { incomes, expenses, housing, children }),
        pastEntries: normalizePastEntries(value.pastEntries, new Set<string>([...expenses.map((x) => `expense:${x.id}`), ...(housing.length > 0 ? ["housing"] : []), ...children.map((c) => `child:${c.id}`), "eventExpense"])),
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
    /** 年末の純資産（投資＋現金−借入。家は資産に載せない） */
    balance: number
    /** 年末の投資の評価額 */
    investment: number
    /** 年末の現金・預金 */
    cash: number
    /** 年末の借入の残高（正の値） */
    loan: number
    /** その年に借りた額（住宅購入のローン） */
    borrowed: number
    /** その年の返済のうち元本（現在の借入・住宅ローン）。支出には入れず、現金と借入が同額減る */
    repaid: number
    /** その年の住宅ローンの利息（住居費の支出に含む） */
    interest: number
    /** 現金から投資へ移した額（マイナスは投資の取り崩し） */
    invested: number
    /** 投資額（期初の評価額＋積立。年度末評価額 = 投資額 + 運用益） */
    investAmount: number
    /** その年のイベントの名前（住宅購入を含む） */
    events: string[]
    /** 項目ごとの金額（`LifePlanLine.key` → 円） */
    values: Record<string, number>
    /** 子どもの年齢（`children` の並び。生まれる前は null） */
    childAges: (number | null)[]
}

export interface LifePlanStart {
    investment: number
    cash: number
    /** 借入の残高（正の値） */
    loan: number
}

export interface LifePlanSimulation {
    startAge: number
    /** 試算の起点（今年の期初）の投資・現金・借入 */
    start: LifePlanStart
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
    /** いまの投資・現金・借入の実績（資産の記録）。無ければ起点の資産をすべて投資として扱う */
    startActual?: LifePlanStart | null
    /** 支出の年額が null の項目に使う値（家計簿の生活費の実績） */
    actualLiving?: number | null
    /**
     * 家計簿の収入の実績（#1830）。金額を空にした収入項目の基準と、今年度のその他収入の実績ぶんに使う。
     * `previousYearSalary` は去年度の給与（手入力を重ねた値）、`months` は今年度・去年度の期間ごとの収入
     */
    ledgerIncome?: { previousYearSalary: number | null; months: readonly LedgerMonthIncome[] }
    plan: LifePlanData
}

function pct(rate: number): string {
    return `${Math.round(rate * 100) / 100}%`
}

/** 試算の起点（今年の期初）の投資・現金・借入。資産の実績をそのまま使い、実績が無いときは純資産をすべて投資として扱う */
export function resolveStart(fallbackAssets: number | null, actual: LifePlanStart | null | undefined): LifePlanStart {
    if (actual) return { investment: actual.investment, cash: actual.cash, loan: actual.loan }
    return { investment: fallbackAssets ?? 0, cash: 0, loan: 0 }
}

/** 元利均等のローンを1年（12か月）進める。返済は月次で、利息は残高にその月の月利を掛ける */
function stepLoanYear(balance: number, annualRatePercent: number, monthlyPayment: number): { balance: number; interest: number; principal: number } {
    const r = annualRatePercent / 100 / 12
    let bal = balance
    let interest = 0
    let principal = 0
    for (let m = 0; m < 12 && bal > 0.5; m++) {
        const i = bal * r
        const p = Math.min(bal, monthlyPayment - i)
        interest += i
        principal += p
        bal -= p
    }
    return { balance: Math.max(0, bal), interest, principal }
}

/** 今年から最終年齢の年まで、1年ごとに項目別の収支と年末の投資・現金・借入を出す */
export function simulateLifePlan(input: SimulateInput): LifePlanSimulation {
    const { birthYear, retirementAge, currentYear, plan } = input
    const startAge = currentYear - birthYear
    const growth = plan.returnRate / 100
    const inflation = plan.inflationRate / 100
    const actualLiving = input.actualLiving ?? 0
    const start = resolveStart(input.fallbackAssets, input.startActual)
    let investment = start.investment
    let cash = start.cash
    const existingLoan = start.loan
    // 自動のとき、現金はいまの額を下限にし、超えた分を投資へ回す
    const cashFloor = Math.max(0, start.cash)
    const houseLoans = new Map<string, number>()
    // 借入・返済の手入力と年度末残高の手入力による、計算値からの借入残高のずれ（翌年度へ持ち越す）
    let loanAdjust = 0

    const lines: LifePlanLine[] = [
        ...plan.incomes.map((s) => ({ key: `income:${s.id}`, label: s.name, group: "income" as const, note: s.growthRate !== 0 ? `昇給${pct(s.growthRate)}` : undefined })),
        { key: "eventIncome", label: "その他収入", group: "income" },
        ...plan.expenses.map((s) => ({
            key: `expense:${s.id}`,
            label: s.name,
            group: "expense" as const,
            note: s.amount == null ? "実績" : s.inflate ? "物価連動" : undefined,
        })),
        ...(plan.housing.length > 0 ? [{ key: "housing", label: "住居費", group: "expense" as const }] : []),
        ...plan.children.map((c) => ({ key: `child:${c.id}`, label: `${c.name} 生活・教育費`, group: "expense" as const })),
        { key: "eventExpense", label: "その他支出", group: "expense" },
    ]

    const rows: LifePlanRow[] = []
    for (let age = Math.max(0, startAge); age <= plan.endAge; age++) {
        const year = birthYear + age
        const priceFactor = Math.pow(1 + inflation, age - startAge)
        const values: Record<string, number> = {}
        const inRange = (s: { fromAge: number; toAge: number }) => s.fromAge <= age && age <= s.toAge

        for (const s of plan.incomes) {
            if (s.amount == null) {
                // 実績から求める（#1830）: 今年度は見込み、来年度以降は前年×(1+昇給率)
                const base = forecastCurrentSalary(input.ledgerIncome?.months ?? [], currentYear, input.ledgerIncome?.previousYearSalary ?? null, s.growthRate)
                values[`income:${s.id}`] = inRange(s) ? base * Math.pow(1 + s.growthRate / 100, age - startAge) : 0
                continue
            }
            values[`income:${s.id}`] = inRange(s) ? s.amount * Math.pow(1 + s.growthRate / 100, age - Math.max(s.fromAge, startAge)) : 0
        }
        for (const s of plan.expenses) {
            values[`expense:${s.id}`] = inRange(s) ? (s.amount ?? actualLiving) * (s.inflate ? priceFactor : 1) : 0
        }
        const events = plan.events.filter((e) => e.age === age)
        const eventNames = events.map((e) => e.name)
        let borrowed = 0
        let repaid = 0
        let interest = 0
        if (plan.housing.length > 0) {
            let housing = 0
            for (const h of plan.housing) {
                if (h.kind === "rent") {
                    housing += h.fromAge <= age && age <= h.toAge ? h.monthlyRent * 12 : 0
                    continue
                }
                const principal = Math.max(0, h.price - h.downPayment)
                if (age === h.fromAge) {
                    // 頭金・諸費用は現金から。ローンの元本は購入代金として直接払われる（現金は動かない）
                    housing += h.downPayment + (h.price * h.costRate) / 100
                    if (h.loanYears === 0) housing += principal
                    else {
                        borrowed += principal
                        houseLoans.set(h.id, principal)
                    }
                    eventNames.push("住宅購入")
                }
                const bal = houseLoans.get(h.id) ?? 0
                if (h.loanYears > 0 && bal > 0 && h.fromAge <= age && age < h.fromAge + h.loanYears) {
                    const monthly = annualLoanPayment(principal, h.loanRate, h.loanYears) / 12
                    const step = stepLoanYear(bal, h.loanRate, monthly)
                    houseLoans.set(h.id, step.balance)
                    interest += step.interest
                    repaid += step.principal
                    housing += step.interest
                }
                if (h.fromAge <= age && age <= h.toAge) housing += h.upkeep * priceFactor
            }
            values.housing = housing
        }
        const childAges = plan.children.map((c) => (year >= c.birthYear ? year - c.birthYear : null))
        plan.children.forEach((c, i) => {
            const childAge = childAges[i]
            values[`child:${c.id}`] = childAge == null ? 0 : childCostAt(c, childAge) * priceFactor
            if (childAge === 0) eventNames.push(`${c.name}誕生`)
        })
        // その他収入: 今年度は家計簿の給与・賞与以外の実績にイベントの収入を足し、来年度以降はイベントの収入だけ（#1830）
        values.eventIncome =
            events.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0) + (age === startAge ? currentYearOtherIncome(input.ledgerIncome?.months ?? [], currentYear) : 0)
        values.eventExpense = events.filter((e) => e.amount < 0).reduce((sum, e) => sum - e.amount, 0)

        // 手入力したセルは計算値の代わりに使う（丸めと合計の前に差し込む。住宅ローンの元本返済・残高は計算値のまま）
        for (const [key, years] of Object.entries(plan.cellOverrides)) {
            const manual = years[String(year)]
            if (manual != null && key in values) values[key] = manual
        }
        for (const key of Object.keys(values)) values[key] = Math.round(values[key])
        const income = lines.filter((l) => l.group === "income").reduce((sum, l) => sum + (values[l.key] ?? 0), 0)
        const expense = lines.filter((l) => l.group === "expense").reduce((sum, l) => sum + (values[l.key] ?? 0), 0)

        // 借入・投資・現金の手入力（#1839）。借入・返済は差分を借入残高へ持ち越し、返済は現金も動かす
        const flow = (key: FlowOverrideKey): number | undefined => plan.cellOverrides[key]?.[String(year)]
        const borrowedManual = flow("flow:borrowed")
        if (borrowedManual != null) {
            loanAdjust += borrowedManual - borrowed
            borrowed = borrowedManual
        }
        const repaidManual = flow("flow:repaid")
        if (repaidManual != null) {
            loanAdjust -= repaidManual - repaid
            repaid = repaidManual
        }

        // 運用益は投資にだけ付く（手入力があればその額）。収支・返済は現金で受け、積立額（自動は下限超過分）だけ投資へ移す
        const openingInvestment = investment
        const gainManual = flow("flow:gain")
        const gain = gainManual ?? (investment > 0 ? investment * growth : 0)
        investment += gain
        cash += income - expense - repaid
        const investedManual = flow("flow:invested")
        let invested: number
        if (investedManual != null) {
            invested = investedManual
            cash -= invested
            investment += invested
            if (cash < 0) {
                // 現金が足りなければ投資を取り崩して0に戻す
                investment += cash
                invested += cash
                cash = 0
            }
        } else {
            invested = cash - cashFloor
            investment += invested
            cash = cashFloor
        }
        let loan = Math.max(0, Math.round(existingLoan + [...houseLoans.values()].reduce((sum, v) => sum + v, 0) + loanAdjust))
        const loanEndManual = flow("flow:loanEnd")
        if (loanEndManual != null) {
            loanAdjust += loanEndManual - loan
            loan = loanEndManual
        }
        // 年度末の手入力は、その年の計算値の代わりに使い、翌年度の期初へ引き継ぐ
        investment = flow("flow:investmentEnd") ?? Math.round(investment)
        cash = flow("flow:cashEnd") ?? Math.round(cash)
        rows.push({
            year,
            age,
            income,
            expense,
            gain: Math.round(gain),
            balance: investment + cash - loan,
            investment,
            cash,
            loan,
            borrowed: Math.round(borrowed),
            repaid: Math.round(repaid),
            interest: Math.round(interest),
            invested: Math.round(invested),
            investAmount: Math.round(openingInvestment) + Math.round(invested),
            events: eventNames,
            values,
            childAges,
        })
    }

    const peak = rows.reduce<LifePlanRow | null>((best, row) => (best == null || row.balance > best.balance ? row : best), null)
    return {
        startAge,
        start,
        lines,
        rows,
        atRetirement: retirementAge == null ? null : rows.find((r) => r.age === retirementAge) ?? null,
        peak,
        last: rows.at(-1) ?? null,
        depletion: rows.find((r) => r.balance < 0) ?? null,
    }
}

/* ---------------- 年度（4月開始・3月締め。#1812） ---------------- */

/** 家計簿を実績の参考に出す最初の年度（単一ユーザー運用のため固定。これより前は家計簿の収入・支出・差額の行を出さない。#1848） */
export const LEDGER_FIRST_FISCAL_YEAR = 2026

/** 年度の始まりの月。家計簿の年（`lib/ledger-period.ts` の `FISCAL_START_MONTH`）と同じ4月 */
export const FISCAL_START_MONTH = 4

/** `YYYY-MM-DD`（JST）の日が属する年度。1〜3月は前の年の年度 */
export function fiscalYearOfDay(day: string): number {
    const year = Number(day.slice(0, 4))
    return Number(day.slice(5, 7)) >= FISCAL_START_MONTH ? year : year - 1
}

/** 家計簿の収入のうち「給与」として数える大分類の名前（賞与を含む。#1812）。名前を変えると一時収入へ回る */
export const SALARY_CATEGORY_NAMES: readonly string[] = ["給与", "賞与"]

/** 家計簿の年度ごとの収入・支出（実績列に使う）。収入計・支出計は家計簿の収入・支出と一致する（特別な支出を含む） */
export interface LedgerYearActual {
    /** 年度（4月分〜翌3月分） */
    year: number
    /** 給与＋賞与 */
    salary: number
    /** 収入のうち給与・賞与以外 */
    otherIncome: number
    /** 支出（特別な支出を含む） */
    expense: number
}

/** 家計簿の期間（月）ごとの収入。今年度の見込みを出すのに使う（#1830） */
export interface LedgerMonthIncome {
    /** 期間の終了日 `YYYY-MM-DD`。年度と年度内の何番目かはこの日で決める */
    end: string
    salary: number
    otherIncome: number
}

/** 年度の初めから数えた月の位置（4月=0〜3月=11） */
function fiscalMonthIndex(day: string): number {
    return (Number(day.slice(5, 7)) - FISCAL_START_MONTH + 12) % 12
}

/**
 * 今年度の給与の見込み（円）。今年度の実績（来ている期間まで）に、去年度のまだ来ていない期間の実績×(1+昇給率)を足す。
 * 今年度の実績が無ければ去年度の給与×(1+昇給率)、それも無ければ0。
 */
export function forecastCurrentSalary(months: readonly LedgerMonthIncome[], currentYear: number, previousYearSalary: number | null, growthRate: number): number {
    const factor = 1 + growthRate / 100
    const current = months.filter((m) => fiscalYearOfDay(m.end) === currentYear)
    const previous = months.filter((m) => fiscalYearOfDay(m.end) === currentYear - 1)
    if (current.length === 0 || previous.length === 0) {
        return current.length > 0 ? current.reduce((sum, m) => sum + m.salary, 0) : (previousYearSalary ?? 0) * factor
    }
    const done = new Set(current.map((m) => fiscalMonthIndex(m.end)))
    const rest = previous.filter((m) => !done.has(fiscalMonthIndex(m.end))).reduce((sum, m) => sum + m.salary, 0)
    return current.reduce((sum, m) => sum + m.salary, 0) + rest * factor
}

/** 今年度の家計簿の収入のうち、給与・賞与以外の実績 */
export function currentYearOtherIncome(months: readonly LedgerMonthIncome[], currentYear: number): number {
    return months.filter((m) => fiscalYearOfDay(m.end) === currentYear).reduce((sum, m) => sum + m.otherIncome, 0)
}

/** 家計簿の年度の集計から、給与（給与＋賞与の大分類）・一時収入（それ以外）・支出に分ける */
export function ledgerYearActual(year: number, summary: { income: number; expense: number; incomeByCategory: readonly { name: string; amount: number }[] }): LedgerYearActual {
    const salary = summary.incomeByCategory.filter((c) => SALARY_CATEGORY_NAMES.includes(c.name)).reduce((sum, c) => sum + c.amount, 0)
    return { year, salary, otherIncome: summary.income - salary, expense: summary.expense }
}

/* ---------------- 過去の実績（資産の記録の年度末残高） ---------------- */

/** 過去の年度末（3月末）の投資・現金・借入（実績）。キャッシュフロー表に灰色の列で並べる */
export interface LifePlanActualPoint {
    /** 年度 */
    year: number
    /** 自動集計も手入力も無い項目は null */
    investment: number | null
    cash: number | null
    /** 借入（クレジットカード含む）。正の値 */
    loan: number | null
    /** 借入の実績（借入・返済の元本・積立・運用益。手入力だけ。無ければ null）。#1854 */
    borrowed: number | null
    repaid: number | null
    invested: number | null
    gain: number | null
    netWorth: number | null
    /** 年度の給与（給与＋賞与）・一時収入・収入計・支出。家計簿の自動集計か手入力。どちらも無ければ null */
    salary: number | null
    otherIncome: number | null
    income: number | null
    expense: number | null
    /** 家計簿の年度の収入・支出（参考。収入計・支出計との差額を出すのに使う）。家計簿に集計が無ければ null（#1834） */
    ledgerIncome: number | null
    ledgerExpense: number | null
    /** 支出の行ごとに手入力した実績（`LifePlanLine.key` → 円）。入れていない行は含めない */
    lines: Record<string, number>
    /** 手入力が無いとき、支出計から他の行を引いて自動で入れた行（生活費の行。`LifePlanLine.key` → 円）。#1849 */
    autoLines: Record<string, number>
    /** 手入力した値を使っている項目 */
    manual: PastEntryKey[]
    /** 期初（年度の初めの残高）。手入力 → 前年度末。純資産は3つがそろったとき（#1867） */
    loanStart: number | null
    investmentStart: number | null
    cashStart: number | null
    netWorthStart: number | null
}

/** 資産の記録から集計した年度末の値（手入力を重ねる前） */
export type AutoActualPoint = Pick<LifePlanActualPoint, "year" | "investment" | "cash" | "loan" | "netWorth">

/** 過去年度の投資の年度末評価額。手入力 → 期初（手入力か前年度末）から導出（積立か運用益あり）→ 資産の記録の順。列に出ない年度も使う（#1854） */
function pastInvestmentEnd(auto: readonly AutoActualPoint[], entries: LifePlanData["pastEntries"], year: number, depth: number = 0): number | null {
    const e = entries[String(year)]
    if (e?.investment != null) return e.investment
    if ((e?.gain != null || e?.invested != null) && depth < 5) {
        const start = e.investmentStart ?? pastInvestmentEnd(auto, entries, year - 1, depth + 1)
        if (start != null) return start + (e.invested ?? 0) + (e.gain ?? 0)
    }
    return auto.find((p) => p.year === year)?.investment ?? null
}

/** 過去年度の借入の年度末残高。手入力 → 資産の記録 → 記録が無い年度は期初＋借入−返済（借入か返済あり。#1867） */
function pastLoanEnd(auto: readonly AutoActualPoint[], entries: LifePlanData["pastEntries"], year: number, depth: number = 0): number | null {
    const e = entries[String(year)]
    const recorded = e?.loan ?? auto.find((p) => p.year === year)?.loan
    if (recorded != null) return recorded
    if ((e?.borrowed != null || e?.repaid != null) && depth < 5) {
        const start = e.loanStart ?? pastLoanEnd(auto, entries, year - 1, depth + 1)
        if (start != null) return Math.max(0, start + (e.borrowed ?? 0) - (e.repaid ?? 0))
    }
    return null
}

/**
 * 資産の記録の年度末残高・家計簿の年度集計（自動）に、手入力した過去の実績を重ねる。
 * 今年度（`currentYear`）の前の `maxYears` 年度を、記録が無くても空の列として必ず返す。
 * 収入計は、手入力の `income` があればそれ、無ければ給与＋一時収入（どちらか一方でもあれば）。
 * 支出は、手入力の `expense` → 行ごとの手入力（`lines`。その他支出 `eventExpense` を含む）が `eventExpense` 以外に1つでもあればその合計（家計簿が無いときは `eventExpense` だけでもその合計。#1845） → 家計簿の年間支出（#1821・#1834）。
 * 家計簿の収入・支出は参考として `ledgerIncome`・`ledgerExpense` に別に持つ（収入計・支出計は入力した項目の合計で、家計簿とは差額で見比べる）。
 */
export function mergePastActuals(
    auto: readonly AutoActualPoint[],
    entries: LifePlanData["pastEntries"],
    currentYear: number,
    maxYears: number = 2,
    ledger: readonly LedgerYearActual[] = [],
    /** 生活費の行（`LifePlanLine.key`）。手入力が無い年度は、支出計から他の行を引いた残りを入れる（#1849） */
    livingKey?: string
): LifePlanActualPoint[] {
    // 記録の有無によらず、今年度の前の maxYears 年度を必ず並べる（列が無い年度は入力口も無くなるため）
    const years = Array.from({ length: maxYears }, (_, i) => currentYear - maxYears + i)
    return years
        .map((year) => {
            const a = auto.find((p) => p.year === year)
            const l = ledger.find((p) => p.year === year)
            const e = entries[String(year)] ?? {}
            const manual = PAST_ENTRY_KEYS.filter((k) => e[k] != null)
            const lines = e.lines ?? {}
            const lineValues = Object.values(lines)
            // その他支出（eventExpense）だけの手入力は、家計簿の支出計に含まれる内訳の補正なので、支出計を置き換えない（#1845）
            const hasMainLine = Object.keys(lines).some((k) => k !== "eventExpense")
            // 年度末評価額は、手入力が無く積立か運用益があるとき「期初＋積立＋運用益」（投資額＋運用益）で出す（#1854）
            const investment = pastInvestmentEnd(auto, entries, year)
            const cash = e.cash ?? a?.cash ?? null
            const loan = pastLoanEnd(auto, entries, year)
            const derivedInvestment = e.investment == null && investment !== (a?.investment ?? null)
            const derivedLoan = e.loan == null && loan !== (a?.loan ?? null)
            const balanceEdited = e.investment != null || derivedInvestment || e.cash != null || e.loan != null || derivedLoan
            const investmentStart = e.investmentStart ?? pastInvestmentEnd(auto, entries, year - 1)
            const cashStart = e.cashStart ?? entries[String(year - 1)]?.cash ?? auto.find((p) => p.year === year - 1)?.cash ?? null
            const loanStart = e.loanStart ?? pastLoanEnd(auto, entries, year - 1)
            const netWorthStart = investmentStart != null && cashStart != null && loanStart != null ? investmentStart + cashStart - loanStart : null
            // 残高を手で変えたときは、3つがそろったときだけ純資産を出し直す（記録の純資産とずれるため）
            const netWorth = balanceEdited ? (investment != null && cash != null && loan != null ? investment + cash - loan : null) : (a?.netWorth ?? null)
            const salary = e.salary ?? l?.salary ?? null
            const otherIncome = e.otherIncome ?? l?.otherIncome ?? null
            const income = e.income ?? (salary != null || otherIncome != null ? (salary ?? 0) + (otherIncome ?? 0) : null)
            // 家計簿を使い始める前の年度は取り込み済みの値が不完全なので、参考行には出さない（#1848）
            const showLedger = l != null && year >= LEDGER_FIRST_FISCAL_YEAR
            const ledgerIncome = showLedger ? l.salary + l.otherIncome : null
            // 生活費は「支出計−住居費・子ども・その他支出…」。特別な支出を別の行へ分けても、支出計は変わらない（#1849）
            const baseExpense = e.expense ?? l?.expense ?? null
            const otherLinesSum = Object.entries(lines).reduce((sum, [k, v]) => (k === livingKey ? sum : sum + v), 0)
            const livingResidual = livingKey != null && lines[livingKey] == null && baseExpense != null ? Math.max(0, baseExpense - otherLinesSum) : null
            const autoLines: Record<string, number> = livingKey != null && livingResidual != null ? { [livingKey]: livingResidual } : {}
            const expense = e.expense ?? (livingResidual != null ? otherLinesSum + livingResidual : lineValues.length > 0 && (hasMainLine || l == null) ? lineValues.reduce((a, b) => a + b, 0) : (l?.expense ?? null))
            return { year, investment, cash, loan, borrowed: e.borrowed ?? null, repaid: e.repaid ?? null, invested: e.invested ?? null, gain: e.gain ?? null, netWorth, salary, otherIncome, income, ledgerIncome, ledgerExpense: showLedger ? l.expense : null, expense, lines, autoLines, manual, loanStart, investmentStart, cashStart, netWorthStart }
        })
}

/* ---------------- 実績の手入力・確定（#1867） ---------------- */

/** 実績列のそのセルに出る値（円）。無ければ null */
export function pastFieldValue(point: LifePlanActualPoint, field: PastField): number | null {
    if (field.kind === "line") return point.lines[field.key] ?? point.autoLines[field.key] ?? null
    return point[field.key]
}

function withPastEntry(entries: LifePlanData["pastEntries"], year: number, entry: LifePlanPastEntry): LifePlanData["pastEntries"] {
    const next = { ...entries }
    if (entry.lines && Object.keys(entry.lines).length === 0) delete entry.lines
    if (entry.confirmed && entry.confirmed.length === 0) delete entry.confirmed
    if (Object.keys(entry).length === 0) delete next[String(year)]
    else next[String(year)] = entry
    return next
}

/** 実績のセル1つを保存する（null で消す）。自分で直した値になるので、確定の印は外す */
export function setPastValue(entries: LifePlanData["pastEntries"], year: number, field: PastField, amount: number | null): LifePlanData["pastEntries"] {
    const entry: LifePlanPastEntry = { ...entries[String(year)] }
    if (field.kind === "line") {
        const lines = { ...entry.lines }
        if (amount == null) delete lines[field.key]
        else lines[field.key] = amount
        entry.lines = lines
    } else if (amount == null) delete entry[field.key]
    else entry[field.key] = amount
    const mark = field.kind === "line" ? `line:${field.key}` : field.key
    if (entry.confirmed) entry.confirmed = entry.confirmed.filter((m) => m !== mark)
    return withPastEntry(entries, year, entry)
}

/**
 * 実績の列にいま出ている自動集計・計算値を、手入力の値として固定する。手入力済みの項目は触らない。
 * 収入計・支出計は項目の合計なので項目の側を固定し、生活費の行が無く支出計が家計簿に追従する年度だけ支出計を固定する。
 * 期初は、手入力できるいちばん古い列（`oldest`）だけ固定する。固定するものが無ければ `entries` をそのまま返す
 */
export function confirmPastYear(entries: LifePlanData["pastEntries"], point: LifePlanActualPoint, options: { oldest: boolean; livingKey?: string }): LifePlanData["pastEntries"] {
    const current = entries[String(point.year)] ?? {}
    const entry: LifePlanPastEntry = { ...current }
    const marks: string[] = []
    const keys: PastEntryKey[] = ["salary", "otherIncome", "investment", "cash", "loan"]
    if (options.oldest) keys.push("loanStart", "investmentStart", "cashStart")
    const followsLedger = options.livingKey == null && !Object.keys(current.lines ?? {}).some((k) => k !== "eventExpense")
    if (followsLedger) keys.push("expense")
    for (const key of keys) {
        const value = point[key]
        if (entry[key] != null || value == null) continue
        entry[key] = value
        marks.push(key)
    }
    for (const [key, value] of Object.entries(point.autoLines)) {
        if (entry.lines?.[key] != null) continue
        entry.lines = { ...entry.lines, [key]: value }
        marks.push(`line:${key}`)
    }
    if (marks.length === 0) return entries
    entry.confirmed = [...(current.confirmed ?? []), ...marks]
    return withPastEntry(entries, point.year, entry)
}

/** 「確定」で入った値だけを消して、自動集計・計算に戻す */
export function unconfirmPastYear(entries: LifePlanData["pastEntries"], year: number): LifePlanData["pastEntries"] {
    const entry: LifePlanPastEntry = { ...entries[String(year)] }
    const lines = { ...entry.lines }
    for (const mark of entry.confirmed ?? []) {
        if (mark.startsWith("line:")) delete lines[mark.slice(5)]
        else delete entry[mark as PastEntryKey]
    }
    entry.lines = lines
    delete entry.confirmed
    return withPastEntry(entries, year, entry)
}

/* ---------------- グラフ（生涯の収支と資産残高） ---------------- */

export interface LifePlanChartPoint {
    age: number
    year: number
    収入: number | null
    支出: number | null
    資産残高: number | null
    events: string[]
    /** 左端の年齢からそろえるための空白行（値が無い）。ツールチップは出さない */
    blank?: boolean
    /** 今年度より前の実績（表の実績列の収入計・支出計） */
    actual?: boolean
}

/**
 * グラフの点。試算の行の左に、`startAge` からの年度を足す。そのうち過去の実績がある年度は収入・支出を入れ（#1868）、
 * 無い年度は空白にする。資産残高は試算の行だけが持つ。
 */
export function lifePlanChartPoints(
    rows: readonly Pick<LifePlanRow, "age" | "year" | "income" | "expense" | "balance" | "events">[],
    past: readonly Pick<LifePlanActualPoint, "year" | "income" | "expense">[],
    startAge: number
): LifePlanChartPoint[] {
    if (rows.length === 0) return []
    const first = rows[0]
    const recorded = past.filter((p) => p.year < first.year && (p.income != null || p.expense != null))
    const from = Math.min(startAge, ...recorded.map((p) => first.age - (first.year - p.year)))
    const before: LifePlanChartPoint[] = []
    for (let age = from; age < first.age; age++) {
        const year = first.year - (first.age - age)
        const p = recorded.find((x) => x.year === year)
        before.push({ age, year, 収入: p?.income ?? null, 支出: p?.expense ?? null, 資産残高: null, events: [], ...(p ? { actual: true } : { blank: true }) })
    }
    return [...before, ...rows.map((r) => ({ age: r.age, year: r.year, 収入: r.income, 支出: r.expense, 資産残高: r.balance, events: r.events }))]
}

/**
 * 資産の内訳の月次推移（`end` は期間の終了日）から、今年度より前の各年度の年度末（3月分の期間）の値を
 * 最大 `maxYears` 年度ぶん（古い順）取り出す。年度は期間の終了日の月で決め、1〜3月は前の年の年度（#1812）。
 * 資産の期間は常に給料日区切りなので、家計簿が暦月のときは締め日が給料日のぶんだけずれうる
 */
export function yearEndActuals(
    points: readonly { end: string; isCurrent: boolean; values: { investment: number; emergency: number; savings: number; living: number; liability: number; creditCard: number }; netWorth: number }[],
    currentYear: number,
    maxYears: number = 3
): AutoActualPoint[] {
    const byYear = new Map<number, AutoActualPoint>()
    for (const p of points) {
        const year = fiscalYearOfDay(p.end)
        if (p.isCurrent || year >= currentYear) continue
        const v = p.values
        // 同じ年度は後ろ（期間末が遅い＝3月分）の点で上書きする
        byYear.set(year, {
            year,
            investment: Math.round(v.investment),
            cash: Math.round(v.emergency + v.savings + v.living),
            loan: Math.round(v.liability + v.creditCard),
            netWorth: Math.round(p.netWorth),
        })
    }
    return [...byYear.values()].sort((a, b) => a.year - b.year).slice(-maxYears)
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
    /** 収入の大分類ごとの金額。あれば給与（給与＋賞与）を分けて出す（#1812） */
    incomeByCategory?: readonly { name: string; amount: number }[]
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
    /** 収入のうち給与（給与＋賞与）の年額。収入の大分類が渡されていなければ null */
    annualSalary: number | null
    annualExpense: number | null
    expenseByCategory: LedgerCategoryTotal[]
    months: number
} {
    const used = periods.filter((p) => p.income !== 0 || p.expense !== 0)
    if (used.length === 0) return { annualIncome: null, annualSalary: null, annualExpense: null, expenseByCategory: [], months: 0 }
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
    const salary = used.reduce((sum, p) => sum + (p.incomeByCategory ?? []).filter((c) => SALARY_CATEGORY_NAMES.includes(c.name)).reduce((acc, c) => acc + c.amount, 0), 0)
    return {
        annualIncome: Math.round(income * scale),
        annualSalary: used.some((p) => p.incomeByCategory) ? Math.round(salary * scale) : null,
        annualExpense: Math.round(expense * scale),
        expenseByCategory,
        months: used.length,
    }
}

/** 住居費とみなす大分類（名前に「住」を含む大分類） */
export function resolveHousingCategoryIds(categories: readonly LedgerCategoryTotal[]): number[] {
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
export function firstYearBreakdown(sim: LifePlanSimulation): { income: number; otherIncome: number; living: number; housing: number } | null {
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
    return { income, otherIncome: row.values.eventIncome ?? 0, living, housing: row.values.housing ?? 0 }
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
        ["借入", ...sim.rows.map((r) => man(r.borrowed))],
        ["利息", ...sim.rows.map((r) => man(r.interest))],
        ["運用益", ...sim.rows.map((r) => man(r.gain))],
        ["投資額（期初評価額＋積立）", ...sim.rows.map((r) => man(r.investAmount))],
        ["借入の期末残高", ...sim.rows.map((r) => man(r.loan))],
        ["借入の元本返済", ...sim.rows.map((r) => man(r.repaid))],
        ["投資への積立", ...sim.rows.map((r) => man(r.invested))],
        ["投資の期末評価額", ...sim.rows.map((r) => man(r.investment))],
        ["現金の期末残高", ...sim.rows.map((r) => man(r.cash))],
        ["年末資産（純資産）", ...sim.rows.map((r) => man(r.balance))],
    ]
    return out.map((cols) => cols.map(esc).join(",")).join("\n")
}
