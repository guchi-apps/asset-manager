"use client"

import * as React from "react"
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { KIND_COLOR, KIND_FILL, KIND_LABEL, KIND_STROKE } from "@/components/dashboard/breakdown-style"
import { useIsMobile } from "@/hooks/use-mobile"
import { BREAKDOWN_KEYS, type BreakdownKey } from "@/lib/asset-breakdown"
import type { BreakdownTrendPoint } from "@/lib/breakdown-trend"
import { groupByYear } from "@/lib/monthly-history"

const RANGES = [
    { key: "6M", label: "6か月", months: 6 },
    { key: "1Y", label: "1年", months: 12 },
    { key: "ALL", label: "全期間", months: Infinity },
] as const
type RangeKey = (typeof RANGES)[number]["key"]

const PLOT_HEIGHT = 280
const CHART_TOP = 8
const X_AXIS_HEIGHT = 24
/** 1か月あたりの最小の幅。これより狭くなる期間は横スクロールにする */
const MIN_SLOT_WIDTH = 28
const MAX_BAR_WIDTH = 40

const isDebt = (key: BreakdownKey) => key === "liability" || key === "creditCard"
const formatAmount = (v: number) => new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 }).format(Math.round(v))
// -0 を「-0」と書かない
const man = (v: number) => (v === 0 ? "0" : `${v < 0 ? "−" : ""}${formatAmount(Math.abs(v) / 10000)}万`)
const signed = (v: number) => (Math.round(v) === 0 ? "±0" : `${v > 0 ? "+" : "−"}${formatAmount(Math.abs(v))}`)

/** 積み上げの上下の端と純資産が収まる、きりのよい目盛り */
function computeAxis(points: BreakdownTrendPoint[]) {
    const hi = Math.max(1, ...points.map((p) => p.totalAssets), ...points.map((p) => p.netWorth))
    const lo = Math.min(0, ...points.map((p) => -(p.values.liability + p.values.creditCard)), ...points.map((p) => p.netWorth))
    const rough = (hi - lo) / 5
    const base = 10 ** Math.floor(Math.log10(rough))
    const step = base * ([1, 2, 5, 10].find((m) => m * base >= rough) ?? 10)
    const min = Math.floor(lo / step) * step
    const max = Math.ceil(hi / step) * step
    const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step)
    return { domain: [min, max] as [number, number], ticks }
}

function TrendChart({ points, selected, onSelect }: { points: BreakdownTrendPoint[]; selected: number; onSelect: (i: number) => void }) {
    const scrollRef = React.useRef<HTMLDivElement>(null)
    const [viewport, setViewport] = React.useState(0)
    const axis = React.useMemo(() => computeAxis(points), [points])
    const data = React.useMemo(
        () =>
            points.map((p) => ({
                ...p.values,
                // 負債は0の下へ積む
                liability: -p.values.liability,
                creditCard: -p.values.creditCard,
                netWorth: p.netWorth,
                key: p.start,
                label: p.label,
            })),
        [points],
    )

    React.useLayoutEffect(() => {
        const el = scrollRef.current
        if (!el) return
        const update = () => setViewport(el.clientWidth)
        update()
        const ro = new ResizeObserver(update)
        ro.observe(el)
        return () => ro.disconnect()
    }, [])

    const width = Math.max(viewport, points.length * MIN_SLOT_WIDTH)
    // 開いたときと期間を切り替えたときは、最新の月が見える右端にする
    React.useLayoutEffect(() => {
        const el = scrollRef.current
        if (el) el.scrollLeft = el.scrollWidth
    }, [width, points.length])

    const band = width / points.length
    const plot = PLOT_HEIGHT - CHART_TOP - X_AXIS_HEIGHT

    return (
        <div className="flex">
            {/* 金額の目盛りは横スクロールしても動かないよう、グラフの外に固定する */}
            <div className="relative w-12 shrink-0 text-[10px] text-muted-foreground" style={{ height: PLOT_HEIGHT }} aria-hidden="true">
                {axis.ticks.map((t) => (
                    <span
                        key={t}
                        className="absolute right-1 -translate-y-1/2 leading-none"
                        style={{ top: CHART_TOP + ((axis.domain[1] - t) / (axis.domain[1] - axis.domain[0])) * plot }}
                    >
                        {man(t)}
                    </span>
                ))}
            </div>
            <div ref={scrollRef} className="min-w-0 flex-1 overflow-x-auto">
                {viewport > 0 && (
                    <ComposedChart
                        width={width}
                        height={PLOT_HEIGHT}
                        data={data}
                        stackOffset="sign"
                        margin={{ top: CHART_TOP, right: 0, left: 0, bottom: 0 }}
                        onClick={(state) => {
                            if (state?.activeTooltipIndex != null) onSelect(Number(state.activeTooltipIndex))
                        }}
                        className="cursor-pointer"
                    >
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" opacity={0.15} />
                        <XAxis dataKey="key" tickFormatter={(_, i) => data[i]?.label ?? ""} tick={{ fontSize: 10 }} interval={0} tickLine={false} height={X_AXIS_HEIGHT} />
                        <YAxis hide domain={axis.domain} ticks={axis.ticks} />
                        <ReferenceLine y={0} stroke="currentColor" opacity={0.4} />
                        {BREAKDOWN_KEYS.map((key) => (
                            <Bar key={key} dataKey={key} stackId="breakdown" maxBarSize={MAX_BAR_WIDTH} isAnimationActive={false}>
                                {data.map((d, i) => (
                                    <Cell key={d.key} className={KIND_FILL[key]} fillOpacity={i === selected ? 1 : 0.55} />
                                ))}
                            </Bar>
                        ))}
                        <Line dataKey="netWorth" stroke="currentColor" strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
                    </ComposedChart>
                )}
                <div className="flex text-[11px] font-bold leading-5" style={{ width }}>
                    {groupByYear(points).map((g) => (
                        <div key={g.year} className="shrink-0" style={{ width: g.count * band }}>
                            <span className="sticky left-0 inline-block whitespace-nowrap px-1">{g.year}年</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    )
}

/** 区分1つの、表示中の期間の折れ線。縦の幅は区分ごとに合わせる */
function Sparkline({ values, className }: { values: number[]; className: string }) {
    if (values.length < 2) return null
    const min = Math.min(...values)
    const max = Math.max(...values)
    const path = values
        .map((v, i) => `${i === 0 ? "M" : "L"}${(i / (values.length - 1)) * 100} ${max === min ? 12 : 22 - ((v - min) / (max - min)) * 20}`)
        .join("")
    return (
        <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="mt-1 h-6 w-full" aria-hidden="true">
            <path d={path} className={`fill-none ${className}`} strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
        </svg>
    )
}

export function AssetTrendContent({ points }: { points: BreakdownTrendPoint[] }) {
    const isMobile = useIsMobile()
    const [chosenRange, setRange] = React.useState<RangeKey | null>(null)
    // 選んだ月は期間の開始日で持つ。表示範囲の外になったら最新の月に戻す
    const [selectedStart, setSelectedStart] = React.useState<string | null>(null)
    const range = chosenRange ?? (isMobile ? "6M" : "1Y")
    const months = RANGES.find((r) => r.key === range)!.months
    const visible = React.useMemo(() => (Number.isFinite(months) ? points.slice(-months) : points), [points, months])

    if (points.length === 0) {
        return <p className="py-8 text-center text-sm text-muted-foreground">推移の記録がありません</p>
    }

    const found = visible.findIndex((p) => p.start === selectedStart)
    const selected = found >= 0 ? found : visible.length - 1
    const point = visible[selected]
    // 前月は表示範囲の外でも比べる
    const previous = points[points.indexOf(point) - 1]
    const select = (i: number) => {
        if (visible[i]) setSelectedStart(visible[i].start)
    }

    return (
        <>
            <Card className="gap-0 py-0">
                <CardContent className="px-2 py-3 md:px-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold">金額の推移（月次）</h2>
                        <div role="group" aria-label="表示期間" className="flex rounded-lg bg-muted/50 p-0.5">
                            {RANGES.map((r) => (
                                <button
                                    key={r.key}
                                    type="button"
                                    aria-pressed={range === r.key}
                                    onClick={() => setRange(r.key)}
                                    className={`rounded-md px-2.5 py-1 text-xs ${range === r.key ? "bg-background font-semibold shadow-sm" : "text-muted-foreground"}`}
                                >
                                    {r.label}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="my-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        {BREAKDOWN_KEYS.map((key) => (
                            <span key={key} className="flex items-center gap-1">
                                <span className={`h-2 w-2 rounded-[2px] ${KIND_COLOR[key]}`} />
                                {KIND_LABEL[key]}
                            </span>
                        ))}
                        <span><span className="font-bold text-foreground">━</span> 純資産</span>
                    </div>
                    <TrendChart points={visible} selected={selected} onSelect={select} />
                </CardContent>
            </Card>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                    <button type="button" aria-label="前の月" disabled={selected === 0} onClick={() => select(selected - 1)} className="rounded-md p-1 disabled:opacity-30">
                        <ChevronLeft className="size-4" />
                    </button>
                    <h2 className="text-sm font-semibold tabular-nums" aria-live="polite">
                        {point.year}年{point.label}分{point.isCurrent ? "（現在）" : ""}
                    </h2>
                    <button type="button" aria-label="次の月" disabled={selected === visible.length - 1} onClick={() => select(selected + 1)} className="rounded-md p-1 disabled:opacity-30">
                        <ChevronRight className="size-4" />
                    </button>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                    純資産 {point.netWorth < 0 ? "−" : ""}{formatAmount(Math.abs(point.netWorth))}円
                </span>
            </div>

            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
                {BREAKDOWN_KEYS.map((key) => {
                    const value = point.values[key]
                    const diff = previous ? value - previous.values[key] : null
                    // 負債は減ったほうがよい
                    const good = diff != null && (isDebt(key) ? diff < 0 : diff > 0)
                    const ratio = point.totalAssets > 0 ? (Math.abs(value) / point.totalAssets) * 100 : 0
                    return (
                        <div key={key} className="min-w-0 rounded-lg border bg-card p-2 leading-tight md:px-3">
                            <div className="flex items-center gap-2 text-[10px] text-muted-foreground md:text-xs">
                                <span className={`h-2 w-2 shrink-0 rounded-[2px] ${KIND_COLOR[key]}`} />
                                {KIND_LABEL[key]}
                            </div>
                            <div className="flex flex-wrap items-baseline gap-x-1.5">
                                <span className={`text-sm font-semibold tabular-nums md:text-base ${isDebt(key) ? "text-red-600 dark:text-red-400" : ""}`}>
                                    {isDebt(key) && value > 0 ? "−" : ""}{formatAmount(value)}
                                </span>
                                <span className="text-[10px] text-muted-foreground tabular-nums">{ratio.toFixed(1)}%</span>
                            </div>
                            <div className={`text-[10px] tabular-nums md:text-xs ${diff == null || Math.round(diff) === 0 ? "text-muted-foreground" : good ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>
                                前月比 {diff == null ? "—" : signed(diff)}
                            </div>
                            <Sparkline values={visible.map((p) => p.values[key])} className={KIND_STROKE[key]} />
                        </div>
                    )
                })}
            </div>

            <p className="text-[11px] text-muted-foreground">
                月は給料日区切りで、値は期間末の時点です。過去の月も現在の口座の用途で分けています。記録が始まる前は0になります。
            </p>
        </>
    )
}
