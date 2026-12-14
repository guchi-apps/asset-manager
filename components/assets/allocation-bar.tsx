"use client"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { Category } from "@/types/asset"

const FALLBACK_COLORS = ["#e3b83c", "#2f6b3f", "#9b2a57", "#4a82f0", "#2f5b70", "#a3452a", "#8b5cf6", "#7a4f1e", "#3d7a4a"]

const yen = new Intl.NumberFormat("ja-JP")

/**
 * 現時点のアセット別の評価額の割合（Issue #1409）。渡すのは投資用途のトップレベルのカテゴリ。
 * 1本の積み上げ横棒と凡例で表す（#1983）。
 */
export function AllocationBar({ categories }: { categories: Category[] }) {
    const slices = categories
        .filter((c) => c.currentValue > 0)
        .map((c, i) => ({ id: c.id, name: c.name, value: c.currentValue, color: c.color || FALLBACK_COLORS[i % FALLBACK_COLORS.length] }))
        .sort((a, b) => b.value - a.value)
    const total = slices.reduce((s, d) => s + d.value, 0)
    const percent = (value: number) => `${((value / total) * 100).toFixed(1)}%`

    return (
        <Card className="gap-0 py-0">
            <CardHeader className="flex flex-row items-baseline justify-between gap-3 px-3 pt-3 pb-2">
                <CardTitle className="text-sm">アセット割合（評価額）</CardTitle>
                {total > 0 && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                        総評価額
                        <span className="ml-1 text-sm font-bold tabular-nums text-foreground">{yen.format(Math.round(total / 10000))}万円</span>
                    </span>
                )}
            </CardHeader>
            <CardContent className="px-3 pb-3">
                {total === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">評価額の記録がありません</p>
                ) : (
                    <div className="flex flex-col gap-3">
                        {/* 幅は評価額に比例させる。割合の数値は下の凡例が持つので、棒は読み上げない */}
                        <div className="flex h-3.5 w-full gap-0.5 overflow-hidden rounded-sm md:h-4" aria-hidden="true">
                            {slices.map((d) => (
                                <span key={d.id} title={`${d.name} ${percent(d.value)}`} className="min-w-0.5" style={{ flex: `${d.value} 1 0%`, background: d.color }} />
                            ))}
                        </div>
                        <ul className="grid grid-cols-1 gap-x-8 gap-y-1.5 md:grid-cols-2">
                            {slices.map((d) => (
                                <li key={d.id} className="flex min-w-0 items-center gap-2 text-xs md:text-sm">
                                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: d.color }} />
                                    <span className="truncate">{d.name}</span>
                                    <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{yen.format(Math.round(d.value))}円</span>
                                    <span className="w-12 shrink-0 text-right font-medium tabular-nums">{percent(d.value)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
