"use client"

import * as React from "react"
import { Area, Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts"

import { ChevronDown, ChevronRight } from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ChartContainer, type ChartConfig } from "@/components/ui/chart"
import { formatDate, formatYen } from "@/components/ledger/format"
import { cumulative, type SpendPace } from "@/lib/ledger-pace"
import type { LedgerPageData } from "@/lib/ledger-service"
import type { SummaryDayItem } from "@/lib/ledger-summary-service"
import { cn } from "@/lib/utils"

const SPEND = "#ee7a1f"
const INCOME = "#4cc2a6"
const PREV = "#8a8a92"
/** 特別な支出（#835）。通常の支出より濃いオレンジ */
const SPECIAL = "#b8560f"
/** 仕事関連（会社関係のカテゴリ。#1258）。オレンジ系・収入の緑と色相が離れた青 */
const WORK = "#3b78d8"
/** 賞与の切り替え（#1750） */
const BONUS = "#7c5cc4"
/** 実質収入（収入から投資を除いた額。#968）。収入より濃い緑 */
const REAL_INCOME = "#1f8f78"

/** 上下の段で横位置を揃えるための共通の寸法 */
const Y_AXIS_WIDTH = 34
const MARGIN = { top: 8, right: 4, bottom: 0, left: 0 }
const X_PADDING = 8
const WEEKDAYS = "日月火水木金土"

const config = {
    actual: { label: "今期", color: SPEND },
    forecast: { label: "見込み", color: SPEND },
    previous: { label: "前の期間", color: PREV },
} satisfies ChartConfig

interface Point {
    day: number
    actual?: number
    previous?: number
    forecast?: number
    band?: [number, number]
    regular?: number
    special?: number
    work?: number
    /** 定期払いの予定（#1337）。今日より後の日だけ */
    upcoming?: number
}

/** 収入線・実質収入線の金額ラベル（#1183）。線の左端の上（線の上側）に、名称や割合は付けず金額だけを書く */
function lineLabel(value: string, fill: string) {
    return { value, position: "insideBottomLeft" as const, fill, fontSize: 11, fontWeight: 700 }
}

function axisYen(value: number): string {
    return value === 0 ? "0万" : value >= 10000 ? `${Math.round(value / 10000)}万` : String(value)
}

/**
 * 支出の累計と着地見込みのグラフ（Issue #876）。期間の初日から今日までの累計を実線、今日から期間末までを
 * 点線と幅の帯で描き、収入を横の破線、前の期間の同じ日までの累計を薄い線で重ねる。
 * 累計の最終値は「支出」の金額（`summary.expense`）と一致する。
 */
/** 按分の行に添える払った日。表示している日と年が違うときだけ年を付ける（例: 9/28 / 2025/12/5） */
function formatSpreadSource(source: string, shownDate: string): string {
    const [y, m, d] = source.split("-").map(Number)
    return y === Number(shownDate.slice(0, 4)) ? `${m}/${d}` : `${y}/${m}/${d}`
}

export function SpendPaceChart({
    data,
    pace,
    dayItems = {},
    onOpenEntry,
    includeBonus,
    onIncludeBonusChange,
}: {
    data: Pick<LedgerPageData, "summary" | "period">
    pace: SpendPace
    /** 日付 → その日の支出明細（#1229）。選んだ日の行を開くと出す */
    dayItems?: Record<string, SummaryDayItem[]>
    /** 明細の行を押したとき、その取引の編集ダイアログを開く（#1254） */
    onOpenEntry?: (id: number) => void
    /** 収入の線に賞与を含めるか（#1750）。タイルと揃えるため、状態は親が持つ */
    includeBonus: boolean
    onIncludeBonusChange: (include: boolean) => void
}) {
    const s = data.summary
    const bonusExcluded = !includeBonus && s.incomeBonus > 0
    const income = bonusExcluded ? s.income - s.incomeBonus : s.income
    const hasSpendToggles = pace.dailySpecial.some((v) => v > 0) || pace.dailyWork.some((v) => v > 0) || pace.previousDailySpecial.some((v) => v > 0) || pace.previousDailyWork.some((v) => v > 0)
    // 実質収入（#968）。投資（証券口座への振替）に回した分を収入から引く。収入が無い期間・引くと0以下になる期間は出さない。
    // 進行中の期間で今期の振替が過去の目安に届かないうちは、目安で見積もる（#1014）
    const estimate = pace.savingsEstimate && s.toSavings < pace.savingsEstimate.amount ? pace.savingsEstimate : null
    const savings = estimate ? estimate.amount : s.toSavings
    const realIncome = income - savings
    const showReal = income > 0 && savings > 0 && realIncome > 0
    // 累積の折れ線に特別な支出・仕事関連の支出を含めるか（#1282）。既定は両方含める（見出しの「この期間の支出」と同じ）。
    // 特別と仕事関連は重ならない（特別 = 特別の印が付いた分から仕事関連を引いたもの）ので、引き算で除ける
    const [includeSpecial, setIncludeSpecial] = React.useState(true)
    const [includeWork, setIncludeWork] = React.useState(true)
    const filtered = !includeSpecial || !includeWork
    // 除外中は着地見込みを出さない（見込みは特別な支出を別扱いで算出しており、除外の条件と合わないため）
    const forecast = filtered ? null : pace.forecast
    const cumulativeActual = React.useMemo(() => {
        if (!filtered) return pace.actual
        return cumulative(pace.daily.map((v, d) => v - (includeSpecial ? 0 : pace.dailySpecial[d]) - (includeWork ? 0 : pace.dailyWork[d])))
    }, [filtered, includeSpecial, includeWork, pace])
    const cumulativePrevious = React.useMemo(() => {
        if (!filtered || pace.previous.length === 0) return pace.previous
        let removed = 0
        return pace.previous.map((v, d) => {
            removed += (includeSpecial ? 0 : pace.previousDailySpecial[d] ?? 0) + (includeWork ? 0 : pace.previousDailyWork[d] ?? 0)
            return v - removed
        })
    }, [filtered, includeSpecial, includeWork, pace])
    const spent = cumulativeActual.length > 0 ? cumulativeActual[cumulativeActual.length - 1] : 0
    const excludedLabel = [!includeSpecial && "特別な支出", !includeWork && "仕事関連の支出"].filter(Boolean).join("と")

    const upcoming = pace.upcoming
    const points = React.useMemo(() => {
        const list: Point[] = []
        for (let d = 0; d < pace.days; d++) {
            const point: Point = { day: d }
            if (d < cumulativeActual.length) point.actual = cumulativeActual[d]
            if (d < cumulativePrevious.length) point.previous = cumulativePrevious[d]
            if (d < pace.daily.length) {
                point.regular = pace.daily[d] - pace.dailySpecial[d] - pace.dailyWork[d]
                point.special = pace.dailySpecial[d]
                point.work = pace.dailyWork[d]
            } else if (upcoming && upcoming.daily[d] > 0) {
                point.upcoming = upcoming.daily[d]
            }
            if (forecast && pace.todayIndex >= 0 && d >= pace.todayIndex) {
                const t = (d - pace.todayIndex) / Math.max(1, pace.days - 1 - pace.todayIndex)
                const base = spent + (forecast.landing - spent) * t
                point.forecast = base
                point.band = [Math.max(spent, base - forecast.band * t), base + forecast.band * t]
            }
            list.push(point)
        }
        return list
    }, [pace, forecast, spent, cumulativeActual, cumulativePrevious, upcoming])

    const ceiling = Math.max(income, realIncome, spent, forecast ? forecast.landing + forecast.band : 0, ...cumulativePrevious, 1)
    const dateOf = (d: number) =>
        new Date(Date.UTC(Number(data.period.start.slice(0, 4)), Number(data.period.start.slice(5, 7)) - 1, Number(data.period.start.slice(8, 10)) + d))
    const dayLabel = (d: number) => {
        const date = dateOf(d)
        return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`
    }
    const lastDay = Math.max(1, pace.days - 1)
    // 今日の目盛りは、初日・末日のラベルと重ならない（#1601。末日の前日などだと「11/23」「11/24」が潰れる）ときだけ出す
    const minTickGap = Math.max(4, Math.ceil(pace.days * 0.15))
    const showTodayTick = pace.inProgress && pace.todayIndex >= minTickGap && pace.todayIndex <= pace.days - 1 - minTickGap
    const xTicks = [0, ...(showTodayTick ? [pace.todayIndex] : []), pace.days - 1]
    const dailyMax = Math.max(1, ...pace.daily, ...(upcoming?.daily ?? []))
    // その日の収支がマイナスになる日（返金など）は棒が0の線より下へ伸びるので、下端を負の最小値まで広げる（#1243）
    const dailyMin = Math.min(0, ...pace.daily)

    // タップ・なぞった日（#916）。触れていない間は今日（終わった期間は最終日）を出す
    const plotRef = React.useRef<HTMLDivElement>(null)
    const detailRef = React.useRef<HTMLDivElement>(null)
    // 前後の期間へ移ってもコンポーネントは作り直されないので、選んだ日は期間の初日と組で持ち、別の期間では捨てる
    const [pick, setPick] = React.useState<{ start: string; day: number } | null>(null)
    const picked = pick?.start === data.period.start ? pick.day : null
    const setPicked = (day: number) => setPick({ start: data.period.start, day })
    // 日別明細アコーディオンの開閉。日を選び直しても保つ（#1242）
    const [detailOpen, setDetailOpen] = React.useState(false)
    // 横軸は目盛りを両端（と今日）にしか置かないため、recharts に任せると棒の幅が目盛りの間隔で決まり太くなりすぎる。
    // 描画幅を測って1日ぶんの幅から棒の太さを出す
    const [plotWidth, setPlotWidth] = React.useState(0)
    React.useEffect(() => {
        const el = plotRef.current
        if (!el) return
        const observer = new ResizeObserver(([entry]) => setPlotWidth(entry.contentRect.width))
        observer.observe(el)
        return () => observer.disconnect()
    }, [])
    const innerWidth = plotWidth - Y_AXIS_WIDTH - MARGIN.left - MARGIN.right - X_PADDING * 2
    const barSize = innerWidth > 0 ? Math.max(2, Math.min(18, (innerWidth / Math.max(1, pace.days)) * 0.62)) : 0
    // 定期払いの予定があるときは、今日より後の日も選べる（#1337）
    const available = upcoming ? pace.days : pace.daily.length
    const selected = available === 0 ? null : Math.max(0, Math.min(picked ?? pace.daily.length - 1, available - 1))
    const pickAt = (clientX: number) => {
        const el = plotRef.current
        if (!el || available === 0) return
        const rect = el.getBoundingClientRect()
        const inner = rect.width - Y_AXIS_WIDTH - MARGIN.left - MARGIN.right - X_PADDING * 2
        if (inner <= 0) return
        const ratio = (clientX - rect.left - Y_AXIS_WIDTH - MARGIN.left - X_PADDING) / inner
        setPicked(Math.max(0, Math.min(available - 1, Math.round(ratio * lastDay))))
    }
    const onPointer = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.type === "pointermove" && e.pointerType !== "mouse" && e.buttons === 0) return
        pickAt(e.clientX)
    }
    // グラフとその日の明細欄の外を押したら、選んだ日を捨てて今日（最終日）の表示へ戻す（#1245）
    const hasPick = picked !== null
    React.useEffect(() => {
        if (!hasPick) return
        const onDocPointerDown = (e: PointerEvent) => {
            const target = e.target
            if (!(target instanceof Element)) return
            if (plotRef.current?.contains(target)) return
            if (detailRef.current?.contains(target)) return
            setPick(null)
        }
        document.addEventListener("pointerdown", onDocPointerDown)
        return () => document.removeEventListener("pointerdown", onDocPointerDown)
    }, [hasPick])
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (available === 0 || selected === null) return
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault()
            setPicked(Math.max(0, Math.min(available - 1, selected + (e.key === "ArrowLeft" ? -1 : 1))))
        }
    }
    const sel =
        selected === null
            ? null
            : {
                  label: `${dayLabel(selected)}（${WEEKDAYS[dateOf(selected).getUTCDay()]}）`,
                  date: dateOf(selected).toISOString().slice(0, 10),
                  items: dayItems[dateOf(selected).toISOString().slice(0, 10)] ?? [],
                  spend: pace.daily[selected] ?? 0,
                  special: pace.dailySpecial[selected] ?? 0,
                  work: pace.dailyWork[selected] ?? 0,
                  total: cumulativeActual[Math.min(selected, cumulativeActual.length - 1)] ?? 0,
                  // 今日より後の日は実績が無く、定期払いの予定だけを出す
                  future: selected >= pace.daily.length,
                  planned: upcoming?.items[dateOf(selected).toISOString().slice(0, 10)] ?? [],
              }
    const barOpacity = (d: number) => (picked === null || d === selected ? 1 : 0.45)
    return (
        <Card className="gap-2 py-4">
            <CardContent className="flex min-w-0 flex-col gap-3 px-4">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className="text-xs text-muted-foreground">この期間の支出</div>
                        <div className="text-3xl font-bold leading-tight tabular-nums">{formatYen(s.expense)}</div>
                    </div>
                    <div className="shrink-0 text-right">
                        <div className="text-xs text-muted-foreground">着地の見込み</div>
                        {forecast ? (
                            <>
                                <div className="text-base font-bold tabular-nums" style={{ color: SPEND }}>
                                    約 {formatYen(forecast.landing)}
                                </div>
                                <div className="text-[11px] text-muted-foreground tabular-nums">±{formatYen(forecast.band)}</div>
                            </>
                        ) : (
                            <div className="max-w-[9rem] text-xs text-muted-foreground">
                                {filtered
                                  ? "—（除外中は出しません）"
                                  : pace.forecastBlockedBy === "days"
                                    ? `あと${pace.daysUntilForecast}日でペースが出ます`
                                    : pace.forecastBlockedBy === "history"
                                      ? "過去の期間が足りず、見込みは出せません"
                                      : pace.inProgress
                                        ? "—"
                                        : pace.todayIndex < 0
                                          ? "まだ始まっていません"
                                          : "期間は終了しています"}
                            </div>
                        )}
                    </div>
                </div>
                <div
                    ref={plotRef}
                    role="group"
                    tabIndex={available > 0 ? 0 : -1}
                    aria-label="支出のグラフ。左右の矢印キーで日を選べます"
                    className="cursor-crosshair touch-pan-y select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onPointerDown={onPointer}
                    onPointerMove={onPointer}
                    onKeyDown={onKeyDown}
                >
                    <ChartContainer config={config} className="aspect-auto h-40 w-full">
                        <ComposedChart data={points} margin={{ ...MARGIN, top: 20 }}>
                            <CartesianGrid vertical={false} />
                            <XAxis dataKey="day" type="number" domain={[0, lastDay]} hide padding={{ left: X_PADDING, right: X_PADDING }} />
                            <YAxis domain={[0, ceiling]} tickFormatter={axisYen} tickLine={false} axisLine={false} width={Y_AXIS_WIDTH} ticks={[0, ceiling / 3, (ceiling * 2) / 3, ceiling]} />
                            <ReferenceLine y={0} stroke="var(--foreground)" strokeOpacity={0.6} strokeWidth={2.5} ifOverflow="visible" />
                            {income > 0 && (
                                <ReferenceLine y={income} stroke={INCOME} strokeDasharray="5 4" strokeWidth={1.5} label={lineLabel(formatYen(income), "#2a8a74")} />
                            )}
                            {showReal && (
                                <ReferenceLine y={realIncome} stroke={REAL_INCOME} strokeDasharray="2 3" strokeWidth={2} label={lineLabel(formatYen(realIncome), REAL_INCOME)} />
                            )}
                            <Line dataKey="previous" stroke={PREV} strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
                            <Area dataKey="band" stroke="none" fill={SPEND} fillOpacity={0.18} isAnimationActive={false} />
                            <Line dataKey="forecast" stroke={SPEND} strokeWidth={2} strokeDasharray="1 4" strokeLinecap="round" dot={false} isAnimationActive={false} />
                            <Line dataKey="actual" stroke={SPEND} strokeWidth={2.5} dot={false} isAnimationActive={false} />
                            {selected !== null && picked !== null && (
                                <ReferenceLine x={selected} stroke="var(--foreground)" strokeOpacity={0.45} strokeDasharray="2 3" />
                            )}
                            {cumulativeActual.length > 0 && pace.inProgress && picked === null && (
                                <ReferenceDot x={pace.todayIndex} y={spent} r={5} fill="var(--card)" stroke={SPEND} strokeWidth={2.5} />
                            )}
                            {selected !== null && picked !== null && selected < cumulativeActual.length && (
                                <ReferenceDot x={selected} y={cumulativeActual[selected]} r={5} fill="var(--card)" stroke={SPEND} strokeWidth={2.5} />
                            )}
                            {forecast && <ReferenceDot x={pace.days - 1} y={forecast.landing} r={3.5} fill={SPEND} stroke="none" />}
                        </ComposedChart>
                    </ChartContainer>
                    <ChartContainer config={config} className="mt-2 aspect-auto h-20 w-full">
                        <ComposedChart data={points} margin={MARGIN}>
                            <CartesianGrid vertical={false} horizontal={false} />
                            <XAxis
                                dataKey="day"
                                type="number"
                                domain={[0, lastDay]}
                                ticks={xTicks}
                                tick={<EdgeAlignedTick lastIndex={xTicks.length - 1} format={dayLabel} />}
                                tickLine={false}
                                axisLine={false}
                                interval={0}
                                padding={{ left: X_PADDING, right: X_PADDING }}
                            />
                            <YAxis
                                domain={[dailyMin, dailyMax]}
                                ticks={[dailyMax]}
                                tickFormatter={axisYen}
                                tickLine={false}
                                axisLine={false}
                                width={Y_AXIS_WIDTH}
                                fontSize={10}
                            />
                            <ReferenceLine y={0} stroke="var(--foreground)" strokeOpacity={0.35} />
                            {selected !== null && picked !== null && (
                                <ReferenceLine x={selected} stroke="var(--foreground)" strokeOpacity={0.45} strokeDasharray="2 3" />
                            )}
                            <Bar dataKey="regular" stackId="day" barSize={barSize} fill={SPEND} isAnimationActive={false}>
                                {points.map((p) => <Cell key={p.day} fillOpacity={barOpacity(p.day)} />)}
                            </Bar>
                            <Bar dataKey="special" stackId="day" barSize={barSize} fill={SPECIAL} isAnimationActive={false}>
                                {points.map((p) => <Cell key={p.day} fillOpacity={barOpacity(p.day)} />)}
                            </Bar>
                            <Bar dataKey="work" stackId="day" barSize={barSize} fill={WORK} isAnimationActive={false}>
                                {points.map((p) => <Cell key={p.day} fillOpacity={barOpacity(p.day)} />)}
                            </Bar>
                            <Bar dataKey="upcoming" stackId="day" barSize={barSize} fill={SPEND} isAnimationActive={false}>
                                {points.map((p) => <Cell key={p.day} fillOpacity={0.3 * barOpacity(p.day)} />)}
                            </Bar>
                        </ComposedChart>
                    </ChartContainer>
                </div>
                {sel && (
                    <Collapsible
                        ref={detailRef}
                        // 日を移っても開閉の状態は保つ（#1242）
                        open={detailOpen}
                        onOpenChange={setDetailOpen}
                        className="border-t pt-2"
                    >
                        <CollapsibleTrigger
                            disabled={sel.items.length === 0 && sel.planned.length === 0}
                            className="group flex w-full items-start justify-between gap-2 text-left tabular-nums disabled:cursor-default"
                        >
                            <span aria-live="polite" className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-0.5">
                                <span className="text-sm font-bold">{sel.label}</span>
                                {sel.future ? (
                                    <span>
                                        <span className="mr-1 text-[11px] text-muted-foreground">定期払いの予定</span>
                                        <span className="text-[15px] font-bold" style={{ color: SPEND, opacity: 0.7 }}>
                                            {formatYen(sel.planned.reduce((sum, item) => sum + item.amount, 0))}
                                        </span>
                                    </span>
                                ) : (
                                <span>
                                    <span className="mr-1 text-[11px] text-muted-foreground">この日</span>
                                    <span className="text-[15px] font-bold" style={{ color: SPEND }}>{formatYen(sel.spend)}</span>
                                    {(sel.special > 0 || sel.work > 0) && (
                                        <span className="text-[11px] text-muted-foreground">
                                            {sel.special > 0 && <span className="mr-2">特別 {formatYen(sel.special)}</span>}
                                            {sel.work > 0 && <span>仕事 {formatYen(sel.work)}</span>}
                                        </span>
                                    )}
                                </span>
                                )}
                                {!sel.future && (
                                <span>
                                    <span className="mr-1 text-[11px] text-muted-foreground">累計</span>
                                    <span className="text-[15px] font-bold">{formatYen(sel.total)}</span>
                                </span>
                                )}
                            </span>
                            <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground">
                                {sel.items.length + sel.planned.length > 0 ? `${sel.items.length + sel.planned.length}件` : "明細なし"}
                                {sel.items.length + sel.planned.length > 0 && <ChevronDown className={cn("size-3.5 transition-transform", "group-data-[state=open]:rotate-180")} />}
                            </span>
                        </CollapsibleTrigger>
                        {sel.items.length + sel.planned.length > 0 && (
                            <CollapsibleContent>
                                <ul className="mt-1 flex flex-col">
                                    {sel.planned.map((item) => (
                                        <li key={`planned-${item.subscriptionId}`} className="flex items-center justify-between gap-2 px-1.5 py-1 text-xs leading-snug text-muted-foreground">
                                            <span className="min-w-0 truncate">
                                                {item.name}
                                                <span className="ml-1.5 rounded border px-1 text-[10px]">予定</span>
                                            </span>
                                            <span className="shrink-0 tabular-nums">{formatYen(item.amount)}</span>
                                        </li>
                                    ))}
                                    {sel.items.map((item) => (
                                        <li key={item.id}>
                                            <button
                                                type="button"
                                                onClick={() => onOpenEntry?.(item.id)}
                                                disabled={!onOpenEntry}
                                                className="flex w-full items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-xs leading-snug hover:bg-muted disabled:pointer-events-none"
                                            >
                                                <span className="min-w-0 truncate">
                                                    {item.title}
                                                    {item.work && <span className="ml-1.5 rounded border px-1 text-[10px]" style={{ color: WORK, borderColor: WORK }}>仕事</span>}
                                                    {item.special && <span className="ml-1.5 rounded border px-1 text-[10px]" style={{ color: SPECIAL, borderColor: SPECIAL }}>特別</span>}
                                                    {item.spreadSourceDate && <span className="ml-1.5 rounded border px-1 text-[10px] text-muted-foreground">按分({formatSpreadSource(item.spreadSourceDate, sel.date)})</span>}
                                                    {item.category && <span className="ml-1.5 text-[10px] text-muted-foreground">{item.category}</span>}
                                                </span>
                                                <span className="flex shrink-0 items-center gap-0.5 tabular-nums">
                                                    {formatYen(item.amount)}
                                                    {onOpenEntry && <ChevronRight className="size-3.5 text-muted-foreground" />}
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </CollapsibleContent>
                        )}
                    </Collapsible>
                )}
                <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="flex items-center gap-1.5"><i className="inline-block w-3.5 border-t-2" style={{ borderColor: SPEND }} />今期の累計</span>
                    {forecast && (
                        <span className="flex items-center gap-1.5"><i className="inline-block w-3.5 border-t-2 border-dotted" style={{ borderColor: SPEND }} />このペースの見込み</span>
                    )}
                    <span className="flex items-center gap-1.5"><i className="inline-block w-3.5 border-t-2" style={{ borderColor: PREV }} />前の期間</span>
                    {income > 0 && (
                        <span className="flex items-center gap-1.5"><i className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: INCOME }} />{bonusExcluded ? "収入（賞与を除く）" : "収入"}</span>
                    )}
                    {showReal && (
                        <span className="flex items-center gap-1.5"><i className="inline-block w-3.5 border-t-2 border-dotted" style={{ borderColor: REAL_INCOME }} />実質収入（収入−投資{estimate ? "の目安" : ""}）</span>
                    )}
                    <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-[2px]" style={{ background: SPEND }} />その日の支出</span>
                    {pace.dailySpecial.some((v) => v > 0) && (
                        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-[2px]" style={{ background: SPECIAL }} />特別な支出</span>
                    )}
                    {pace.dailyWork.some((v) => v > 0) && (
                        <span className="flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-[2px]" style={{ background: WORK }} />仕事関連の支出</span>
                    )}
                    {upcoming && (
                        <span className="flex items-center gap-1.5 tabular-nums"><i className="inline-block size-2.5 rounded-[2px]" style={{ background: SPEND, opacity: 0.3 }} />定期払いの予定 {formatYen(upcoming.total)}</span>
                    )}
                </div>
                {(hasSpendToggles || s.incomeBonus > 0) && (
                    <div className="flex flex-col gap-2 border-t pt-3">
                        {s.incomeBonus > 0 && (
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="text-muted-foreground">収入に含める</span>
                                <ToggleChip label={`賞与 ${formatYen(s.incomeBonus)}`} color={BONUS} on={includeBonus} onChange={onIncludeBonusChange} />
                            </div>
                        )}
                        {filtered && (
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                                グラフの累計は{excludedLabel}を除いた {formatYen(spent)}。前の期間も同じ条件で除いています
                            </div>
                        )}
                        {hasSpendToggles && (
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="text-muted-foreground">累計に含める</span>
                                <ToggleChip label="特別な支出" color={SPECIAL} on={includeSpecial} onChange={setIncludeSpecial} />
                                <ToggleChip label="仕事関連の支出" color={WORK} on={includeWork} onChange={setIncludeWork} />
                            </div>
                        )}
                    </div>
                )}
                <span className="sr-only">{formatDate(data.period.start)}〜{formatDate(data.period.end)}</span>
            </CardContent>
        </Card>
    )
}

/** 累積グラフに含める支出の種類の切り替え（#1282）。オフのときは色の四角を薄くする */
function ToggleChip({ label, color, on, onChange }: { label: string; color: string; on: boolean; onChange: (on: boolean) => void }) {
    return (
        <button
            type="button"
            aria-pressed={on}
            onClick={() => onChange(!on)}
            className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1", on ? "border-current font-semibold" : "text-muted-foreground")}
            style={on ? { color } : undefined}
        >
            <i className="inline-block size-2.5 rounded-[2px]" style={{ background: color, opacity: on ? 1 : 0.35 }} />
            {label}
        </button>
    )
}

/**
 * 横軸の目盛り（#916）。両端の日付を中央寄せで描くと、右端の「10/22」がカードの外で切れていた。
 * 左端は左寄せ、右端は右寄せ、途中（今日）は中央寄せで描く。
 */
function EdgeAlignedTick({
    x = 0,
    y = 0,
    index = 0,
    payload,
    lastIndex,
    format,
}: {
    x?: number
    y?: number
    index?: number
    payload?: { value: number }
    lastIndex: number
    format: (d: number) => string
}) {
    const anchor = index === 0 ? "start" : index === lastIndex ? "end" : "middle"
    const dx = index === 0 ? -X_PADDING : index === lastIndex ? X_PADDING : 0
    return (
        <text x={x + dx} y={y} dy={12} textAnchor={anchor} className="fill-muted-foreground" fontSize={12}>
            {format(payload?.value ?? 0)}
        </text>
    )
}
