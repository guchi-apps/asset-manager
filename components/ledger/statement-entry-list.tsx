"use client"

import * as React from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { CurrencyInput } from "@/components/ui/currency-input"
import { DateField } from "@/components/ui/date-field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { CategoryChoice } from "@/lib/ledger-ai-classify"
import { LEDGER_ENTRY_KIND_LABELS, MANUAL_ENTRY_KINDS, parseYen, type EntryInput, type ManualEntryKind } from "@/lib/ledger-input"
import {
    statementDirection,
    suggestEntry,
    type ExcludeReason,
    type ImportAccount,
    type ReadStatementRow,
} from "@/lib/ledger-statement-import"

/** 画面で確かめている取引1行。読み取った値はそのまま持ち、直した値を別に持つ（画像の重なりは読み取った値で判定する） */
export interface DraftEntry extends ReadStatementRow {
    key: number
    /** null は自動（外す理由が無ければ登録する） */
    checked: boolean | null
    edit: { date?: string; amount?: string; kind?: ManualEntryKind; counterAccountId?: number; categoryId?: number | null }
}

/** 読み取った値と直した値から、登録する形を決める */
export function resolveEntry(
    entry: DraftEntry,
    accountId: number | null,
    accounts: readonly ImportAccount[],
    categories: { EXPENSE: CategoryChoice[]; INCOME: CategoryChoice[] }
) {
    const suggestion = suggestEntry(entry, accountId, accounts)
    const kind = entry.edit.kind ?? suggestion.kind
    const counter = entry.edit.counterAccountId ?? suggestion.counterAccountId
    const counterAccountId = kind === "TRANSFER" && counter !== accountId ? counter : null
    const date = entry.edit.date ?? entry.date
    const amountText = entry.edit.amount ?? String(Math.abs(entry.change))
    const amount = parseYen(amountText)
    const direction = statementDirection(entry, accounts.find((a) => a.id === accountId)?.kind ?? null)
    const categoryChoices = kind === "TRANSFER" ? [] : categories[kind]
    const hint = entry.edit.categoryId !== undefined ? entry.edit.categoryId : entry.categoryId
    const categoryId = categoryChoices.find((c) => c.id === hint)?.id ?? null
    /** この口座の残高が増えるか */
    const incoming = kind === "INCOME" || (kind === "TRANSFER" && direction === "in")
    const valid = accountId !== null && date !== "" && amount !== null && amount > 0 && (kind !== "TRANSFER" || counterAccountId !== null)
    const input: EntryInput | null = !valid
        ? null
        : {
              kind,
              date,
              amount,
              fromAccountId: kind === "TRANSFER" ? (incoming ? counterAccountId : accountId) : kind === "EXPENSE" ? accountId : null,
              toAccountId: kind === "TRANSFER" ? (incoming ? accountId : counterAccountId) : kind === "INCOME" ? accountId : null,
              place: entry.description || null,
              lines: kind === "TRANSFER" ? undefined : [{ name: entry.description, amount, categoryId }],
          }
    return { kind, counterAccountId, date, amountText, categoryId, categoryChoices, incoming, signed: (incoming ? 1 : -1) * (amount ?? 0), input }
}

export type ResolvedEntry = ReturnType<typeof resolveEntry>

const REASON_LABELS: Record<ExcludeReason, string> = {
    duplicate: "ほかの読み取り結果の行と重なっています",
    registered: "登録済み（同じ金額の取引が近い日付にあります）",
    paired: "もう一方の口座の明細と同じ振替です",
    counterpart: "相手の口座に同じ金額の取引があります。二重にならないか確かめてください",
    pendingReceipt: "口座未定の反映待ちに同じ金額の支払いがあります",
}

const NONE = "none"

export function StatementEntryList({
    entries,
    accountId,
    accounts,
    today,
    resolved,
    reasons,
    onChange,
}: {
    entries: readonly DraftEntry[]
    accountId: number | null
    accounts: readonly ImportAccount[]
    today: string
    resolved: ReadonlyMap<number, ResolvedEntry>
    reasons: ReadonlyMap<number, ExcludeReason>
    onChange: (key: number, change: { checked?: boolean; edit?: DraftEntry["edit"] }) => void
}) {
    return (
        <ul className="flex min-w-0 flex-col divide-y">
            {entries.map((entry) => {
                const value = resolved.get(entry.key)
                if (!value) return null
                const reason = reasons.get(entry.key)
                const checked = entry.checked ?? !reason
                const name = entry.description || "明細"
                const edit = (change: DraftEntry["edit"]) => onChange(entry.key, { edit: { ...entry.edit, ...change } })
                return (
                    <li key={entry.key} className="flex min-w-0 gap-2 py-3">
                        <Checkbox
                            className="mt-1"
                            checked={checked}
                            onCheckedChange={(v) => onChange(entry.key, { checked: v === true })}
                            aria-label={`${name}を登録する`}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <span className="truncate text-sm">
                                {name}
                                <span className="ml-2 text-xs text-muted-foreground">{value.incoming ? "入金" : "出金"}</span>
                            </span>
                            {reason && <span className="text-xs text-amber-700 dark:text-amber-400">{REASON_LABELS[reason]}</span>}
                            <div className="grid grid-cols-2 gap-2">
                                <DateField className="min-w-0" value={value.date} max={today} onChange={(date) => edit({ date })} required />
                                <CurrencyInput className="min-w-0" value={value.amountText} onChange={(amount) => edit({ amount })} aria-label="金額（円）" />
                                <Select value={value.kind} onValueChange={(v) => edit({ kind: v as ManualEntryKind })}>
                                    <SelectTrigger className="w-full min-w-0" aria-label="種類">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {MANUAL_ENTRY_KINDS.map((kind) => (
                                            <SelectItem key={kind} value={kind}>
                                                {LEDGER_ENTRY_KIND_LABELS[kind]}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                {value.kind === "TRANSFER" ? (
                                    <Select
                                        value={value.counterAccountId === null ? "" : String(value.counterAccountId)}
                                        onValueChange={(v) => edit({ counterAccountId: Number(v) })}
                                    >
                                        <SelectTrigger className="w-full min-w-0" aria-label={value.incoming ? "振替元の口座" : "振替先の口座"}>
                                            <SelectValue placeholder={value.incoming ? "振替元を選ぶ" : "振替先を選ぶ"} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {accounts
                                                .filter((a) => a.id !== accountId && (!a.hidden || a.id === value.counterAccountId))
                                                .map((a) => (
                                                    <SelectItem key={a.id} value={String(a.id)}>
                                                        {a.name}
                                                    </SelectItem>
                                                ))}
                                        </SelectContent>
                                    </Select>
                                ) : (
                                    <Select
                                        value={value.categoryId === null ? NONE : String(value.categoryId)}
                                        onValueChange={(v) => edit({ categoryId: v === NONE ? null : Number(v) })}
                                    >
                                        <SelectTrigger className="w-full min-w-0" aria-label="カテゴリ">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={NONE}>未分類</SelectItem>
                                            {value.categoryChoices.map((c) => (
                                                <SelectItem key={c.id} value={String(c.id)}>
                                                    {c.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                )}
                            </div>
                        </div>
                    </li>
                )
            })}
        </ul>
    )
}
