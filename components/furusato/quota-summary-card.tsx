import Link from "next/link"

import { UncoveredNotice } from "@/components/tax/uncovered-notice"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import type { Quota } from "@/lib/tax/quota"
import { cn } from "@/lib/utils"

const STATUS_BADGES = {
    over: { label: "見込み上限を超過", className: "border-destructive/40 bg-destructive/10 text-destructive" },
    confirmed: { label: "確認済み（源泉徴収票の値）", className: "border-primary/40 bg-primary/10 text-primary" },
    estimate: {
        label: "推定（見込みを含む）",
        className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
    },
} as const

function formatNumber(value: number): string {
    return Math.round(value).toLocaleString()
}

// ふるさと納税タブの残り枠（Issue #1743）。金額は税務確認の結果・試算と同じ `computeQuota` の結果を受け取る。
// 試算欄と前提の一覧は税務確認だけに置き、ここは金額と状態に絞る。
export function FurusatoQuotaSummaryCard({
    year,
    quota,
    isLimitOverridden,
    uncovered,
}: {
    year: number
    quota: Quota
    /** 上限額を手入力で固定している */
    isLimitOverridden: boolean
    /** 年末の確認で記録された、計算に入らない控除 */
    uncovered: string[]
}) {
    const { limit, donated, remaining, excess, baseGrossIncome, isWithholdingConfirmed, status } = quota
    // 年収が無いと上限額は0円になる。寄付があると「超過」に見えるため、金額を出さずに理由を示す
    const isUnavailable = !isLimitOverridden && baseGrossIncome === 0
    const usedRatio = limit > 0 ? Math.min(donated / limit, 1) : donated > 0 ? 1 : 0
    const excessRatio = limit > 0 ? Math.min(excess / limit, 0.35) : 0
    const badge = STATUS_BADGES[status]
    const taxHref = `/tax?year=${year}&open=quota#tax-quota`

    return (
        <Card className="gap-0 py-4">
            <CardContent className="space-y-3 px-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">ふるさと納税 残り枠</h2>
                    {!isUnavailable && (
                        <Badge variant="outline" className={cn("font-semibold", badge.className)}>
                            {badge.label}
                        </Badge>
                    )}
                </div>

                {isUnavailable ? (
                    <>
                        <p className="text-sm text-muted-foreground">
                            この年の給与・賞与の記録が無いため、上限額を計算できません。
                        </p>
                        <p className="text-right text-xs">
                            <Link href={taxHref} className="font-semibold text-primary hover:underline">
                                税務確認で年収を入力して試算する →
                            </Link>
                        </p>
                    </>
                ) : (
                    <>
                        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-[1.25fr_1fr]">
                            <div className="min-w-0 space-y-0.5 bg-accent p-3 text-accent-foreground">
                                <p className="text-xs font-semibold">{excess > 0 ? "見込み上限の超過分" : "追加可能額"}</p>
                                <p className="text-3xl font-extrabold tabular-nums">
                                    {formatNumber(excess > 0 ? excess : remaining)} 円
                                </p>
                                <p className="text-[11px] opacity-80">
                                    {excess > 0
                                        ? "この分は自己負担になる見込みです"
                                        : "自己負担2,000円のまま追加で寄付できる見込み額"}
                                </p>
                            </div>
                            <div className="min-w-0 space-y-0.5 bg-card p-3">
                                <p className="text-xs text-muted-foreground">見込み上限額</p>
                                <p className="text-2xl font-bold tabular-nums">{formatNumber(limit)} 円</p>
                                <p className="text-[11px] text-muted-foreground">
                                    {isLimitOverridden
                                        ? "手入力で固定した値を表示しています"
                                        : `${isWithholdingConfirmed ? "源泉徴収票の年収" : "見込み年収"} ${formatNumber(baseGrossIncome)} 円で計算`}
                                </p>
                            </div>
                        </div>

                        <UncoveredNotice labels={uncovered} />

                        <div className="space-y-1.5">
                            <div className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground tabular-nums">
                                <span>枠の消化 {limit > 0 ? Math.round((donated / limit) * 100) : 0}%</span>
                                <span>
                                    寄付済 {formatNumber(donated)} / {formatNumber(limit)} 円
                                </span>
                            </div>
                            <div className="flex h-2 overflow-hidden rounded-full bg-muted">
                                <div className="h-full bg-primary" style={{ width: `${usedRatio * 100}%` }} />
                                {excess > 0 && (
                                    <div className="h-full bg-destructive" style={{ width: `${excessRatio * 100}%` }} />
                                )}
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <p className="text-muted-foreground">医療費控除・住宅ローン控除などは反映していません</p>
                            <Link href={taxHref} className="ml-auto font-semibold text-primary hover:underline">
                                税務確認で前提と試算を見る →
                            </Link>
                        </div>
                    </>
                )}
            </CardContent>
        </Card>
    )
}
