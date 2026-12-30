"use client"

import * as React from "react"
import { ChevronRight, Copy } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import type { ValuationTestResult } from "@/app/actions/zaim"
import { classifyUnmatchedItems, type LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"
import { buildTestRows, SOURCE_LABELS, type TestViewItem } from "@/lib/valuation-test-view"
import { describeZaimFreshness } from "@/lib/zaim-freshness"
import type { ValuationSourceKey } from "@/lib/zaim-match"

export type TestResults = { zaim: ValuationTestResult; moneyForward: ValuationTestResult }

const SOURCE_KEYS = ["ZAIM", "MONEYFORWARD"] as const

const TAG_STYLES: Record<ValuationSourceKey, string> = {
    ZAIM: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
    MONEYFORWARD: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
}

function SourceTag({ source }: { source: ValuationSourceKey }) {
    return (
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${TAG_STYLES[source]}`}>
            {SOURCE_LABELS[source]}
        </span>
    )
}

/** 件数つきの絞り込みボタンの並び */
export function FilterChips<K extends string>({
    label,
    value,
    options,
    onChange,
}: {
    label: string
    value: K
    options: { key: K; label: string; count: number }[]
    onChange: (key: K) => void
}) {
    return (
        <div role="group" aria-label={label} className="flex shrink-0 flex-wrap gap-1.5">
            {options.map((option) => (
                <button
                    key={option.key}
                    type="button"
                    aria-pressed={value === option.key}
                    onClick={() => onChange(option.key)}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${value === option.key ? "border-foreground bg-foreground text-background" : "text-foreground"}`}
                >
                    {option.label} <span className="tabular-nums">{option.count}</span>
                </button>
            ))}
        </div>
    )
}

/** テスト読み込みの結果。投資資産ごとに、反映されないもの（理由つき）を先に出す（#2160） */
export function TestResultView({
    items,
    results,
    ledgerAccounts,
}: {
    items: TestViewItem[]
    results: TestResults
    ledgerAccounts: LedgerAccountNameRef[]
}) {
    const [filter, setFilter] = React.useState<"all" | ValuationSourceKey>("all")
    const bySource = { ZAIM: results.zaim, MONEYFORWARD: results.moneyForward }
    const rows = buildTestRows(items, bySource)
    const sources = SOURCE_KEYS.filter((key) => filter === "all" || filter === key)
    const shows = (row: { source: ValuationSourceKey }) => filter === "all" || row.source === filter
    const reflected = rows.reflected.filter(shows)
    const notReflected = rows.notReflected.filter(shows)
    const countOf = (source: ValuationSourceKey) =>
        [...rows.reflected, ...rows.notReflected].filter((row) => row.source === source).length

    // 家計簿の口座で管理しているものは投資資産への対応付けが要らないので、Zaimの未対応に並べない（#2102）。
    // MEの未対応はZaimで受け持つ口座も並ぶので、家計簿の口座では分けない
    const unmatched = sources.map((source) => {
        const result = bySource[source]
        const names = result.success ? result.unmatched : []
        const classified = classifyUnmatchedItems(names, (name) => name, source === "ZAIM" ? ledgerAccounts : [])
        return { source, names: classified.unmatched.map((u) => u.item), ledgerCount: classified.ledger.length }
    })

    return (
        <>
            <FilterChips
                label="結果の絞り込み"
                value={filter}
                onChange={setFilter}
                options={[
                    { key: "all", label: "すべて", count: rows.reflected.length + rows.notReflected.length },
                    { key: "ZAIM", label: "Zaim", count: countOf("ZAIM") },
                    { key: "MONEYFORWARD", label: "ME", count: countOf("MONEYFORWARD") },
                ]}
            />

            <div className="-mr-2 min-h-40 flex-1 space-y-2 overflow-y-auto pr-2">
                {sources.map((source) => {
                    const result = bySource[source]
                    if (!result.success) {
                        return (
                            <p key={source} className="text-xs text-amber-700 dark:text-amber-500">
                                {result.error}
                            </p>
                        )
                    }
                    const freshness = describeZaimFreshness(result.freshness, SOURCE_LABELS[source])
                    return (
                        <div key={source} className="text-xs">
                            <p className={freshness.warn ? "text-amber-700 dark:text-amber-500" : "text-muted-foreground"}>
                                {freshness.label}
                            </p>
                            {result.warning && <p className="text-amber-700 dark:text-amber-500">{result.warning}</p>}
                        </div>
                    )
                })}

                {notReflected.length > 0 && (
                    <section className="space-y-2">
                        <h3 className="pt-1 text-sm font-semibold text-amber-700 dark:text-amber-500">
                            反映されない（{notReflected.length}件）
                        </h3>
                        <ul className="space-y-2">
                            {notReflected.map((row) => (
                                <li
                                    key={row.id}
                                    className="rounded-lg border border-amber-500 bg-amber-50 p-3 dark:bg-amber-950/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <SourceTag source={row.source} />
                                        <span className="min-w-0 break-words text-sm font-semibold">{row.name}</span>
                                    </div>
                                    <p className="mt-1 break-all text-xs text-muted-foreground">
                                        登録名：{row.alias || "（未設定）"}
                                    </p>
                                    <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-500">
                                        ⚠ {row.reason}
                                    </p>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <section className="space-y-2">
                    <h3 className="pt-1 text-sm font-semibold">反映される（{reflected.length}件）</h3>
                    {reflected.length === 0 ? (
                        <p className="text-xs text-muted-foreground">一致した項目がありません。</p>
                    ) : (
                        <ul className="space-y-2">
                            {reflected.map((row) => (
                                <li key={row.id} className="rounded-lg border p-3">
                                    <div className="flex items-center gap-2">
                                        <SourceTag source={row.source} />
                                        <span className="min-w-0 flex-1 break-words text-sm font-semibold">{row.name}</span>
                                        <span className="whitespace-nowrap text-base font-semibold tabular-nums">
                                            ¥{row.entry.amount.toLocaleString()}
                                        </span>
                                    </div>
                                    <p className="mt-1 break-all text-xs text-muted-foreground">
                                        ← {row.entry.sources.join(" + ")}
                                    </p>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>

                <details className="group rounded-lg border p-3 text-xs">
                    <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-semibold">
                        <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" />
                        どの資産にも対応していない項目（{unmatched.reduce((sum, u) => sum + u.names.length, 0)}件）
                    </summary>
                    <div className="mt-2 space-y-3">
                        {unmatched.map(({ source, names, ledgerCount }) => (
                            <div key={source} className="space-y-1">
                                <div className="flex items-center gap-2">
                                    <SourceTag source={source} />
                                    <span>{bySource[source].success ? `${names.length}件` : "読み込めていません"}</span>
                                </div>
                                <ul>
                                    {names.map((name, index) => (
                                        <li key={`${name}-${index}`} className="flex items-center justify-between gap-2">
                                            <span className="min-w-0 break-all font-mono">{name}</span>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                className="h-7 w-7 shrink-0"
                                                aria-label={`${name}をコピー`}
                                                onClick={() => {
                                                    navigator.clipboard.writeText(name)
                                                    toast.success("コピーしました")
                                                }}
                                            >
                                                <Copy className="h-3 w-3" />
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                                {ledgerCount > 0 && (
                                    <p className="text-muted-foreground">
                                        ほかに家計簿の口座で管理中のものが{ledgerCount}件あります（対応付けは不要）
                                    </p>
                                )}
                            </div>
                        ))}
                    </div>
                </details>
            </div>
        </>
    )
}
