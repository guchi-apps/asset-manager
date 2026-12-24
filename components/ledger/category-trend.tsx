"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"

import { getHouseholdAnalysis } from "@/app/actions/ledger"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { CategoryDetailBody } from "@/components/ledger/category-detail"
import { SpendingReview } from "@/components/ledger/spending-review"
import { formatYen } from "@/components/ledger/format"
import { useIsMobile } from "@/hooks/use-mobile"
import { buildCategoryTrend, findUnusualCategories, heatLevel, selectTrendRow, type CategoryTrendRow, type UnusualCategory } from "@/lib/ledger-category-trend"
import { cn } from "@/lib/utils"
import { HelpTip } from "@/components/ui/help-tip"

type Kind = "expense" | "income"

/** ヒートマップの段階ごとの色（0 は金額なし） */
const HEAT_CLASS = [
    "bg-muted text-muted-foreground",
    "bg-orange-100 text-orange-950 dark:bg-orange-950/40 dark:text-orange-100",
    "bg-orange-200 text-orange-950 dark:bg-orange-900/50 dark:text-orange-100",
    "bg-orange-300 text-orange-950 dark:bg-orange-800/70 dark:text-orange-50",
    "bg-orange-400 text-white dark:bg-orange-600",
    "bg-orange-600 text-white dark:bg-orange-500",
] as const

/** 途中の期間の斜線 */
const PARTIAL_STRIPES = "bg-[image:repeating-linear-gradient(135deg,transparent_0_3px,rgb(255_255_255/0.6)_3px_5px)] dark:bg-[image:repeating-linear-gradient(135deg,transparent_0_3px,rgb(0_0_0/0.35)_3px_5px)]"

/** 「2026年11月」「2026年11月分」→「11月」「11月分」 */
export function shortPeriodLabel(label: string): string {
    return label.replace(/^\d{4}年/, "")
}

/** ヒートマップの金額。「4.1万」「8.0千」 */
function compactYen(value: number): string {
    if (value === 0) return "–"
    const abs = Math.abs(value)
    const text = abs >= 10000 ? `${(abs / 10000).toFixed(1)}万` : `${(abs / 1000).toFixed(1)}千`
    return value < 0 ? `−${text}` : text
}

/**
 * 家計簿「カテゴリ」タブのカテゴリ分析（Issue #1270・#1757）。
 * 締まった最新の期間がいつもと違ったカテゴリ、カテゴリ×直近12期間のヒートマップ、選んだカテゴリの詳細を出す。
 * 途中の期間（今日を含む）は平均・比較に入れない。
 * タブはクライアントだけで切り替わる（サーバーのデータは `/ledger` を開いた時のもの）ため、
 * このタブが表示されたとき、および設定を変えて `refreshKey` が変わったときに取り直す。
 */
export function CategoryTrend({
    active,
    refreshKey,
    onOpenEntry,
}: {
    active: boolean
    refreshKey: unknown
    onOpenEntry?: (id: number) => void
}) {
    const [series, setSeries] = React.useState<Awaited<ReturnType<typeof getHouseholdAnalysis>>>(null)
    const [loading, setLoading] = React.useState(false)
    const [failed, setFailed] = React.useState(false)
    const [kind, setKind] = React.useState<Kind>("expense")
    const [selected, setSelected] = React.useState<string | null>(null)
    /** 見直しから選んだカテゴリ。推移の行に無くても詳細を出すために名前を持つ */
    const [picked, setPicked] = React.useState<{ key: string; name: string } | null>(null)
    const [sheetOpen, setSheetOpen] = React.useState(false)
    const isMobile = useIsMobile()
    const gridRef = React.useRef<HTMLDivElement>(null)

    React.useEffect(() => {
        if (!active) return
        let cancelled = false
        setLoading(true)
        getHouseholdAnalysis(0, false, "month")
            .then((result) => {
                if (cancelled) return
                setSeries(result)
                setFailed(result === null)
            })
            .catch(() => !cancelled && setFailed(true))
            .finally(() => !cancelled && setLoading(false))
        return () => {
            cancelled = true
        }
    }, [active, refreshKey])

    const partialLast = series?.ongoing ?? false
    const points = React.useMemo(
        () =>
            (series?.series ?? []).map((p) => ({
                label: shortPeriodLabel(p.period.label),
                start: p.period.start,
                end: p.period.end,
                expenseByCategory: p.summary.expenseByCategory,
                incomeByCategory: p.summary.incomeByCategory,
            })),
        [series]
    )
    const rows = React.useMemo(() => buildCategoryTrend(points, kind, { partialLast }), [points, kind, partialLast])
    const unusual = React.useMemo(() => findUnusualCategories(rows, { partialLast }), [rows, partialLast])
    const labels = points.map((p) => p.label)
    const completed = partialLast ? labels.length - 1 : labels.length
    const averageNote = completed > 0 ? `${labels[0]}〜${labels[completed - 1]}` : ""
    const selectedRow = selectTrendRow(rows, selected, kind === "expense" ? picked : null, labels.length)
    const range = points.length > 0 ? { start: points[0].start, end: points[points.length - 1].end } : null

    const select = (key: string) => {
        setSelected(key)
        if (isMobile) setSheetOpen(true)
    }

    /** 見直し候補・比較の行から、そのカテゴリの詳細を開く。PC・iPadは詳細が下にあるので移動する */
    const openFromReview = (key: string, name: string) => {
        setPicked({ key, name })
        select(key)
        if (!isMobile) gridRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }

    const detail = (row: CategoryTrendRow) => (
        <CategoryDetailBody
            key={`${row.key}-${kind}`}
            row={row}
            kind={kind}
            labels={labels}
            latestIndex={unusual.index}
            partialLast={partialLast}
            averageNote={averageNote}
            range={range}
            refreshKey={refreshKey}
            onOpenEntry={onOpenEntry}
        />
    )

    return (
        <div className="flex flex-col gap-4">
            <SpendingReview
                active={active}
                refreshKey={refreshKey}
                onSelectCategory={(key, name) => {
                    setKind("expense")
                    openFromReview(key, name)
                }}
            />
            {kind === "expense" && rows.length > 0 && unusual.index >= 1 && (
                <UnusualCard label={labels[unusual.index]} baseNote={`${labels[0]}〜${labels[unusual.index - 1]}`} ups={unusual.ups} downs={unusual.downs} onSelect={select} />
            )}
            <div ref={gridRef} className="grid scroll-mt-20 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
                <Card className="min-w-0 gap-2 py-4">
                    <CardHeader className="flex flex-row items-center justify-between gap-2 px-4">
                        <CardTitle className="flex items-center gap-2 text-sm">
                            カテゴリ別の推移
                            {loading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="読み込み中" />}
                        </CardTitle>
                        <div role="radiogroup" aria-label="支出・収入" className="inline-flex rounded-lg bg-muted p-0.5 text-xs">
                            {(
                                [
                                    ["expense", "支出"],
                                    ["income", "収入"],
                                ] as const
                            ).map(([value, label]) => (
                                <button
                                    key={value}
                                    type="button"
                                    role="radio"
                                    aria-checked={kind === value}
                                    onClick={() => setKind(value)}
                                    className={cn("rounded-md px-3 py-1", kind === value ? "bg-background font-semibold shadow-sm" : "text-muted-foreground")}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </CardHeader>
                    <CardContent className="@container flex min-w-0 flex-col gap-2 px-4">
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            色は月平均と比べた多さです
                            {averageNote && <HelpTip>月平均は締まった期間（{averageNote}）だけで出しています。</HelpTip>}
                        </p>
                        {failed && <p className="text-sm text-destructive">推移を読み込めませんでした。</p>}
                        {!failed && !series && <p className="text-sm text-muted-foreground">読み込み中…</p>}
                        {series && rows.length === 0 && <p className="text-sm text-muted-foreground">この期間の{kind === "expense" ? "支出" : "収入"}はありません。</p>}
                        {rows.length > 0 && (
                            <HeatTable
                                rows={rows}
                                labels={labels}
                                partialLast={partialLast}
                                selected={isMobile ? null : selectedRow?.key ?? null}
                                onSelect={select}
                            />
                        )}
                        {rows.length > 0 && <HeatLegend partial={partialLast} />}
                    </CardContent>
                </Card>
                {selectedRow && (
                    <Card className="hidden min-w-0 gap-3 px-4 py-4 md:flex">
                        {detail(selectedRow)}
                    </Card>
                )}
            </div>
            <Sheet open={isMobile && sheetOpen && selectedRow !== null} onOpenChange={setSheetOpen}>
                <SheetContent
                    side="bottom"
                    showCloseButton={false}
                    onOpenAutoFocus={(ev) => ev.preventDefault()}
                    className="mx-auto flex h-[85dvh] flex-col gap-0 overflow-hidden rounded-t-2xl p-0"
                >
                    <div data-sheet-drag-handle className="touch-none px-4 pt-2 pb-1">
                        <div className="mx-auto mb-1 h-1 w-10 rounded-full bg-border" aria-hidden />
                        <SheetTitle className="sr-only">{selectedRow?.name ?? "カテゴリ"}の詳細</SheetTitle>
                    </div>
                    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
                        {selectedRow && detail(selectedRow)}
                    </div>
                </SheetContent>
            </Sheet>
        </div>
    )
}

function UnusualCard({
    label,
    baseNote,
    ups,
    downs,
    onSelect,
}: {
    label: string
    baseNote: string
    ups: UnusualCategory[]
    downs: UnusualCategory[]
    onSelect: (key: string) => void
}) {
    const percent = (rate: number) => `${rate > 0 ? "+" : "−"}${Math.round(Math.abs(rate) * 100)}%`
    return (
        <Card className="gap-2 py-4">
            <CardHeader className="flex flex-col gap-0.5 px-4 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-sm">{label}、いつもと違ったカテゴリ</CardTitle>
                <span className="text-xs text-muted-foreground">{baseNote}の月平均と比べています</span>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 px-4">
                {ups.length === 0 ? (
                    <p className="text-sm text-muted-foreground">大きく増えたカテゴリはありません。</p>
                ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {ups.map((c) => (
                            <button
                                key={c.key}
                                type="button"
                                onClick={() => onSelect(c.key)}
                                className="flex min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left hover:bg-accent/50"
                            >
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-sm font-semibold">{c.name}</span>
                                    <span className="truncate text-xs text-muted-foreground tabular-nums">
                                        {formatYen(c.latest)}（いつもは {formatYen(c.usual)}）
                                    </span>
                                </span>
                                <span className="shrink-0 rounded-full bg-red-100 px-2 text-xs font-bold text-red-700 dark:bg-red-950/50 dark:text-red-300">
                                    {percent(c.rate)}
                                </span>
                            </button>
                        ))}
                    </div>
                )}
                {downs.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                        減ったカテゴリ:{" "}
                        {downs.map((c, i) => (
                            <React.Fragment key={c.key}>
                                {i > 0 && "、"}
                                <button type="button" onClick={() => onSelect(c.key)} className="underline-offset-2 hover:underline">
                                    {c.name}
                                </button>{" "}
                                <span className="font-bold text-emerald-700 tabular-nums dark:text-emerald-400">{percent(c.rate)}</span>
                            </React.Fragment>
                        ))}
                    </p>
                )}
            </CardContent>
        </Card>
    )
}

function HeatTable({
    rows,
    labels,
    partialLast,
    selected,
    onSelect,
}: {
    rows: CategoryTrendRow[]
    labels: string[]
    partialLast: boolean
    selected: string | null
    onSelect: (key: string) => void
}) {
    const last = labels.length - 1
    return (
        <table className="w-full table-fixed border-separate border-spacing-0.5">
            <thead>
                <tr className="text-[11px] text-muted-foreground">
                    <th className="w-[4.75rem] text-left font-normal @2xl:w-28">カテゴリ</th>
                    {labels.map((label, i) => (
                        <th key={`${label}-${i}`} className="font-normal">
                            {/* スマホは1つおきに月の数字だけ */}
                            <span className="@2xl:hidden">{i % 2 === 0 || i === last ? label.match(/\d+/)?.[0] ?? "" : ""}</span>
                            <span className="hidden @2xl:inline">{label}</span>
                            {partialLast && i === last && <span className="hidden text-[10px] @2xl:block">途中</span>}
                        </th>
                    ))}
                    <th className="w-14 text-right font-normal @2xl:w-20">月平均</th>
                </tr>
            </thead>
            <tbody>
                {rows.map((row) => {
                    const isSelected = row.key === selected
                    return (
                        <tr key={row.key} className="cursor-pointer" onClick={() => onSelect(row.key)}>
                            <td className={cn("rounded-md", isSelected && "bg-orange-50 dark:bg-orange-950/30")}>
                                <button
                                    type="button"
                                    onClick={(ev) => {
                                        ev.stopPropagation()
                                        onSelect(row.key)
                                    }}
                                    aria-pressed={isSelected}
                                    className={cn(
                                        "block w-full truncate px-1 py-1 text-left text-xs font-semibold @2xl:text-sm",
                                        row.key === "none" && "text-muted-foreground",
                                        isSelected && "text-orange-700 dark:text-orange-300"
                                    )}
                                >
                                    {row.name}
                                </button>
                            </td>
                            {row.values.map((value, i) => (
                                <td
                                    key={i}
                                    title={`${labels[i]} ${formatYen(value)}`}
                                    className={cn(
                                        "h-7 overflow-hidden rounded-[5px] text-center text-[11px] whitespace-nowrap tabular-nums",
                                        HEAT_CLASS[heatLevel(value, row.average)],
                                        partialLast && i === last && PARTIAL_STRIPES
                                    )}
                                >
                                    <span className="hidden @2xl:inline">{compactYen(value)}</span>
                                </td>
                            ))}
                            <td className="pr-1 text-right text-[11px] text-muted-foreground tabular-nums @2xl:text-xs">
                                <span className="@2xl:hidden">{compactYen(row.average)}</span>
                                <span className="hidden @2xl:inline">{formatYen(row.average)}</span>
                            </td>
                        </tr>
                    )
                })}
            </tbody>
        </table>
    )
}

function HeatLegend({ partial }: { partial: boolean }) {
    const swatch = "inline-block h-2.5 w-3.5 rounded-[3px]"
    return (
        <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
            少ない
            {[1, 2, 3, 4, 5].map((level) => (
                <i key={level} className={cn(swatch, HEAT_CLASS[level])} />
            ))}
            多い
            <i className={cn(swatch, "ml-2", HEAT_CLASS[0])} />
            なし
            {partial && (
                <>
                    <i className={cn(swatch, "ml-2", HEAT_CLASS[3], PARTIAL_STRIPES)} />
                    途中の月
                </>
            )}
        </div>
    )
}
