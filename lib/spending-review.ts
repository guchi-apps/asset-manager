/**
 * 支出の見直し（Issue #2028）。DBに触らない純関数。
 * 家計簿の支出を統計の費目へ振り分け、月平均を世帯の平均と比べる。
 */
import { eatingOutAverage, statAverage, STAT_GROUPS, type HouseholdProfileKey, type StatGroupKey } from "@/lib/household-stats"
import type { CategoryTotal } from "@/lib/ledger-summary"

/** カテゴリの対応費目に「比較しない」を指定したときの値 */
export const STAT_GROUP_NONE = "none"

export interface ReviewCategory {
    id: number
    name: string
    parentId: number | null
    /** 利用者が指定した対応費目。null は名前から推定する */
    statGroup: string | null
}

/**
 * 名前からの推定。上から順に最初に当たったものを採る。
 * 「住まい・通信」のように複数に当たる名前は、判定しない住まいが先に来る。
 */
const NAME_RULES: readonly [StatGroupKey | typeof STAT_GROUP_NONE, RegExp][] = [
    [STAT_GROUP_NONE, /税|保険|寄付|ふるさと|経費|立替/],
    ["housing", /住居|住まい|住宅|家賃/],
    ["utility", /光熱|電気|ガス代|ガス料金|都市ガス|水道/],
    ["communication", /通信|携帯|スマホ|インターネット|AI|アプリ/],
    ["social", /交際|贈り物|プレゼント|飲み会/],
    ["food", /食費|食料|食品|外食/],
    ["medical", /医療|病院|薬|健康/],
    ["education", /教育|学費/],
    ["transport", /交通|ガソリン|駐車|高速|有料道路|車|電車|バス代/],
    ["clothing", /衣|服|靴/],
    ["misc", /美容|散髪|理容|クリーニング|化粧|雑費|手数料|年会費/],
    ["daily", /日用|消耗品|雑貨|家具|家電/],
    ["hobby", /趣味|娯楽|旅行|ゲーム|観光|レジャー/],
]

export function guessStatGroup(name: string): StatGroupKey | typeof STAT_GROUP_NONE | null {
    return NAME_RULES.find(([, pattern]) => pattern.test(name))?.[0] ?? null
}

/**
 * カテゴリの費目。中分類の指定 → 大分類の指定 → 中分類の名前 → 大分類の名前 の順に決める。
 * 比べない・決められないときは null。
 */
export function resolveStatGroup(categories: ReadonlyMap<number, ReviewCategory>, categoryId: number | null): StatGroupKey | null {
    const category = categoryId != null ? categories.get(categoryId) : undefined
    if (!category) return null
    const parent = category.parentId != null ? categories.get(category.parentId) : undefined
    const group =
        category.statGroup ??
        parent?.statGroup ??
        guessStatGroup(category.name) ??
        (parent ? guessStatGroup(parent.name) : null)
    return group == null || group === STAT_GROUP_NONE ? null : (group as StatGroupKey)
}

export interface ReviewPeriod {
    /** 会社関係を除いた支出 */
    expenseByCategory: readonly CategoryTotal[]
    /** 上のうち特別な支出の分 */
    expenseSpecialByCategory: readonly CategoryTotal[]
}

export type ReviewStatus = "high" | "normal" | "low"

export interface ReviewRow {
    group: StatGroupKey
    label: string
    /** 自分の月平均 */
    amount: number
    average: number
    diff: number
    status: ReviewStatus
    /** この費目でいちばん多いカテゴリ */
    largest: { name: string; amount: number; topKey: string; topName: string } | null
    /** 食費のうち外食の月平均（外食のカテゴリがあるときだけ） */
    eatingOut: { amount: number; average: number } | null
}

export interface SpendingReview {
    /** 平均の分母にした月数。0 なら比べない */
    months: number
    rows: ReviewRow[]
    /** 住まい（参考。判定と合計に入れない） */
    housing: { amount: number; average: number }
    total: number
    averageTotal: number
    /** 費目が決まらず比べていない支出の月平均（税金・保険などを含む） */
    unmatched: number
    /** 平均より多い費目を差の大きい順に3つまで */
    candidates: ReviewRow[]
}

/** 差がこの金額以上で、かつ平均の `MIN_RATE` 以上なら多め・少なめ */
const MIN_DIFF = 3000
const MIN_RATE = 0.2
const CANDIDATE_LIMIT = 3

export function reviewStatus(amount: number, average: number): ReviewStatus {
    const diff = amount - average
    if (Math.abs(diff) < MIN_DIFF || Math.abs(diff) < average * MIN_RATE) return "normal"
    return diff > 0 ? "high" : "low"
}

/**
 * @param periods 締まった期間だけ。支出の記録が1件も無い期間（記録を始める前など）は分母に入れない
 */
export function buildSpendingReview(
    periods: readonly ReviewPeriod[],
    categoryList: readonly ReviewCategory[],
    profile: HouseholdProfileKey
): SpendingReview {
    const categories = new Map(categoryList.map((c) => [c.id, c]))
    const recorded = periods.filter((p) => p.expenseByCategory.length > 0)
    const months = recorded.length

    /** カテゴリ（中分類、無ければ大分類、未分類は null）ごとの通常の支出の合計 */
    const sums = new Map<number | null, number>()
    for (const period of recorded) {
        const add = (totals: readonly CategoryTotal[], sign: 1 | -1) => {
            for (const top of totals) {
                if (top.id == null) sums.set(null, (sums.get(null) ?? 0) + sign * top.amount)
                for (const child of top.children) {
                    const id = child.id ?? top.id
                    sums.set(id, (sums.get(id) ?? 0) + sign * child.amount)
                }
            }
        }
        add(period.expenseByCategory, 1)
        add(period.expenseSpecialByCategory, -1)
    }

    const monthly = (value: number) => (months === 0 ? 0 : Math.round(value / months))
    const byGroup = new Map<StatGroupKey, { sum: number; items: { id: number; sum: number }[] }>()
    let unmatched = 0
    for (const [id, sum] of sums) {
        const group = resolveStatGroup(categories, id)
        if (!group || id == null) {
            unmatched += sum
            continue
        }
        const entry = byGroup.get(group) ?? { sum: 0, items: [] }
        entry.sum += sum
        entry.items.push({ id, sum })
        byGroup.set(group, entry)
    }

    const topKeyOf = (id: number) => String(categories.get(id)?.parentId ?? id)
    const rows: ReviewRow[] = []
    let housing = { amount: 0, average: statAverage(profile, "housing") }
    for (const { key, label } of STAT_GROUPS) {
        const entry = byGroup.get(key)
        const amount = monthly(entry?.sum ?? 0)
        const average = statAverage(profile, key)
        if (key === "housing") {
            housing = { amount, average }
            continue
        }
        // 自分に支出が無く、平均もほぼ無い費目（単身の教育）は出さない
        if (amount === 0 && average < 1000) continue
        const largest = [...(entry?.items ?? [])].sort((a, b) => b.sum - a.sum)[0]
        const eatingOutSum =
            key === "food" ? (entry?.items ?? []).filter((i) => categories.get(i.id)?.name.includes("外食")).reduce((a, i) => a + i.sum, 0) : 0
        rows.push({
            group: key,
            label,
            amount,
            average,
            diff: amount - average,
            status: reviewStatus(amount, average),
            largest: largest ? { name: categories.get(largest.id)?.name ?? "", amount: monthly(largest.sum), topKey: topKeyOf(largest.id), topName: categories.get(Number(topKeyOf(largest.id)))?.name ?? "" } : null,
            eatingOut: eatingOutSum > 0 ? { amount: monthly(eatingOutSum), average: eatingOutAverage(profile) } : null,
        })
    }

    return {
        months,
        rows,
        housing,
        total: rows.reduce((a, r) => a + r.amount, 0),
        averageTotal: rows.reduce((a, r) => a + r.average, 0),
        unmatched: monthly(unmatched),
        candidates: rows.filter((r) => r.status === "high").sort((a, b) => b.diff - a.diff).slice(0, CANDIDATE_LIMIT),
    }
}
