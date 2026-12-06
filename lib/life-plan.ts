/**
 * ライフプラン（生涯収支計画。Issue #1758）の型・正規化・試算。
 *
 * 計画は1ユーザー1行の `LifePlan.data`（JSON）に持つ。生年・退職年齢は投資プロフィール（#397）と
 * 同じ `User.birthYear` / `User.retirementAge` を使い、ここには持たない（二重管理を避ける）。
 *
 * 試算は簡易モデル:
 * - 1年単位。年末資産 = 前年末資産 + 運用益（前年末資産がプラスのときだけ）+ 収入 − 支出 ± イベント
 * - 物価上昇率は支出の計画にだけ複利で掛ける（収入・イベントは入力した額のまま）
 * - 税・社会保険は計算しない（収入は手取りで入れる前提）
 */

export const LIFE_PLAN_LIMITS = {
    /** 収入・支出・イベントそれぞれの行数の上限 */
    maxItems: 50,
    maxNameLength: 40,
    maxAge: 120,
    /** 金額（円）の絶対値の上限。1000億円 */
    maxAmount: 100_000_000_000,
    minRate: -10,
    maxRate: 20,
} as const

export interface LifePlanStream {
    id: string
    name: string
    /** 年額（円）。0以上 */
    amount: number
    fromAge: number
    toAge: number
}

export interface LifePlanEvent {
    id: string
    name: string
    age: number
    /** 円。プラスは収入（退職金など）、マイナスは支出（住宅購入など） */
    amount: number
}

export interface LifePlanData {
    /** 何歳まで試算するか */
    endAge: number
    /** 現在の金融資産（円）。null なら投資資産・口座の実績を使う */
    currentAssets: number | null
    /** 運用利回り（年・%） */
    returnRate: number
    /** 物価上昇率（年・%） */
    inflationRate: number
    incomes: LifePlanStream[]
    expenses: LifePlanStream[]
    events: LifePlanEvent[]
}

export const DEFAULT_LIFE_PLAN: LifePlanData = {
    endAge: 95,
    currentAssets: null,
    returnRate: 3,
    inflationRate: 1,
    incomes: [],
    expenses: [],
    events: [],
}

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

function normalizeRate(value: unknown, fallback: number): number {
    const n = toNumber(value)
    if (n == null) return fallback
    // 小数第2位まで（3.25% など）
    return Math.round(clamp(n, LIFE_PLAN_LIMITS.minRate, LIFE_PLAN_LIMITS.maxRate) * 100) / 100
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

function normalizeStreams(value: unknown, prefix: string): LifePlanStream[] {
    if (!Array.isArray(value)) return []
    const streams = value
        .filter(isRecord)
        .slice(0, LIFE_PLAN_LIMITS.maxItems)
        .map((raw, index) => {
            const fromAge = normalizeAge(raw.fromAge, 0)
            const toAge = normalizeAge(raw.toAge, fromAge)
            return {
                id: normalizeId(raw.id, index, prefix),
                name: normalizeName(raw.name),
                amount: normalizeAmount(raw.amount, false),
                fromAge: Math.min(fromAge, toAge),
                toAge: Math.max(fromAge, toAge),
            }
        })
        .filter((s) => s.name !== "")
    return uniqueIds(streams)
}

function normalizeEvents(value: unknown): LifePlanEvent[] {
    if (!Array.isArray(value)) return []
    const events = value
        .filter(isRecord)
        .slice(0, LIFE_PLAN_LIMITS.maxItems)
        .map((raw, index) => ({
            id: normalizeId(raw.id, index, "e"),
            name: normalizeName(raw.name),
            age: normalizeAge(raw.age, 0),
            amount: normalizeAmount(raw.amount, true),
        }))
        .filter((e) => e.name !== "")
    return uniqueIds(events)
}

/** DBのJSON・画面からの入力を、試算できる形へ揃える。読めない値は既定値に倒す */
export function normalizeLifePlan(value: unknown): LifePlanData {
    if (!isRecord(value)) return { ...DEFAULT_LIFE_PLAN }
    const assets = value.currentAssets == null || value.currentAssets === "" ? null : toNumber(value.currentAssets)
    return {
        endAge: clamp(normalizeAge(value.endAge, DEFAULT_LIFE_PLAN.endAge), 1, LIFE_PLAN_LIMITS.maxAge),
        currentAssets: assets == null ? null : normalizeAmount(assets, true),
        returnRate: normalizeRate(value.returnRate, DEFAULT_LIFE_PLAN.returnRate),
        inflationRate: normalizeRate(value.inflationRate, DEFAULT_LIFE_PLAN.inflationRate),
        incomes: normalizeStreams(value.incomes, "i"),
        expenses: normalizeStreams(value.expenses, "x"),
        events: normalizeEvents(value.events),
    }
}

export interface LifePlanRow {
    year: number
    age: number
    /** その年の収入（収入の計画＋プラスのイベント） */
    income: number
    /** その年の支出（物価上昇を掛けた支出の計画＋マイナスのイベントの絶対値） */
    expense: number
    /** 運用益（前年末資産がプラスのときだけ） */
    gain: number
    /** 年末の金融資産 */
    balance: number
    /** その年のイベントの名前 */
    events: string[]
}

export interface LifePlanSimulation {
    startAge: number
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
    /** 計画の現在の金融資産が null のときに使う値（実績） */
    fallbackAssets: number | null
    plan: LifePlanData
}

/** 今年から最終年齢の年まで、1年ごとに収支と年末資産を出す */
export function simulateLifePlan(input: SimulateInput): LifePlanSimulation {
    const { birthYear, retirementAge, currentYear, plan } = input
    const startAge = currentYear - birthYear
    const rows: LifePlanRow[] = []
    const growth = plan.returnRate / 100
    const inflation = plan.inflationRate / 100
    let balance = plan.currentAssets ?? input.fallbackAssets ?? 0

    for (let age = Math.max(0, startAge); age <= plan.endAge; age++) {
        const elapsed = age - startAge
        const inRange = (s: LifePlanStream) => s.fromAge <= age && age <= s.toAge
        const plannedIncome = plan.incomes.filter(inRange).reduce((sum, s) => sum + s.amount, 0)
        const priceFactor = Math.pow(1 + inflation, elapsed)
        const plannedExpense = plan.expenses.filter(inRange).reduce((sum, s) => sum + s.amount * priceFactor, 0)
        const events = plan.events.filter((e) => e.age === age)
        const eventIncome = events.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0)
        const eventExpense = events.filter((e) => e.amount < 0).reduce((sum, e) => sum - e.amount, 0)
        const gain = balance > 0 ? balance * growth : 0
        const income = Math.round(plannedIncome + eventIncome)
        const expense = Math.round(plannedExpense + eventExpense)
        balance = Math.round(balance + gain + income - expense)
        rows.push({
            year: birthYear + age,
            age,
            income,
            expense,
            gain: Math.round(gain),
            balance,
            events: events.map((e) => e.name),
        })
    }

    const peak = rows.reduce<LifePlanRow | null>((best, row) => (best == null || row.balance > best.balance ? row : best), null)
    return {
        startAge,
        rows,
        atRetirement: retirementAge == null ? null : rows.find((r) => r.age === retirementAge) ?? null,
        peak,
        last: rows.at(-1) ?? null,
        depletion: rows.find((r) => r.balance < 0) ?? null,
    }
}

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
