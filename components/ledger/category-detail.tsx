"use client"

import * as React from "react"
import Link from "next/link"
import { Loader2 } from "lucide-react"

import { getCategoryDetail } from "@/app/actions/ledger"
import { formatYen } from "@/components/ledger/format"
import { Skeleton } from "@/components/ui/skeleton"
import type { CategoryTrendRow } from "@/lib/ledger-category-trend"
import type { CategoryDetail } from "@/lib/ledger-category-detail-service"
import { searchQueryString, EMPTY_SEARCH_FILTERS } from "@/lib/ledger-search"
import { cn } from "@/lib/utils"

/**
 * カテゴリタブで選んだ大分類の詳細（Issue #1757）。PC・iPadは右のペイン、スマホは下からのシートに出す。
 * 月ごとの推移と中分類はタブが読んだ推移から、支払い先と最近の取引はサーバーから読む（同じ規則で数える）。
 */
export function CategoryDetailBody({
    row,
    kind,
    labels,
    latestIndex,
    partialLast,
    averageNote,
    range,
    refreshKey,
    onOpenEntry,
}: {
    row: CategoryTrendRow
    kind: "expense" | "income"
    labels: string[]
    /** 締まった最新の期間の位置 */
    latestIndex: number
    partialLast: boolean
    averageNote: string
    range: { start: string; end: string } | null
    refreshKey: unknown
    onOpenEntry?: (id: number) => void
}) {
    const [detail, setDetail] = React.useState<CategoryDetail | null>(null)
    const [failed, setFailed] = React.useState(false)

    React.useEffect(() => {
        let cancelled = false
        setFailed(false)
        if (row.outOfRange) return
        getCategoryDetail(row.key, kind)
            .then((result) => {
                if (cancelled) return
                setDetail(result)
                setFailed(result === null)
            })
            .catch(() => !cancelled && setFailed(true))
        return () => {
            cancelled = true
        }
    }, [row.key, row.outOfRange, kind, refreshKey])

    const index = Math.max(0, Math.min(latestIndex, row.values.length - 1))
    const latest = row.values[index] ?? 0
    const children = row.children
        .map((child) => ({ key: child.key, name: child.name, amount: child.values[index] ?? 0 }))
        .filter((child) => child.amount !== 0)
        .sort((a, b) => b.amount - a.amount)
    const childMax = Math.max(...children.map((c) => c.amount), 1)
    const loading = !detail && !failed
    const payeeLabel = kind === "expense" ? "よく使う支払い先" : "おもな入金元"
    const searchHref = range
        ? `/ledger/search?${searchQueryString({
              ...EMPTY_SEARCH_FILTERS,
              category: row.key === "none" ? "none" : Number(row.key),
              kinds: [kind],
              from: range.start,
              to: range.end,
          })}`
        : null

    if (row.outOfRange) {
        // 期間を絞らずに検索する（支出は表より前の月にある）
        const allHref = `/ledger/search?${searchQueryString({ ...EMPTY_SEARCH_FILTERS, category: row.key === "none" ? "none" : Number(row.key), kinds: [kind] })}`
        return (
            <>
                <h3 className="truncate text-base font-bold">{row.name}</h3>
                <p className="text-sm text-muted-foreground">
                    直近{labels.length}か月（{labels[0]}〜{labels[labels.length - 1]}）の支出はありません。見直しの月平均には、それより前の締まった月の支出が入っています。
                </p>
                <Link href={allHref} className="self-end text-sm font-semibold text-orange-700 hover:underline dark:text-orange-300">
                    {row.name}の取引を検索で見る ›
                </Link>
            </>
        )
    }

    return (
        <>
            <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate text-base font-bold">{row.name}</h3>
                    <span className="shrink-0 text-xs text-muted-foreground">直近{labels.length}か月</span>
                </div>
                <div className="flex items-end justify-between gap-2">
                    <div className="flex flex-col">
                        <span className="text-xs text-muted-foreground">{labels[index]}</span>
                        <span className="text-2xl font-extrabold tabular-nums">{formatYen(latest)}</span>
                    </div>
                    <div className="flex flex-col items-end">
                        <span className="text-xs text-muted-foreground">月平均{averageNote && `（${averageNote}）`}</span>
                        <span className="font-bold tabular-nums">{formatYen(row.average)}</span>
                    </div>
                </div>
            </div>

            <TrendBars name={row.name} values={row.values} labels={labels} average={row.average} latestIndex={index} partialLast={partialLast} />

            {children.length > 0 && (
                <section className="flex flex-col gap-1.5">
                    <h4 className="text-sm font-semibold">中分類（{labels[index]}）</h4>
                    {children.map((child) => (
                        <div key={child.key} className="flex flex-col gap-0.5">
                            <div className="flex justify-between gap-2 text-sm">
                                <span className="min-w-0 truncate">{child.name}</span>
                                <span className="shrink-0 tabular-nums">{formatYen(child.amount)}</span>
                            </div>
                            <div className="h-1.5 rounded-full bg-muted">
                                <div className="h-1.5 rounded-full bg-orange-400" style={{ width: `${Math.max(0, (child.amount / childMax) * 100)}%` }} />
                            </div>
                        </div>
                    ))}
                </section>
            )}

            <section className="flex flex-col">
                <h4 className="flex items-center gap-2 pb-1 text-sm font-semibold">
                    {payeeLabel}（{labels.length}か月）
                    {loading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="読み込み中" />}
                </h4>
                {failed && <p className="text-xs text-destructive">読み込めませんでした。</p>}
                {detail && detail.payees.length === 0 && <p className="text-xs text-muted-foreground">取引はありません。</p>}
                {loading && <SkeletonRows widths={["w-36", "w-28", "w-32", "w-24", "w-40"]} />}
                {detail?.payees.map((payee, i) => (
                    <div key={`${payee.place}-${i}`} className="flex justify-between gap-2 border-t py-1.5 text-sm first-of-type:border-t-0">
                        <span className={cn("min-w-0 truncate", payee.place === null && "text-muted-foreground")}>
                            {payee.place ?? "（支払い先なし）"}
                            <span className="ml-1.5 text-xs text-muted-foreground">{payee.count}回</span>
                        </span>
                        <span className="shrink-0 tabular-nums">{formatYen(payee.amount)}</span>
                    </div>
                ))}
            </section>

            {loading && (
                <section className="flex flex-col">
                    <h4 className="pb-1 text-sm font-semibold">最近の取引</h4>
                    <SkeletonRows widths={["w-44", "w-36", "w-48", "w-32", "w-40"]} />
                </section>
            )}
            {detail && detail.recent.length > 0 && (
                <section className="flex flex-col">
                    <h4 className="pb-1 text-sm font-semibold">最近の取引</h4>
                    {detail.recent.map((entry) => (
                        <button
                            key={`${entry.entryId}-${entry.date}`}
                            type="button"
                            disabled={!onOpenEntry}
                            onClick={() => onOpenEntry?.(entry.entryId)}
                            className="flex justify-between gap-2 border-t py-1.5 text-left text-sm first-of-type:border-t-0 hover:bg-accent/50 disabled:hover:bg-transparent"
                        >
                            <span className="min-w-0 truncate">
                                <span className="mr-2 text-xs text-muted-foreground tabular-nums">
                                    {Number(entry.date.slice(5, 7))}/{Number(entry.date.slice(8, 10))}
                                </span>
                                {entry.place ?? entry.name ?? ""}
                            </span>
                            <span className="shrink-0 tabular-nums">{formatYen(entry.amount)}</span>
                        </button>
                    ))}
                </section>
            )}

            {searchHref && (
                <Link href={searchHref} className="self-end text-sm font-semibold text-orange-700 hover:underline dark:text-orange-300">
                    {row.name}の取引を検索で見る ›
                </Link>
            )}
        </>
    )
}

/** 読み込み中の行。取得後の行と同じ高さにして、下の内容とシートが動かないようにする（#1984） */
function SkeletonRows({ widths }: { widths: string[] }) {
    return widths.map((width) => (
        <div key={width} className="flex justify-between gap-2 border-t py-1.5 text-sm first-of-type:border-t-0" aria-hidden>
            <span className="flex h-5 items-center">
                <Skeleton className={cn("h-3.5", width)} />
            </span>
            <span className="flex h-5 items-center">
                <Skeleton className="h-3.5 w-14" />
            </span>
        </div>
    ))
}

const WIDTH = 600
const HEIGHT = 150
const BASE = 128
const TOP = 12

/** 期間ごとの金額の棒グラフ。破線は月平均、締まった最新の期間は濃く、途中の期間は薄く */
function TrendBars({
    name,
    values,
    labels,
    average,
    latestIndex,
    partialLast,
}: {
    name: string
    values: number[]
    labels: string[]
    average: number
    latestIndex: number
    partialLast: boolean
}) {
    const max = Math.max(...values, average, 1)
    const slot = WIDTH / Math.max(values.length, 1)
    const barWidth = Math.min(34, slot - 8)
    const heightOf = (v: number) => (Math.max(v, 0) / max) * (BASE - TOP)
    const averageY = BASE - heightOf(average)
    const last = values.length - 1
    return (
        <div className="flex flex-col gap-1">
            <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-32 w-full" role="img" aria-label={`${name}の月ごとの推移`}>
                <line x1={0} y1={BASE} x2={WIDTH} y2={BASE} className="stroke-border" />
                {values.map((v, i) => {
                    const h = heightOf(v)
                    const x = i * slot + (slot - barWidth) / 2
                    const partial = partialLast && i === last
                    return (
                        <g key={`${labels[i]}-${i}`}>
                            <title>{`${labels[i]} ${formatYen(v)}${partial ? "（途中）" : ""}`}</title>
                            <rect
                                x={x}
                                y={BASE - h}
                                width={barWidth}
                                height={Math.max(h, 1)}
                                rx={3}
                                className={i === latestIndex ? "fill-primary" : partial ? "fill-primary/25" : "fill-primary/55"}
                            />
                            <text x={i * slot + slot / 2} y={HEIGHT - 4} textAnchor="middle" fontSize={20} className="fill-muted-foreground">
                                {labels[i]?.match(/\d+/)?.[0] ?? ""}
                            </text>
                        </g>
                    )
                })}
                {average > 0 && <line x1={0} y1={averageY} x2={WIDTH} y2={averageY} strokeDasharray="6 5" strokeWidth={2} className="stroke-muted-foreground/70" />}
            </svg>
            <p className="text-xs text-muted-foreground">
                破線は月平均（{formatYen(average)}）です。{partialLast && `${labels[last]}は途中のため薄く出しています。`}
            </p>
        </div>
    )
}
