"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronLeft, Loader2, Search, SlidersHorizontal, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { CurrencyInput } from "@/components/ui/currency-input"
import { DateField } from "@/components/ui/date-field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetContent, SheetDragHandle, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { EntryFormDialog } from "@/components/ledger/entry-form-dialog"
import { EntryTimeline } from "@/components/ledger/entry-timeline"
import { formatDate, formatYen } from "@/components/ledger/format"
import { nextHistoryLimit } from "@/lib/ledger-account-entries"
import { accountDisplayName, accountDotColor, categoryPathText } from "@/lib/ledger-filters"
import {
    EMPTY_SEARCH_FILTERS,
    SEARCH_KINDS,
    SEARCH_KIND_LABELS,
    countConditions,
    searchQueryString,
    type LedgerSearchFilters,
} from "@/lib/ledger-search"
import type { LedgerAccountView, LedgerCategoryView, LedgerEntryView, LedgerSearchData } from "@/lib/ledger-service"
import { cn } from "@/lib/utils"

/** 入力中の条件。金額は入力欄の文字のまま持つ */
type Draft = Omit<LedgerSearchFilters, "min" | "max"> & { min: string; max: string }

function toDraft(f: LedgerSearchFilters): Draft {
    return { ...f, min: f.min === null ? "" : String(f.min), max: f.max === null ? "" : String(f.max) }
}

function fromDraft(d: Draft): LedgerSearchFilters {
    const amount = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)))
    return { ...d, min: amount(d.min), max: amount(d.max) }
}

function searchHref(filters: LedgerSearchFilters, limit?: number): string {
    const query = searchQueryString(filters, limit)
    return query ? `/ledger/search?${query}` : "/ledger/search"
}

/**
 * 取引明細の検索（Issue #1755）。条件はURLが正で、「検索」を押すと置き換える。
 * 条件の欄は md 以上では常に出し、スマホでは「条件」ボタンから下のシートで開く。
 */
export function SearchContent({ data, filters }: { data: LedgerSearchData; filters: LedgerSearchFilters }) {
    const router = useRouter()
    const [draft, setDraft] = React.useState<Draft>(() => toDraft(filters))
    const [sheetOpen, setSheetOpen] = React.useState(false)
    const [editing, setEditing] = React.useState<LedgerEntryView | null>(null)
    const [isFormOpen, setIsFormOpen] = React.useState(false)
    const [pending, startTransition] = React.useTransition()

    const go = (next: LedgerSearchFilters, limit?: number) => {
        startTransition(() => router.replace(searchHref(next, limit), { scroll: false }))
    }
    const submit = (event: React.FormEvent) => {
        event.preventDefault()
        setSheetOpen(false)
        go(fromDraft(draft))
    }
    const clear = () => {
        setDraft(toDraft(EMPTY_SEARCH_FILTERS))
        setSheetOpen(false)
        go(EMPTY_SEARCH_FILTERS)
    }
    const openSheet = () => {
        // 適用していない前回の入力は捨てる（打ちかけのキーワードは残す）
        setDraft({ ...toDraft(filters), q: draft.q })
        setSheetOpen(true)
    }
    const openEdit = (entry: LedgerEntryView) => {
        setEditing(entry)
        setIsFormOpen(true)
    }

    const conditionCount = countConditions(filters)
    const next = data.hasMore ? nextHistoryLimit(data.limit) : null

    return (
        <div className="flex flex-col gap-3 px-1 pt-4 md:px-2">
            <Link href="/ledger?tab=entries" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                <ChevronLeft className="size-4" />
                取引明細
            </Link>

            <form onSubmit={submit} role="search" className="flex flex-col gap-3 md:rounded-xl md:border md:bg-card md:p-4">
                <div className="flex gap-2">
                    <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            enterKeyHint="search"
                            aria-label="キーワード"
                            placeholder="支払い先・品目・メモで検索"
                            value={draft.q}
                            maxLength={64}
                            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
                            className="pl-9"
                        />
                    </div>
                    <Button type="button" variant="outline" className="shrink-0 md:hidden" onClick={openSheet}>
                        <SlidersHorizontal />
                        条件
                        {conditionCount > 0 && (
                            <span className="rounded-full bg-primary px-1.5 text-[11px] leading-4 text-primary-foreground">{conditionCount}</span>
                        )}
                    </Button>
                </div>
                <div className="hidden flex-col gap-3 md:flex">
                    <ConditionFields idPrefix="panel" draft={draft} setDraft={setDraft} data={data} />
                    <FormActions onClear={clear} />
                </div>
            </form>

            <AppliedChips filters={filters} data={data} onRemove={go} />

            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
                <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-2xl" aria-describedby={undefined}>
                    <SheetDragHandle />
                    <SheetHeader className="pt-1">
                        <SheetTitle>検索条件</SheetTitle>
                    </SheetHeader>
                    <form onSubmit={submit} className="flex min-h-0 flex-col">
                        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-3">
                            <ConditionFields idPrefix="sheet" draft={draft} setDraft={setDraft} data={data} />
                        </div>
                        <div className="border-t px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]">
                            <FormActions onClear={clear} />
                        </div>
                    </form>
                </SheetContent>
            </Sheet>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground" aria-live="polite">
                <span className="font-semibold text-foreground tabular-nums">{data.count.toLocaleString("ja-JP")}件</span>
                <span>
                    支出 <span className="font-semibold text-foreground tabular-nums">{formatYen(data.expense)}</span>
                </span>
                <span>
                    収入 <span className="font-semibold text-foreground tabular-nums">{formatYen(data.income)}</span>
                </span>
                {pending && <Loader2 className="size-4 animate-spin" aria-label="検索中" />}
            </div>

            <div className={cn("flex flex-col gap-3 transition-opacity", pending && "opacity-55")}>
                <EntryTimeline
                    entries={data.entries}
                    accounts={data.accounts}
                    categories={data.categories}
                    onOpen={openEdit}
                    onAddOnDate={() => {}}
                    canAdd={false}
                    emptyText="条件に合う明細はありません"
                />
                {next !== null && (
                    <Button type="button" variant="ghost" className="self-center text-primary" disabled={pending} onClick={() => go(filters, next)}>
                        さらに表示
                    </Button>
                )}
                {data.hasMore && next === null && (
                    <p className="text-center text-xs text-muted-foreground">
                        新しい順に{data.limit}件まで表示しています。条件を追加して絞ってください
                    </p>
                )}
            </div>

            <EntryFormDialog
                open={isFormOpen}
                onOpenChange={setIsFormOpen}
                entry={editing}
                accounts={data.accounts}
                categories={data.categories}
                defaultDate={data.today}
                counterpartyNames={data.counterpartyNames}
                onSaved={() => router.refresh()}
            />
        </div>
    )
}

function FormActions({ onClear }: { onClear: () => void }) {
    return (
        <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClear}>
                条件をクリア
            </Button>
            <Button type="submit" className="min-w-24">
                検索
            </Button>
        </div>
    )
}

function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: React.ReactNode }) {
    return (
        <button
            type="button"
            aria-pressed={pressed}
            onClick={onClick}
            className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs",
                pressed ? "bg-foreground text-background" : "bg-muted text-muted-foreground"
            )}
        >
            {children}
        </button>
    )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1.5 text-xs text-muted-foreground">{label}</legend>
            {children}
        </fieldset>
    )
}

function toggle<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
}

function ConditionFields({
    idPrefix,
    draft,
    setDraft,
    data,
}: {
    idPrefix: string
    draft: Draft
    setDraft: React.Dispatch<React.SetStateAction<Draft>>
    data: LedgerSearchData
}) {
    const [showHidden, setShowHidden] = React.useState(false)
    const patch = (value: Partial<Draft>) => setDraft((d) => ({ ...d, ...value }))
    const year = data.today.slice(0, 4)
    const presets = [
        { label: "全期間", from: "", to: "" },
        { label: "今月分", from: data.periods.current.start, to: data.periods.current.end },
        { label: "先月分", from: data.periods.previous.start, to: data.periods.previous.end },
        { label: "今年", from: `${year}-01-01`, to: `${year}-12-31` },
    ]
    const accounts = data.accounts.filter((a) => showHidden || !a.hidden || draft.accountIds.includes(a.id))
    const hasMoreAccounts = accounts.length < data.accounts.length

    return (
        <>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                <Field label="期間">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <DateField id={`${idPrefix}-from`} value={draft.from} onChange={(from) => patch({ from })} placeholder="開始日" clearable />
                        <span className="text-muted-foreground">〜</span>
                        <DateField id={`${idPrefix}-to`} value={draft.to} onChange={(to) => patch({ to })} placeholder="終了日" clearable />
                    </div>
                    <div className="flex flex-wrap gap-1">
                        {presets.map((p) => (
                            <Chip key={p.label} pressed={draft.from === p.from && draft.to === p.to} onClick={() => patch({ from: p.from, to: p.to })}>
                                {p.label}
                            </Chip>
                        ))}
                    </div>
                </Field>
                <Field label="金額">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <CurrencyInput aria-label="金額の下限" placeholder="下限なし" value={draft.min} onChange={(min) => patch({ min })} allowNegative className="min-w-0" />
                        <span className="text-muted-foreground">〜</span>
                        <CurrencyInput aria-label="金額の上限" placeholder="上限なし" value={draft.max} onChange={(max) => patch({ max })} allowNegative className="min-w-0" />
                    </div>
                </Field>
                <Field label="カテゴリ">
                    <CategorySelect
                        categories={data.categories}
                        value={draft.category}
                        onChange={(category) => patch({ category })}
                    />
                </Field>
            </div>
            <Field label="支払い方法（口座・複数選択）">
                <div className="flex flex-wrap gap-1">
                    {accounts.map((a) => (
                        <Chip key={a.id} pressed={draft.accountIds.includes(a.id)} onClick={() => patch({ accountIds: toggle(draft.accountIds, a.id) })}>
                            <AccountDot account={a} />
                            {accountDisplayName(a)}
                        </Chip>
                    ))}
                    <Chip pressed={draft.unassigned} onClick={() => patch({ unassigned: !draft.unassigned })}>
                        <AccountDot account={null} />
                        口座未定
                    </Chip>
                    {hasMoreAccounts && (
                        <button type="button" className="px-2 py-1 text-xs text-muted-foreground underline" onClick={() => setShowHidden(true)}>
                            非表示の口座も表示
                        </button>
                    )}
                </div>
            </Field>
            <Field label="種類（複数選択）">
                <div className="flex flex-wrap gap-1">
                    {SEARCH_KINDS.map((k) => (
                        <Chip key={k} pressed={draft.kinds.includes(k)} onClick={() => patch({ kinds: toggle(draft.kinds, k) })}>
                            {SEARCH_KIND_LABELS[k]}
                        </Chip>
                    ))}
                </div>
            </Field>
        </>
    )
}

function AccountDot({ account }: { account: LedgerAccountView | null }) {
    return (
        <i
            className="size-2 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
            style={{ backgroundColor: accountDotColor(account?.id ?? null, account?.color) }}
        />
    )
}

function CategorySelect({
    categories,
    value,
    onChange,
}: {
    categories: LedgerCategoryView[]
    value: LedgerSearchFilters["category"]
    onChange: (value: LedgerSearchFilters["category"]) => void
}) {
    const groups = (["EXPENSE", "INCOME"] as const).map((kind) => ({
        kind,
        label: kind === "EXPENSE" ? "支出" : "収入",
        // 大分類の直後にその中分類を並べる
        items: categories
            .filter((c) => c.kind === kind && c.parentId === null)
            .flatMap((top) => [top, ...categories.filter((c) => c.parentId === top.id)]),
    }))

    return (
        <Select
            value={value === null ? "all" : String(value)}
            onValueChange={(v) => onChange(v === "all" ? null : v === "none" ? "none" : Number(v))}
        >
            <SelectTrigger className="w-full" aria-label="カテゴリ">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="all">すべて</SelectItem>
                <SelectItem value="none">未分類</SelectItem>
                {groups.map((group) => (
                    <SelectGroup key={group.kind}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.items.map((c) => (
                            <SelectItem key={c.id} value={String(c.id)} className={cn(c.parentId !== null && "pl-6")}>
                                {c.name}
                            </SelectItem>
                        ))}
                    </SelectGroup>
                ))}
            </SelectContent>
        </Select>
    )
}

/** スマホで適用中の条件を出し、1つずつ外せるようにする（md 以上は条件の欄が見えているので出さない） */
function AppliedChips({
    filters,
    data,
    onRemove,
}: {
    filters: LedgerSearchFilters
    data: LedgerSearchData
    onRemove: (next: LedgerSearchFilters) => void
}) {
    const chips: { label: string; next: LedgerSearchFilters }[] = []
    if (filters.from || filters.to) {
        chips.push({
            label: `${filters.from ? formatDate(filters.from) : ""}〜${filters.to ? formatDate(filters.to) : ""}`,
            next: { ...filters, from: "", to: "" },
        })
    }
    if (filters.min !== null || filters.max !== null) {
        chips.push({
            label: `${filters.min !== null ? formatYen(filters.min) : ""}〜${filters.max !== null ? formatYen(filters.max) : ""}`,
            next: { ...filters, min: null, max: null },
        })
    }
    if (filters.accountIds.length > 0 || filters.unassigned) {
        const names = data.accounts.filter((a) => filters.accountIds.includes(a.id)).map((a) => accountDisplayName(a))
        if (filters.unassigned) names.push("口座未定")
        chips.push({ label: names.join("・") || "口座", next: { ...filters, accountIds: [], unassigned: false } })
    }
    if (filters.category !== null) {
        const byId = new Map(data.categories.map((c) => [c.id, c]))
        const label = filters.category === "none" ? "未分類" : categoryPathText(filters.category, byId) ?? "カテゴリ"
        chips.push({ label, next: { ...filters, category: null } })
    }
    if (filters.kinds.length > 0) {
        chips.push({ label: filters.kinds.map((k) => SEARCH_KIND_LABELS[k]).join("・"), next: { ...filters, kinds: [] } })
    }
    if (chips.length === 0) return null

    return (
        <div className="flex flex-wrap gap-1 md:hidden">
            {chips.map((chip) => (
                <button
                    key={chip.label}
                    type="button"
                    aria-label={`条件「${chip.label}」を外す`}
                    onClick={() => onRemove(chip.next)}
                    className="inline-flex max-w-full items-center gap-1 rounded-full bg-foreground px-3 py-1 text-xs text-background"
                >
                    <span className="truncate">{chip.label}</span>
                    <X className="size-3 shrink-0" />
                </button>
            ))}
        </div>
    )
}
