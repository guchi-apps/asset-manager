/**
 * 世帯の平均支出（Issue #2028）。支出の見直しで「一般的な支出」として比べる値。
 *
 * 出典: 総務省統計局「家計調査」家計収支編 2025年平均（2026-02-06公表）。1世帯当たり1か月間の支出（円）。
 * - 単身世帯: 詳細結果表 第2表「男女，年齢階級別」の男女平均
 * - 二人以上の世帯: 詳細結果表 第3-2表「世帯主の年齢階級別」の平均（平均の世帯人員は2.87人）
 *
 * 毎年2月ごろに新しい年の値が出る。更新するときは全区分と `HOUSEHOLD_STATS_YEAR` を一緒に直す。
 */

export const HOUSEHOLD_STATS_YEAR = 2025

/** 比べる費目。`housing` は持ち家の世帯も含む平均で低く出るため、参考に出すだけで判定と合計に入れない */
export const STAT_GROUPS = [
    { key: "food", label: "食費" },
    { key: "hobby", label: "趣味・娯楽・旅行" },
    { key: "communication", label: "通信" },
    { key: "daily", label: "日用品・家具" },
    { key: "utility", label: "水道・光熱" },
    { key: "transport", label: "交通・車" },
    { key: "clothing", label: "衣類・靴" },
    { key: "social", label: "交際費" },
    { key: "misc", label: "美容・雑費" },
    { key: "medical", label: "医療" },
    { key: "education", label: "教育" },
    { key: "housing", label: "住まい" },
] as const

export type StatGroupKey = (typeof STAT_GROUPS)[number]["key"]

export function isStatGroupKey(value: unknown): value is StatGroupKey {
    return STAT_GROUPS.some((g) => g.key === value)
}

export const HOUSEHOLD_PROFILES = [
    { key: "single_all", label: "単身（全年齢）" },
    { key: "single_u34", label: "単身・34歳以下" },
    { key: "single_35_59", label: "単身・35〜59歳" },
    { key: "single_60", label: "単身・60歳以上" },
    { key: "multi", label: "二人以上の世帯" },
] as const

export type HouseholdProfileKey = (typeof HOUSEHOLD_PROFILES)[number]["key"]

export function isHouseholdProfileKey(value: unknown): value is HouseholdProfileKey {
    return HOUSEHOLD_PROFILES.some((p) => p.key === value)
}

/** 並びは [単身全体, 34歳以下, 35〜59歳, 60歳以上, 二人以上] */
const TABLE: Record<StatGroupKey, readonly [number, number, number, number, number]> = {
    food: [44659, 41992, 47405, 44364, 89754],
    housing: [21667, 35060, 28041, 13103, 18665],
    utility: [13333, 8291, 13299, 15380, 24544],
    daily: [5945, 5895, 5823, 6026, 12869],
    clothing: [4664, 6013, 5496, 3708, 9702],
    medical: [8690, 6735, 8084, 9780, 15785],
    // 交通 + 自動車等関係費
    transport: [12787, 14241, 16641, 10274, 33901],
    communication: [6403, 6400, 7131, 6042, 11661],
    education: [34, 161, 0, 0, 11936],
    hobby: [20250, 24242, 23453, 17041, 30796],
    social: [15629, 12274, 15628, 16986, 16750],
    // 諸雑費（理美容を含む）
    misc: [16169, 14510, 20256, 14796, 26371],
}

/** 食料のうちの外食 */
const EATING_OUT: readonly [number, number, number, number, number] = [9761, 17430, 11072, 6017, 14446]

function columnOf(profile: HouseholdProfileKey): number {
    return HOUSEHOLD_PROFILES.findIndex((p) => p.key === profile)
}

export function statAverage(profile: HouseholdProfileKey, group: StatGroupKey): number {
    return TABLE[group][columnOf(profile)]
}

export function eatingOutAverage(profile: HouseholdProfileKey): number {
    return EATING_OUT[columnOf(profile)]
}

/** 区分を選んでいない利用者の初期値。生まれ年が無ければ単身の全年齢 */
export function defaultHouseholdProfile(birthYear: number | null | undefined, currentYear: number): HouseholdProfileKey {
    if (!birthYear) return "single_all"
    const age = currentYear - birthYear
    return age <= 34 ? "single_u34" : age < 60 ? "single_35_59" : "single_60"
}
