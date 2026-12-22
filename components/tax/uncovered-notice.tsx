import { TriangleAlert } from "lucide-react"

// 年末の確認で、計算に入らない控除の記録がある年の残り枠に添える注意（Issue #2035）
export function UncoveredNotice({ labels }: { labels: string[] }) {
    if (labels.length === 0) return null
    return (
        <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>上限はこれより下がる可能性があります。計算に入らない控除の記録があります（{labels.join("、")}）。</span>
        </p>
    )
}
