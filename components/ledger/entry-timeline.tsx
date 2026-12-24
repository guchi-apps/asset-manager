"use client"

import * as React from "react"
import { ChevronDown, ChevronRight, Plus } from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { currentJstYear, formatDate, formatDayHeading, formatYen, yearLabel } from "@/components/ledger/format"
import type { LedgerAccountView, LedgerCategoryView, LedgerEntryView } from "@/lib/ledger-service"
import { accountDisplayName, accountDotColor, dayExpenseTotal, entryCategoryText, isUnassignedEntry, isWorkEntry, settlementTitle, splitFutureEntries } from "@/lib/ledger-filters"
import { isFullPointPaymentEntry } from "@/lib/ledger-point-payment"
import { formatTimeLabel } from "@/lib/date-field"
import { cn } from "@/lib/utils"

/**
 * 明細の一覧（Issue #855）。日付ごとに見出し（その日の支出合計と「＋」）を置き、1件は
 * 「金額（一番大きく）＋口座 → 大分類 › 中分類 · お店 → メモ → 状態の印」の順に並べる。
 */
export function EntryTimeline({
    entries,
    accounts,
    categories,
    onOpen,
    onAddOnDate,
    canAdd,
    emptyText = "この期間の取引はまだありません",
    receiptCandidates,
    focusAccountId,
    dayBalance,
    showReward,
    collapseFutureAfter,
}: {
    entries: LedgerEntryView[]
    accounts: LedgerAccountView[]
    categories: LedgerCategoryView[]
    onOpen: (entry: LedgerEntryView) => void
    onAddOnDate: (date: string) => void
    canAdd: boolean
    /** 0件のときの文言（口座の履歴ページでは差し替える） */
    emptyText?: string
    /** 取引の id → 付けられそうなレシート・メールの件数（#912）。渡さなければ印を出さない */
    receiptCandidates?: Record<number, number>
    /** 口座の履歴ページの口座（#944）。支払いを分けた取引は、この口座で払った分の金額を出す */
    focusAccountId?: number
    /** 日付 → その日の日末残高（#1025）。口座の履歴ページだけが渡す。null・未指定なら出さない */
    dayBalance?: (date: string) => number | null
    /** カード特典の集計をしている口座の履歴ページ（#1532）だけが true にする。確定した支出のうち、特典の対象外のものだけに印を出す（#1544）。切り替えは取引の編集ダイアログ */
    showReward?: boolean
    /** 今日の日付（YYYY-MM-DD）。渡すと、これより後の取引は「今後の予定」の1行に折りたたむ（#1677）。未指定なら全部出す */
    collapseFutureAfter?: string
}) {
    const [showFuture, setShowFuture] = React.useState(false)
    const accountsById = React.useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
    const categoriesById = React.useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])

    if (entries.length === 0) {
        return <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>
    }
    const baseYear = currentJstYear()
    const { future, current } = collapseFutureAfter ? splitFutureEntries(entries, collapseFutureAfter) : { future: [], current: entries }
    const futureExpense = dayExpenseTotal(future)
    const days: { date: string; entries: LedgerEntryView[] }[] = []
    for (const entry of showFuture ? entries : current) {
        const last = days.at(-1)
        if (last && last.date === entry.date) last.entries.push(entry)
        else days.push({ date: entry.date, entries: [entry] })
    }

    return (
        <Card className="gap-0 overflow-hidden py-0">
            <CardContent className="flex flex-col px-0">
                {future.length > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowFuture((v) => !v)}
                        aria-expanded={showFuture}
                        className="flex w-full items-center gap-2 border-b border-dashed px-4 py-2.5 text-left text-[13px] last:border-b-0 hover:bg-accent/50"
                    >
                        {showFuture ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
                        <span className="font-semibold">今後の予定 {future.length}件</span>
                        {futureExpense > 0 && <span className="text-xs text-muted-foreground tabular-nums">支出 {formatYen(futureExpense)}</span>}
                        <span className="ml-auto shrink-0 text-xs font-semibold text-orange-600 dark:text-orange-400">
                            {showFuture ? "隠す" : "表示"}
                        </span>
                    </button>
                )}
                {days.map((day) => {
                    const expense = dayExpenseTotal(day.entries)
                    const balance = dayBalance?.(day.date) ?? null
                    return (
                        <div key={day.date} className="flex flex-col">
                            <div className="flex items-center justify-between gap-2 border-b bg-slate-100 px-4 py-1.5 text-xs text-muted-foreground dark:bg-slate-700/70">
                                <div className="flex min-w-0 items-baseline gap-2">
                                    {yearLabel(day.date, baseYear) && (
                                        <span className="-mr-1 text-[10.5px] tabular-nums">{yearLabel(day.date, baseYear)}</span>
                                    )}
                                    <span className="text-sm font-semibold text-foreground">{formatDayHeading(day.date)}</span>
                                    {expense > 0 && <span className="tabular-nums">支出 {formatYen(expense)}</span>}
                                </div>
                                {balance != null && (
                                    <span className="ml-auto shrink-0 tabular-nums">
                                        残高 <span className={cn("text-[13px] font-semibold text-foreground", balance < 0 && "text-destructive")}>{formatYen(balance)}</span>
                                    </span>
                                )}
                                {canAdd && (
                                    <button
                                        type="button"
                                        onClick={() => onAddOnDate(day.date)}
                                        aria-label={`${formatDayHeading(day.date)}に取引を追加`}
                                        className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-background text-foreground hover:bg-accent"
                                    >
                                        <Plus className="size-4" />
                                    </button>
                                )}
                            </div>
                            {day.entries.map((entry) => (
                                <EntryRow
                                    key={entry.id}
                                    entry={entry}
                                    accountsById={accountsById}
                                    categoriesById={categoriesById}
                                    onOpen={onOpen}
                                    receiptCandidates={receiptCandidates?.[entry.id] ?? 0}
                                    focusAccountId={focusAccountId}
                                    showReward={showReward}
                                />
                            ))}
                        </div>
                    )
                })}
            </CardContent>
        </Card>
    )
}

function EntryRow({
    entry,
    accountsById,
    categoriesById,
    onOpen,
    receiptCandidates,
    focusAccountId,
    showReward,
}: {
    entry: LedgerEntryView
    showReward?: boolean
    accountsById: Map<number, LedgerAccountView>
    categoriesById: Map<number, LedgerCategoryView>
    onOpen: (entry: LedgerEntryView) => void
    receiptCandidates: number
    focusAccountId?: number
}) {
    const isTransfer = entry.kind === "TRANSFER"
    const isAdjustment = entry.kind === "ADJUSTMENT"
    // 精算（立て替えの回収・後払いの支払い。#880）は振替と同じく収支に入らない
    const isSettlement = entry.kind === "SETTLEMENT"
    const muted = isTransfer || isAdjustment || isSettlement || entry.excludeFromTotals
    const accountOf = (id: number | null) => (id != null ? accountsById.get(id) : undefined)
    const primaryId =
        entry.kind === "INCOME" ? entry.toAccountId : isAdjustment || isSettlement ? entry.toAccountId ?? entry.fromAccountId : entry.fromAccountId
    const primary = accountOf(primaryId)
    const payLater = isPayLater(entry)
    // 全額をポイント・クーポンで払った支出（口座を持たない0円の支出。#1693）
    const fullPoint = isFullPointPaymentEntry(entry)
    // 支払いを分けた支出（#944）。口座の履歴では、その口座で払った分を金額に出し、全体の金額とほかの支払いを添える
    const payments = entry.payments
    const focusPart = focusAccountId != null ? payments.find((p) => p.accountId === focusAccountId) : undefined
    const otherPayments = payments.filter((p) => p.accountId !== (focusPart ? focusAccountId : primaryId))

    let amount = formatYen(focusPart ? focusPart.amount : entry.amount)
    if (entry.kind === "INCOME" && entry.amount >= 0) amount = `+${formatYen(entry.amount)}`
    if (isAdjustment || isSettlement) amount = `${entry.toAccountId != null ? "+" : "−"}${formatYen(entry.amount)}`

    let sub: React.ReactNode
    if (isSettlement) {
        sub = <span>精算　{settlementTitle(entry)}</span>
    } else if (isTransfer) {
        sub = (
            <span>
                振替　{accountDisplayName(accountOf(entry.fromAccountId))} ＞ {accountDisplayName(accountOf(entry.toAccountId))}
            </span>
        )
    } else if (isAdjustment) {
        sub = <span>残高調整</span>
    } else {
        const category = entryCategoryText(entry.lines, categoriesById)
        const place = entry.place || entry.lines[0]?.name || null
        sub = (
            <span className="flex min-w-0 gap-x-3 md:grid md:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3rem]">
                <span className={cn("truncate", category.uncategorized ? "font-semibold text-amber-700 dark:text-amber-400" : "text-foreground/80")}>
                    {category.text}
                </span>
                <span className="truncate">{place}</span>
                <span className="shrink-0 tabular-nums">{entry.time && formatTimeLabel(entry.time)}</span>
            </span>
        )
    }

    return (
        <div className="border-b last:border-b-0">
        <button
            type="button"
            onClick={() => onOpen(entry)}
            className="flex w-full flex-col gap-0.5 px-4 py-2.5 text-left hover:bg-accent/50 md:grid md:grid-cols-[10rem_1fr_11rem] md:items-center md:gap-x-4"
        >
            <div className="flex items-baseline justify-between gap-2 md:contents">
                <span
                    className={cn(
                        "shrink-0 text-lg font-bold tabular-nums md:col-start-1",
                        entry.kind === "INCOME" && !muted && entry.amount >= 0 && "text-emerald-600 dark:text-emerald-400",
                        !muted && entry.amount < 0 && "text-orange-700 dark:text-orange-400",
                        muted && "text-muted-foreground"
                    )}
                >
                    {amount}
                </span>
                {!isTransfer && (
                    <span className="flex min-w-0 max-w-[48%] items-center gap-1.5 text-xs md:col-start-3 md:row-start-1 md:max-w-none md:justify-self-end">
                        <span className="flex shrink-0">
                            <i
                                className="size-2 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                                style={{ backgroundColor: payLater ? "#d97706" : accountDotColor(primaryId, isUnassigned(entry) || fullPoint ? null : primary?.color) }}
                            />
                            {payments.length > 0 && !focusPart && otherPayments[0] && (
                                <i
                                    className="-ml-[3px] size-2 shrink-0 rounded-full ring-1 ring-background"
                                    style={{ backgroundColor: accountDotColor(otherPayments[0].accountId, accountOf(otherPayments[0].accountId)?.color) }}
                                />
                            )}
                        </span>
                        <span className={cn("truncate", (isUnassigned(entry) || payLater || fullPoint) && "text-muted-foreground")}>
                            {payLater ? "後払い" : fullPoint ? "ポイント払い" : isUnassigned(entry) ? "口座未定" : accountDisplayName(primary)}
                            {payments.length > 0 && !focusPart && otherPayments.length > 0 && ` ほか${otherPayments.length}`}
                        </span>
                    </span>
                )}
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 md:col-start-2 md:row-start-1">
                <div className="truncate text-xs text-muted-foreground">{sub}</div>
                {focusPart && (
                    <div className="truncate text-xs text-muted-foreground tabular-nums">
                        <span className="mr-3">全体 {formatYen(entry.amount)}</span>
                        {otherPayments.map((p) => (
                            <span key={p.accountId} className="mr-3">{accountDisplayName(accountOf(p.accountId))} {formatYen(p.amount)}</span>
                        ))}
                    </div>
                )}
                {entry.memo && <div className="line-clamp-2 whitespace-pre-line text-xs text-muted-foreground">✎ {entry.memo}</div>}
                <StatusBadges entry={entry} receiptCandidates={receiptCandidates} categoriesById={categoriesById} showReward={!!showReward} />
            </div>
        </button>
        </div>
    )
}

/** その取引が特典の集計に数えられるか（手動の上書きが自動判定より優先。`lib/card-reward.ts` の `isRewardCounted` と同じ） */
function rewardCounted(entry: LedgerEntryView): boolean {
    return entry.rewardOverride ?? entry.rewardAutoReason === null
}

const isUnassigned = isUnassignedEntry

/** 後払いの支出（人に払ってもらった・あとで払う。#880） */
function isPayLater(entry: LedgerEntryView): boolean {
    return entry.kind === "EXPENSE" && entry.fromAccountId == null && !!entry.counterparty
}

/** 待っているもの（カード明細待ち・照合待ち）は色付き、集計に含めない・特別は控えめに */
function StatusBadges({
    entry,
    receiptCandidates,
    categoriesById,
    showReward,
}: {
    entry: LedgerEntryView
    receiptCandidates: number
    categoriesById: Map<number, LedgerCategoryView>
    /** カード特典の印を出すか（#1532。集計をしている口座の履歴ページだけ） */
    showReward: boolean
}) {
    const badges: { label: string; className: string }[] = []
    if (showReward && (entry.kind === "EXPENSE" || entry.kind === "TRANSFER") && entry.status === "CONFIRMED") {
        // 対象外のときだけ印を出す。括弧の中は、手動なら入力した理由（未入力は「手動」）、自動なら当たったキーワード（#1544）
        if (!rewardCounted(entry)) {
            const reason = entry.rewardOverride === false ? entry.rewardOverrideNote || "手動" : `自動: ${entry.rewardAutoReason}`
            badges.push({ label: `特典の対象外（${reason}）`, className: "bg-amber-100 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" })
        }
    }
    // 付けられそうなレシート・メールがあるカード明細（#912）。開くと「レシート・メールを付ける」に候補が出る
    if (receiptCandidates > 0) {
        badges.push({ label: `レシート候補 ${receiptCandidates}`, className: "bg-sky-100 font-semibold text-sky-800 dark:bg-sky-950/60 dark:text-sky-300" })
    }
    // この支払いで付くポイント（#1583）。入れたポイント数と、PayPayなど自動計算の見込みの合計
    if (entry.pointTotal !== 0) {
        badges.push({
            label: `${entry.pointTotal > 0 ? "+" : "−"}${Math.abs(entry.pointTotal).toLocaleString("ja-JP")}pt`,
            className: "bg-emerald-100 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
        })
    }
    // 会社関係のカテゴリの品目を含む明細（#1261）
    if (isWorkEntry(entry, categoriesById)) {
        badges.push({ label: "仕事", className: "bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300" })
    }
    // 紐付けたサブスク（#946）
    if (entry.subscriptionName) {
        badges.push({ label: `定期払い ${entry.subscriptionName}`, className: "bg-teal-100 font-semibold text-teal-800 dark:bg-teal-950/60 dark:text-teal-300" })
    }
    const lend = "bg-teal-100 font-semibold text-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
    const owe = "bg-amber-100 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
    const done = "border text-muted-foreground"
    if (entry.kind === "EXPENSE" && entry.advances.length > 0) {
        const total = entry.advances.reduce((acc, a) => acc + a.amount, 0)
        badges.push(
            entry.advanceRemaining > 0
                ? { label: `立替 ${formatYen(total)}（未回収 ${formatYen(entry.advanceRemaining)}）`, className: lend }
                : { label: `立替 ${formatYen(total)}（回収済み）`, className: done }
        )
    }
    if (isPayLater(entry)) {
        badges.push(
            entry.payLaterRemaining > 0
                ? { label: `後払い（${entry.counterparty}に未払い ${formatYen(entry.payLaterRemaining)}）`, className: owe }
                : { label: `後払い（${entry.counterparty}に支払い済み）`, className: done }
        )
    }
    if (entry.status === "PENDING_STATEMENT") {
        badges.push({ label: isUnassigned(entry) ? "口座未定のカード明細待ち" : "カード明細待ち", className: "bg-violet-100 font-semibold text-violet-700 dark:bg-violet-950/60 dark:text-violet-300" })
    }
    if (entry.status === "MATCH_PENDING") {
        badges.push({ label: "紐付け待ち（集計外）", className: "bg-amber-100 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" })
    }
    // 振替は種類だけで収支に入らない。フラグが効くのは証券口座宛ての「投資へ」の計上だけ（lib/ledger-summary.ts）
    if (entry.excludeFromTotals) badges.push({ label: "集計に含めない", className: "border text-muted-foreground" })
    else if (entry.kind === "TRANSFER" && entry.toAccountKind === "SECURITIES") badges.push({ label: "投資へ", className: "border text-muted-foreground" })
    if (entry.special) badges.push({ label: "特別", className: "border text-muted-foreground" })
    if (entry.spreadMonths != null) badges.push({ label: `${entry.spreadInterval != null && entry.spreadInterval > 1 ? `${entry.spreadInterval}か月ごと` : "毎月"}${entry.spreadMonths}回で按分`, className: "border text-muted-foreground" })
    // 返金と支払いの紐づけ（#1259）。返金側は元の支払い、支払い側は返金の合計を出す
    const refundBadge = "bg-teal-100 font-semibold text-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
    if (entry.refundOf) badges.push({ label: `元の支払い: ${formatDate(entry.refundOf.date)} ${entry.refundOf.label} ${formatYen(entry.refundOf.amount)}`, className: refundBadge })
    if (entry.refunds.length > 0) {
        badges.push({ label: `返金あり −${formatYen(entry.refunds.reduce((acc, r) => acc + r.amount, 0))}`, className: refundBadge })
    }
    if (badges.length === 0) return null
    return (
        <div className="mt-0.5 flex flex-wrap gap-1">
            {badges.map((b) => (
                <span key={b.label} className={cn("rounded-full px-2 text-[10.5px] leading-5", b.className)}>
                    {b.label}
                </span>
            ))}
        </div>
    )
}
