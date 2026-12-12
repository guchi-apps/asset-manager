import type { HistoryPoint } from "@/types/asset"
import { addCalendarDays, getCalendarDayKey } from "@/lib/valuation-day"

export interface PortfolioHistoryPerformance {
    dailyChange: number
    dailyChangeRate: number
    /** 7日前の記録との損益差（ホームの「損益 7日前比」。#1283） */
    weeklyChange: number
    monthlyChange: number
    monthlyChangeRate: number
}

function pointProfitAmount(p: HistoryPoint): number {
    const assets = Number((p.totalAssets ?? p.netWorth) ?? 0)
    const cost = Number(p.totalCost ?? 0)
    const realizedGain = Number(p.totalRealizedGain ?? 0)
    // 売却により含み損益が実現益へ移る（cost・assets が同時に動く）だけでは
    // 損益の実質的な増減ではないため、実現益を合算して打ち消す。
    return assets - cost + realizedGain
}

function pointDateKey(p: HistoryPoint): string {
    if (p.date && /^\d{4}-\d{2}-\d{2}/.test(p.date)) {
        return p.date.slice(0, 10)
    }
    const ts = typeof p.timestamp === "number" ? p.timestamp : NaN
    if (Number.isFinite(ts)) {
        return getCalendarDayKey(new Date(ts))
    }
    return ""
}


function sortHistoryPoints(points: HistoryPoint[]): HistoryPoint[] {
    return [...points].sort((a, b) => {
        const da = pointDateKey(a)
        const db = pointDateKey(b)
        if (da && db && da !== db) return da.localeCompare(db)
        const ta = typeof a.timestamp === "number" ? a.timestamp : new Date(da).getTime()
        const tb = typeof b.timestamp === "number" ? b.timestamp : new Date(db).getTime()
        return ta - tb
    })
}

/** date が YYYY-MM-DD 想定。最後の「threshold 以下」の点のインデックス。無ければ -1 */
function findLastIndexOnOrBeforeDate(sorted: HistoryPoint[], threshold: string): number {
    let lo = 0
    let hi = sorted.length - 1
    let ans = -1
    while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const d = pointDateKey(sorted[mid])
        if (d <= threshold) {
            ans = mid
            lo = mid + 1
        } else {
            hi = mid - 1
        }
    }
    return ans
}

/** 損益額の推移で比べる点（最新と、1日前・7日前・30日前の基準）。比べられない期間は undefined */
interface ReferencePoints {
    latest: HistoryPoint
    daily?: HistoryPoint
    weekly?: HistoryPoint
    monthly?: HistoryPoint
}

/**
 * 最新の記録日から暦日で1日・7日・30日さかのぼった日の、その日以前で最も新しい記録を選ぶ。
 * 1日前は該当が無ければ直前の記録で代用する（全体の「1日前比」の従来の挙動）。
 */
function resolveReferencePoints(historyData: HistoryPoint[] | undefined | null): ReferencePoints | null {
    if (!historyData?.length) return null
    const sorted = sortHistoryPoints(historyData)
    const lastIdx = sorted.length - 1
    const latest = sorted[lastIdx]
    const latestDate = pointDateKey(latest)
    if (!latestDate) return null

    let dailyRefIdx = findLastIndexOnOrBeforeDate(sorted, addCalendarDays(latestDate, -1))
    if (dailyRefIdx < 0 || dailyRefIdx >= lastIdx) {
        dailyRefIdx = lastIdx >= 1 ? lastIdx - 1 : -1
    }
    const pick = (idx: number) => (idx >= 0 && idx < lastIdx ? sorted[idx] : undefined)
    return {
        latest,
        daily: pick(dailyRefIdx),
        weekly: pick(findLastIndexOnOrBeforeDate(sorted, addCalendarDays(latestDate, -7))),
        monthly: pick(findLastIndexOnOrBeforeDate(sorted, addCalendarDays(latestDate, -30))),
    }
}

/**
 * ダッシュボード上部「1日前比」「30日前比」用。
 * 履歴時系列の損益額（totalAssets - totalCost）を、暦日ベースで揃えた参照日と比較する。
 */
export function computePortfolioPerformanceFromHistory(
    historyData: HistoryPoint[] | undefined | null
): PortfolioHistoryPerformance {
    const empty: PortfolioHistoryPerformance = {
        dailyChange: 0,
        dailyChangeRate: 0,
        weeklyChange: 0,
        monthlyChange: 0,
        monthlyChangeRate: 0,
    }
    const refs = resolveReferencePoints(historyData)
    if (!refs) return empty

    const latestProfit = pointProfitAmount(refs.latest)
    const changeAndRate = (ref: HistoryPoint | undefined) => {
        if (!ref) return { change: 0, rate: 0 }
        const refProfit = pointProfitAmount(ref)
        const change = latestProfit - refProfit
        return { change, rate: refProfit !== 0 ? (change / Math.abs(refProfit)) * 100 : 0 }
    }
    const daily = changeAndRate(refs.daily)
    const monthly = changeAndRate(refs.monthly)

    return {
        dailyChange: daily.change,
        dailyChangeRate: daily.rate,
        weeklyChange: changeAndRate(refs.weekly).change,
        monthlyChange: monthly.change,
        monthlyChangeRate: monthly.rate,
    }
}

/** アセット別の損益増減（#1879）。比べる記録が無い期間は null */
export interface ProfitChanges {
    dailyChange: number | null
    weeklyChange: number | null
    monthlyChange: number | null
}

/**
 * 履歴の点が持つトップレベルのアセットごとの系列（`lib/history-compute.ts` の `category_` /
 * `category_cost_` / `realized_gain_`）から、そのアセットの損益額を出す。全体の `pointProfitAmount` と同じ式で、
 * 全アセットぶんを足すと全体の損益額に一致する。
 */
function categoryProfitAmount(p: HistoryPoint, categoryId: number): number {
    const value = Number(p[`category_${categoryId}`] ?? 0)
    const cost = Number(p[`category_cost_${categoryId}`] ?? 0)
    const realizedGain = Number(p[`realized_gain_${categoryId}`] ?? 0)
    return value - cost + realizedGain
}

/**
 * トップレベルのアセットごとの損益増減（1日前比・7日前比・30日前比。#1879）。
 * 基準日は全体の `computePortfolioPerformanceFromHistory` と同じ点を使うので、負債以外の全アセットを足すと全体の値に一致する。
 */
export function computeCategoryProfitChanges(
    historyData: HistoryPoint[] | undefined | null,
    categoryIds: number[],
): Map<number, ProfitChanges> {
    const result = new Map<number, ProfitChanges>()
    const refs = resolveReferencePoints(historyData)
    for (const id of categoryIds) {
        if (!refs) {
            result.set(id, { dailyChange: null, weeklyChange: null, monthlyChange: null })
            continue
        }
        const latestProfit = categoryProfitAmount(refs.latest, id)
        const change = (ref: HistoryPoint | undefined) =>
            ref ? latestProfit - categoryProfitAmount(ref, id) : null
        result.set(id, {
            dailyChange: change(refs.daily),
            weeklyChange: change(refs.weekly),
            monthlyChange: change(refs.monthly),
        })
    }
    return result
}

/** 比べる記録があるか（全体の合計行で「—」を出すかの判定に使う） */
export function availableProfitPeriods(historyData: HistoryPoint[] | undefined | null): {
    daily: boolean
    weekly: boolean
    monthly: boolean
} {
    const refs = resolveReferencePoints(historyData)
    return { daily: !!refs?.daily, weekly: !!refs?.weekly, monthly: !!refs?.monthly }
}

export interface CategoryProfitRow extends ProfitChanges {
    /** アセットのid。非表示・現金扱いをまとめた「その他」の行は null */
    id: number | null
    name: string
    color?: string
}

interface ProfitRowCategory {
    id: number
    name: string
    color?: string
    currentValue: number
    isCash?: boolean
    isLiability?: boolean
    hidden?: boolean
}

/** 非表示・現金扱いのアセットをまとめた行の名前 */
export const OTHERS_ROW_NAME = "その他（非表示・現金）"

const hasNonZeroChange = (c: ProfitChanges) =>
    [c.dailyChange, c.weeklyChange, c.monthlyChange].some((v) => v != null && v !== 0)

/**
 * アセット別の損益増減の一覧の行（#1879）。`categories` はトップレベルを表示順で渡す。
 *
 * 行を落とすと合計（全体の損益額推移）と合わなくなるため、外すのは負債（全体の損益にも入らない）と、
 * 評価額が0で増減もすべて0のアセットだけ。期間中に売り切ったアセットは増減が残るので行に出す。
 * 非表示・現金扱いのアセットは「その他」の1行にまとめ、増減がすべて0なら出さない。
 */
export function buildCategoryProfitRows(
    categories: ProfitRowCategory[],
    changes: Map<number, ProfitChanges>,
): CategoryProfitRow[] {
    const rows: CategoryProfitRow[] = []
    const others: ProfitChanges = { dailyChange: null, weeklyChange: null, monthlyChange: null }
    const addTo = (a: number | null, b: number | null) => (b == null ? a : (a ?? 0) + b)

    for (const cat of categories) {
        if (cat.isLiability) continue
        const c = changes.get(cat.id)
        if (!c) continue
        if (cat.hidden || cat.isCash) {
            others.dailyChange = addTo(others.dailyChange, c.dailyChange)
            others.weeklyChange = addTo(others.weeklyChange, c.weeklyChange)
            others.monthlyChange = addTo(others.monthlyChange, c.monthlyChange)
            continue
        }
        if (cat.currentValue === 0 && !hasNonZeroChange(c)) continue
        rows.push({ id: cat.id, name: cat.name, color: cat.color, ...c })
    }
    if (hasNonZeroChange(others)) {
        rows.push({ id: null, name: OTHERS_ROW_NAME, ...others })
    }
    return rows
}
