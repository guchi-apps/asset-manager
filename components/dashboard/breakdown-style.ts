import type { BreakdownKey } from "@/lib/asset-breakdown"

/** ホームの内訳と推移画面で共有する区分の名称と色（#1049・#1708）。負債は意味のある赤にする */
export const KIND_LABEL: Record<BreakdownKey, string> = {
    investment: "投資",
    savings: "貯蓄",
    emergency: "生活防衛費",
    living: "生活資金",
    liability: "負債",
    creditCard: "クレジットカード",
}

export const KIND_COLOR: Record<BreakdownKey, string> = {
    investment: "bg-sky-700 dark:bg-sky-500",
    savings: "bg-teal-600 dark:bg-teal-400",
    living: "bg-amber-500 dark:bg-amber-400",
    emergency: "bg-violet-600 dark:bg-violet-400",
    liability: "bg-red-600 dark:bg-red-500",
    creditCard: "bg-orange-600 dark:bg-orange-500",
}

/** グラフ（SVG）の塗り */
export const KIND_FILL: Record<BreakdownKey, string> = {
    investment: "fill-sky-700 dark:fill-sky-500",
    savings: "fill-teal-600 dark:fill-teal-400",
    living: "fill-amber-500 dark:fill-amber-400",
    emergency: "fill-violet-600 dark:fill-violet-400",
    liability: "fill-red-600 dark:fill-red-500",
    creditCard: "fill-orange-600 dark:fill-orange-500",
}

/** 区分ごとの折れ線の色 */
export const KIND_STROKE: Record<BreakdownKey, string> = {
    investment: "stroke-sky-700 dark:stroke-sky-500",
    savings: "stroke-teal-600 dark:stroke-teal-400",
    living: "stroke-amber-500 dark:stroke-amber-400",
    emergency: "stroke-violet-600 dark:stroke-violet-400",
    liability: "stroke-red-600 dark:stroke-red-500",
    creditCard: "stroke-orange-600 dark:stroke-orange-500",
}
