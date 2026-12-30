"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

/** データ連携の「1項目1行」の一覧に使う部品（#2171） */
export function ListGroup({ title, action, children }: { title?: string; action?: React.ReactNode; children: React.ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-1">
            {title && (
                <div className="flex items-center justify-between gap-2 px-1">
                    <h2 className="text-xs font-bold text-muted-foreground">{title}</h2>
                    {action}
                </div>
            )}
            <div className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">{children}</div>
        </section>
    )
}

export function CountBadge({ children }: { children: React.ReactNode }) {
    return (
        <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 px-2 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            {children}
        </span>
    )
}

/** 押すと別画面へ移る行 */
export function LinkRow({ href, title, summary, badge }: { href: string; title: string; summary?: string; badge?: React.ReactNode }) {
    return (
        <Link
            href={href}
            className="flex min-h-10 items-center gap-2 px-3 py-1 md:min-h-11 text-sm hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
            <span className="shrink-0 font-semibold">{title}</span>
            <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{summary}</span>
            {badge}
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
    )
}

/** 件数つきのタブ */
export function CountTabs<K extends string>({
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
        <div role="group" aria-label={label} className="flex gap-1 rounded-lg bg-muted p-1">
            {options.map((option) => (
                <button
                    key={option.key}
                    type="button"
                    aria-pressed={value === option.key}
                    onClick={() => onChange(option.key)}
                    className={cn(
                        "min-h-9 flex-1 rounded-md px-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        value === option.key ? "bg-background font-bold shadow-sm" : "text-muted-foreground"
                    )}
                >
                    {option.label} <span className="tabular-nums">{option.count}</span>
                </button>
            ))}
        </div>
    )
}

/** 対応先の候補1つ（押して選ぶ） */
export function OptionButton({
    selected,
    hit,
    disabled,
    title,
    note,
    amount,
    onClick,
}: {
    selected: boolean
    /** 金額が一致する候補 */
    hit?: boolean
    disabled?: boolean
    title: string
    note?: React.ReactNode
    amount?: string
    onClick: () => void
}) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={onClick}
            className={cn(
                "flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-1 text-left text-sm disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                hit && "border-2 border-emerald-600",
                selected && "border-2 border-primary bg-accent"
            )}
        >
            <span className="min-w-0 flex-1">
                <span className="block truncate">{title}</span>
                {note && <span className="block text-[11px] text-muted-foreground">{note}</span>}
            </span>
            {amount && <span className="shrink-0 font-semibold tabular-nums">{amount}</span>}
        </button>
    )
}
