"use client"

import * as React from "react"
import { ChevronRight, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { getSpendingReview, setHouseholdProfileAction } from "@/app/actions/ledger"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatYen } from "@/components/ledger/format"
import { HOUSEHOLD_PROFILES, HOUSEHOLD_STATS_YEAR } from "@/lib/household-stats"
import type { ReviewRow, ReviewStatus, SpendingReview as Review } from "@/lib/spending-review"
import { cn } from "@/lib/utils"
import { HelpTip } from "@/components/ui/help-tip"

const STATUS: Record<ReviewStatus, { label: string; tag: string; bar: string; diff: string }> = {
    high: { label: "多め", tag: "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300", bar: "bg-orange-600", diff: "text-red-700 dark:text-red-400" },
    normal: { label: "平均並み", tag: "bg-muted text-muted-foreground", bar: "bg-orange-400", diff: "text-muted-foreground" },
    low: { label: "少なめ", tag: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300", bar: "bg-orange-400", diff: "text-emerald-700 dark:text-emerald-400" },
}

function signedYen(value: number): string {
    return `${value < 0 ? "−" : "+"}${formatYen(Math.abs(value))}`
}

/** 年の差の目安。「約17万円」「約8,000円」 */
function yearlyText(monthlyDiff: number): string {
    const yearly = monthlyDiff * 12
    return yearly >= 10000 ? `年 約${Math.round(yearly / 10000)}万円の差` : `年 約${(Math.round(yearly / 1000) * 1000).toLocaleString("ja-JP")}円の差`
}

/** 見直し候補の1行の説明。外食が平均より多ければそれを、無ければいちばん多いカテゴリを出す */
function reason(row: ReviewRow): string {
    if (row.eatingOut && row.eatingOut.amount > row.eatingOut.average) {
        return `外食が月${formatYen(row.eatingOut.amount)}（平均 ${formatYen(row.eatingOut.average)}）`
    }
    return row.largest ? `多いのは「${row.largest.name}」月${formatYen(row.largest.amount)}` : ""
}

/**
 * 家計簿「見直し」タブの支出の見直し（Issue #2028）。
 * 締まった月の平均を世帯の平均（家計調査）と比べ、多い費目と全費目の比較を出す。
 */
export function SpendingReview({
    active,
    refreshKey,
    onSelectCategory,
}: {
    active: boolean
    refreshKey: unknown
    /** 費目の中でいちばん多いカテゴリ（大分類）の詳細を開く */
    onSelectCategory: (topKey: string, topName: string) => void
}) {
    const [data, setData] = React.useState<Awaited<ReturnType<typeof getSpendingReview>>>(null)
    const [failed, setFailed] = React.useState(false)
    const [saving, setSaving] = React.useState(false)
    const [version, setVersion] = React.useState(0)

    React.useEffect(() => {
        if (!active) return
        let cancelled = false
        getSpendingReview()
            .then((result) => {
                if (cancelled) return
                setData(result)
                setFailed(result === null)
            })
            .catch(() => !cancelled && setFailed(true))
        return () => {
            cancelled = true
        }
    }, [active, refreshKey, version])

    const changeProfile = async (profile: string) => {
        setSaving(true)
        try {
            const result = await setHouseholdProfileAction(profile)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            setVersion((v) => v + 1)
        } finally {
            setSaving(false)
        }
    }

    if (failed) return <p className="text-sm text-destructive">支出の見直しを読み込めませんでした。</p>
    if (!data) return <p className="text-sm text-muted-foreground">読み込み中…</p>

    const { review, profile } = data
    if (review.months === 0) {
        return (
            <Card className="gap-2 py-4">
                <CardContent className="px-4 text-sm text-muted-foreground">
                    締まった月の支出がまだありません。1か月分の記録がたまると、世帯の平均と比べられます。
                </CardContent>
            </Card>
        )
    }

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
            <div className="flex min-w-0 flex-col gap-4">
                <Total review={review}>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-xs">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                            比較の相手
                            {saving && <Loader2 className="size-3.5 animate-spin" aria-label="保存中" />}
                        </span>
                        <Select value={profile} onValueChange={changeProfile} disabled={saving}>
                            <SelectTrigger size="sm" className="bg-background" aria-label="比較の相手">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {HOUSEHOLD_PROFILES.map((p) => (
                                    <SelectItem key={p.key} value={p.key}>
                                        {p.label}の平均
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                </Total>
                <Candidates rows={review.candidates} onSelect={onSelectCategory} />
            </div>
            <Comparison review={review} onSelect={onSelectCategory} />
        </div>
    )
}

function Total({ review, children }: { review: Review; children: React.ReactNode }) {
    const diff = review.total - review.averageTotal
    return (
        <Card className="gap-2 py-4">
            <CardContent className="flex flex-col gap-2 px-4">
                <p className="text-xs text-muted-foreground">締まった{review.months}か月の月平均（特別な支出と会社関係を除く）</p>
                <p className="text-3xl font-extrabold tabular-nums">{formatYen(review.total)}</p>
                <p className="text-xs text-muted-foreground">
                    世帯の平均 {formatYen(review.averageTotal)} より{" "}
                    <b className={cn("tabular-nums", diff > 0 ? STATUS.high.diff : STATUS.low.diff)}>{signedYen(diff)}</b>（住まいを除く）
                </p>
                {children}
            </CardContent>
        </Card>
    )
}

function Candidates({ rows, onSelect }: { rows: ReviewRow[]; onSelect: (topKey: string, topName: string) => void }) {
    return (
        <Card className="gap-2 py-4">
            <CardHeader className="px-4">
                <CardTitle className="text-sm">見直し候補</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 px-4">
                {rows.length === 0 && <p className="text-sm text-muted-foreground">平均より大きく多い費目はありません。</p>}
                {rows.map((row, i) => (
                    <button
                        key={row.group}
                        type="button"
                        onClick={() => row.largest && onSelect(row.largest.topKey, row.largest.topName)}
                        className="flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left hover:bg-accent/50"
                    >
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-orange-600 text-xs font-bold text-white">{i + 1}</span>
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-semibold">{row.label}</span>
                            <span className="text-xs text-muted-foreground">{reason(row)}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end tabular-nums">
                            <span className={cn("text-sm font-bold", STATUS.high.diff)}>{signedYen(row.diff)}/月</span>
                            <span className="text-xs text-muted-foreground">{yearlyText(row.diff)}</span>
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                ))}
            </CardContent>
        </Card>
    )
}

function Comparison({ review, onSelect }: { review: Review; onSelect: (topKey: string, topName: string) => void }) {
    // 棒の右端。自分と平均のうち大きい方に少し余白を足す
    const max = Math.max(1, ...review.rows.map((r) => Math.max(r.amount, r.average))) * 1.1
    const percent = (value: number) => `${Math.max(0, Math.min(100, (value / max) * 100))}%`
    return (
        <Card className="min-w-0 gap-2 py-4">
            <CardHeader className="px-4">
                <CardTitle className="text-sm">世帯の平均と比べる</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col px-4">
                <p className="flex items-center gap-1.5 pb-1 text-[11px] text-muted-foreground">
                    <i className="inline-block h-2 w-3.5 rounded-full bg-orange-400" />
                    あなた
                    <i className="ml-2 inline-block h-3 w-[3px] bg-foreground" />
                    平均
                </p>
                {review.rows.map((row) => {
                    const status = STATUS[row.status]
                    return (
                        <button
                            key={row.group}
                            type="button"
                            disabled={!row.largest}
                            onClick={() => row.largest && onSelect(row.largest.topKey, row.largest.topName)}
                            className="flex flex-col gap-1 border-t py-2 text-left enabled:hover:bg-accent/50"
                        >
                            <span className="flex items-center justify-between gap-2">
                                <span className="truncate text-sm font-semibold">{row.label}</span>
                                <span className={cn("shrink-0 rounded-full px-2 text-[11px] font-bold", status.tag)}>{status.label}</span>
                            </span>
                            <span className="relative my-1 block h-2.5 rounded-full bg-muted">
                                <span className={cn("absolute inset-y-0 left-0 rounded-full", status.bar)} style={{ width: percent(row.amount) }} />
                                <span className="absolute -inset-y-1 w-[3px] bg-foreground" style={{ left: percent(row.average) }} />
                            </span>
                            <span className="flex items-baseline justify-between gap-2 tabular-nums">
                                <span className="text-sm">
                                    <b>{formatYen(row.amount)}</b> <span className="text-xs text-muted-foreground">平均 {formatYen(row.average)}</span>
                                </span>
                                <span className={cn("text-sm font-bold", status.diff)}>{signedYen(row.diff)}</span>
                            </span>
                        </button>
                    )
                })}
                <div className="flex flex-col gap-0.5 border-t py-2">
                    <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">住まい</span>
                        <span className={cn("rounded-full px-2 text-[11px] font-bold", STATUS.normal.tag)}>参考（判定しない）</span>
                    </span>
                    <span className="text-sm tabular-nums">
                        <b>{formatYen(review.housing.amount)}</b>{" "}
                        <span className="text-xs text-muted-foreground">平均 {formatYen(review.housing.average)}（持ち家の人も含むため低め）</span>
                    </span>
                </div>
                <p className="pt-1 text-[11px] text-muted-foreground">
                    出典：総務省統計局「家計調査」{HOUSEHOLD_STATS_YEAR}年平均{" "}
                    <HelpTip>
                        税金・社会保険料・保険料は比べません。
                        {review.unmatched > 0 && `比べていない支出が月${formatYen(review.unmatched)}あります。`}
                        費目の対応は下の「カテゴリの設定」で変えられます。
                    </HelpTip>
                </p>
            </CardContent>
        </Card>
    )
}
