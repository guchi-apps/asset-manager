"use client"

import * as React from "react"
import { Store } from "lucide-react"

import { listPlaceSuggestionsAction } from "@/app/actions/ledger"
import { FieldRow } from "@/components/ledger/field-row"
import { Input } from "@/components/ui/input"
import { jstTodayKey } from "@/lib/date-field"
import { filterPlaceSuggestions, type PlaceSuggestion } from "@/lib/ledger-place-suggestions"
import { cn } from "@/lib/utils"

/** 今年の日付は月日だけ、前の年は年も付ける */
function shortDate(date: string): string {
    const full = date.replaceAll("-", "/")
    return date.slice(0, 4) === jstTodayKey().slice(0, 4) ? full.slice(5) : full
}

/**
 * 「お店・相手」の行。欄を押すと、以前登録したお店を下に並べる（Issue #2112）。
 * 一覧は重ねずに下の行を押し下げる（`RowGroup` が `overflow-hidden` で、重ねると切れるため）。
 */
export function PlaceField({
    id,
    value,
    onChange,
    kind,
    disabled,
    placeholder,
    maxLength,
    trailing,
}: {
    id: string
    value: string
    onChange: (value: string) => void
    kind: "EXPENSE" | "INCOME"
    disabled?: boolean
    placeholder?: string
    maxLength?: number
    /** 入力欄の右に置くもの（地図ボタン） */
    trailing?: React.ReactNode
}) {
    const [open, setOpen] = React.useState(false)
    const [loaded, setLoaded] = React.useState<Partial<Record<"EXPENSE" | "INCOME", PlaceSuggestion[]>>>({})
    const requested = React.useRef(new Set<string>())

    // 欄を初めて押したときに1回だけ読む。失敗したら候補を出さないだけで、次に押したときに読み直す
    React.useEffect(() => {
        if (!open || requested.current.has(kind)) return
        requested.current.add(kind)
        listPlaceSuggestionsAction(kind)
            .then((result) => {
                if (result.success) setLoaded((prev) => ({ ...prev, [kind]: result.data }))
                else requested.current.delete(kind)
            })
            .catch(() => requested.current.delete(kind))
    }, [open, kind])

    const items = open ? filterPlaceSuggestions(loaded[kind] ?? [], value) : []
    const listId = `${id}-suggestions`

    return (
        <div
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
            }}
        >
            <FieldRow icon={Store} htmlFor={id} label="お店・相手">
                <div className="flex items-center gap-2">
                    <Input
                        id={id}
                        value={value}
                        disabled={disabled}
                        placeholder={placeholder}
                        maxLength={maxLength}
                        autoComplete="off"
                        aria-controls={items.length > 0 ? listId : undefined}
                        onFocus={() => setOpen(true)}
                        onClick={() => setOpen(true)}
                        onChange={(e) => {
                            onChange(e.target.value)
                            setOpen(true)
                        }}
                        className="h-9 w-full min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                    />
                    {trailing}
                </div>
            </FieldRow>
            {items.length > 0 && !disabled && (
                <div id={listId} className="pr-4 pb-1.5 pl-12 sm:pr-3.5 sm:pl-[2.875rem]">
                    <p className="pt-1 text-xs text-muted-foreground">{value.trim() ? "候補" : "最近使ったお店"}</p>
                    <ul className="divide-y">
                        {items.map((item) => (
                            <li key={item.name}>
                                <button
                                    type="button"
                                    // 押した瞬間に入力欄のフォーカスが外れると、一覧が先に閉じて押せない（特にiOS）
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                        onChange(item.name)
                                        setOpen(false)
                                    }}
                                    className={cn("flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm", "hover:bg-muted active:bg-muted")}
                                >
                                    <span className="min-w-0 truncate">{item.name}</span>
                                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                        {item.count}回・{shortDate(item.lastDate)}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    )
}
