/**
 * カテゴリ別の月ごとの推移（Issue #1270）。DBに触らない純関数。
 * 期間ごとの集計（`summarizeLedger` の結果）から、大分類・中分類ごとの金額の並びを作る。
 */
import { sortByCategoryOrder, type CategoryTotal } from "@/lib/ledger-summary"

export interface TrendSeriesPoint {
    label: string
    expenseByCategory: CategoryTotal[]
    incomeByCategory: CategoryTotal[]
}

export interface CategoryTrendRow {
    /** 大分類は "<id>"、中分類は "<親id>/<id>"。未分類・中分類なしは "none"・"<親id>/direct" */
    key: string
    name: string
    /** 期間（古い順）ごとの金額 */
    values: number[]
    /** 期間の数で割った平均（金額の無い期間も0として数える）。途中の期間を除く指定なら、それを除いた平均 */
    average: number
    children: CategoryTrendRow[]
    /** 推移の期間に記録が無いカテゴリを詳細に出すための行（#2032） */
    outOfRange?: boolean
}

function averageOf(values: number[]): number {
    return values.length === 0 ? 0 : Math.round(values.reduce((a, b) => a + b, 0) / values.length)
}

export interface TrendOptions {
    /** 最後の期間が途中（今日を含む）なら true。平均から外す（#1757） */
    partialLast?: boolean
}

/** 大分類ごとの行を、カテゴリ画面の並び順で返す。1期間にも出てこないカテゴリは含めない */
export function buildCategoryTrend(series: readonly TrendSeriesPoint[], kind: "expense" | "income", options: TrendOptions = {}): CategoryTrendRow[] {
    const completed = options.partialLast && series.length > 1 ? series.length - 1 : series.length
    const average = (values: number[]) => averageOf(values.slice(0, completed))
    const pick = (p: TrendSeriesPoint) => (kind === "expense" ? p.expenseByCategory : p.incomeByCategory)
    const tops = new Map<string, CategoryTotal>()
    for (const p of series) {
        for (const t of pick(p)) {
            const key = t.id == null ? "none" : String(t.id)
            const known = tops.get(key)
            if (!known) tops.set(key, { ...t, children: [...t.children] })
            else for (const c of t.children) if (!known.children.some((k) => k.id === c.id)) known.children.push(c)
        }
    }
    return sortByCategoryOrder([...tops.values()]).map((top) => {
        const topKey = top.id == null ? "none" : String(top.id)
        const totals = series.map((p) => pick(p).find((t) => (t.id == null ? "none" : String(t.id)) === topKey))
        const values = totals.map((t) => t?.amount ?? 0)
        const children = top.children.map((child) => {
            const cv = totals.map((t) => t?.children.find((c) => c.id === child.id)?.amount ?? 0)
            return {
                key: `${topKey}/${child.id ?? "direct"}`,
                name: child.name,
                values: cv,
                average: average(cv),
                children: [],
            }
        })
        return { key: topKey, name: top.name, values, average: average(values), children: children.length > 1 || (children.length === 1 && !children[0].key.endsWith("/direct")) ? children : [] }
    })
}

/**
 * 詳細に出す行。見直しは推移より古い期間も集計するため、そこから選んだカテゴリ（`picked`）が
 * 行に無いことがある。そのときは別のカテゴリに置き換えず、金額の無い行を返す（#2032）。
 * それ以外で行に無いとき（支出・収入の切り替えなど）は先頭の行。
 */
export function selectTrendRow(
    rows: readonly CategoryTrendRow[],
    selected: string | null,
    picked: { key: string; name: string } | null,
    periodCount: number
): CategoryTrendRow | null {
    const found = rows.find((r) => r.key === selected)
    if (found) return found
    if (picked && picked.key === selected && periodCount > 0) {
        return { key: picked.key, name: picked.name, values: Array<number>(periodCount).fill(0), average: 0, children: [], outOfRange: true }
    }
    return rows[0] ?? null
}

/** ヒートマップの色の段階（#1757）。0 は金額なし、1〜5 はそのカテゴリの平均と比べた多さ */
export function heatLevel(value: number, average: number): 0 | 1 | 2 | 3 | 4 | 5 {
    if (value <= 0) return 0
    if (average <= 0) return 5
    const ratio = value / average
    return ratio < 0.6 ? 1 : ratio < 0.9 ? 2 : ratio < 1.15 ? 3 : ratio < 1.5 ? 4 : 5
}

export interface UnusualCategory {
    key: string
    name: string
    /** 比べた期間（締まった最新の期間）の金額 */
    latest: number
    /** それより前の締まった期間の平均 */
    usual: number
    /** (latest - usual) / usual */
    rate: number
}

export interface UnusualOptions {
    /** 最後の期間が途中なら true。その1つ前（締まった最新の期間）を比べる */
    partialLast?: boolean
    /** いつもの金額がこれ未満のカテゴリは比べない（少額の振れを拾わないため） */
    minUsual?: number
    /** 増減の割合がこれ未満なら出さない */
    minRate?: number
    upLimit?: number
    downLimit?: number
}

/**
 * 締まった最新の期間が、それより前の期間の平均から大きく動いたカテゴリ（#1757）。
 * 途中の期間は比べない（月初に「¥0、平均より100%少ない」と出さないため）。
 */
export function findUnusualCategories(
    rows: readonly CategoryTrendRow[],
    options: UnusualOptions = {}
): { index: number; ups: UnusualCategory[]; downs: UnusualCategory[] } {
    const { partialLast = false, minUsual = 3000, minRate = 0.2, upLimit = 3, downLimit = 2 } = options
    const length = rows[0]?.values.length ?? 0
    const index = partialLast ? length - 2 : length - 1
    if (index < 1) return { index, ups: [], downs: [] }
    const all = rows
        .map((row) => {
            const usual = averageOf(row.values.slice(0, index))
            const latest = row.values[index] ?? 0
            return { key: row.key, name: row.name, latest, usual, rate: usual > 0 ? (latest - usual) / usual : 0 }
        })
        .filter((c) => c.usual >= minUsual && Math.abs(c.rate) >= minRate)
    return {
        index,
        ups: all.filter((c) => c.rate > 0).sort((a, b) => b.rate - a.rate).slice(0, upLimit),
        downs: all.filter((c) => c.rate < 0).sort((a, b) => a.rate - b.rate).slice(0, downLimit),
    }
}
