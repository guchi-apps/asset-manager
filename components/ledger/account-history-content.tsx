"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ChevronLeft, NotebookPen, Pencil, Scale, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { AccountBalanceChart } from "@/components/ledger/account-balance-chart"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { MileageCard } from "@/components/ledger/mileage-progress"
import { RewardProgressCard } from "@/components/ledger/reward-progress"
import { LinkedCreditCards } from "@/components/credit-cards/linked-cards"
import { AccountSettings } from "@/components/ledger/account-settings"
import { BalanceAdjustDialog } from "@/components/ledger/balance-adjust-dialog"
import { BalanceRecordDialog } from "@/components/ledger/balance-record-dialog"
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog"
import { deleteBalanceRecordAction } from "@/app/actions/ledger"
import { EntryFormDialog } from "@/components/ledger/entry-form-dialog"
import { EntryTimeline } from "@/components/ledger/entry-timeline"
import { formatDate, formatMonthDay, formatSignedYen, formatYen, gainClass } from "@/components/ledger/format"
import { LEDGER_ACCOUNT_KIND_LABELS } from "@/lib/ledger-input"
import { formatLedgerPointBalance, isPointAccount, pointBalanceOf } from "@/lib/ledger-points"
import { PointPendingLine } from "@/components/ledger/point-pending"
import { balanceOnDay } from "@/lib/ledger-balance"
import { BALANCE_RECORD_SOURCE_LABELS } from "@/lib/ledger-balance-record"
import type { BalanceRecordView } from "@/lib/ledger-balance-record-service"
import { canRecordBalance } from "@/lib/ledger-external-balance"
import { resolveAccountValuation, type AccountHoldings, type AccountValuation } from "@/lib/ledger-account-holdings"
import { nextHistoryLimit } from "@/lib/ledger-account-entries"
import { accountDotColor } from "@/lib/ledger-filters"
import type { LedgerAccountHistoryData, LedgerEntryView } from "@/lib/ledger-service"
import { cn } from "@/lib/utils"

/** 口座の取引履歴ページ（Issue #900）。一覧は明細タブと同じ `EntryTimeline`。編集後は `router.refresh()` でページごと取り直す */
export function AccountHistoryContent({ data }: { data: LedgerAccountHistoryData }) {
    const router = useRouter()
    const { account, entries, hasMore, limit } = data
    const [editing, setEditing] = React.useState<LedgerEntryView | null>(null)
    const [addDate, setAddDate] = React.useState<string | null>(null)
    const [isFormOpen, setIsFormOpen] = React.useState(false)
    // 口座の編集ダイアログ（#1051）。口座一覧へ戻らず、この画面の上に出す
    const [editAccountId, setEditAccountId] = React.useState<number | null>(null)
    // ポイントの口座は、アプリで見た残高をここから直接合わせられる（残高調整の取引で差額を残す）
    const [balanceOpen, setBalanceOpen] = React.useState(false)
    // 残高の記録（#2077）。`edit` があればその記録を直す
    const [recordDialog, setRecordDialog] = React.useState<{ edit: BalanceRecordView | null } | null>(null)
    const recordable = canRecordBalance(account)
    const isPoint = isPointAccount(account)
    const next = hasMore ? nextHistoryLimit(limit) : null
    // 証券・投資の口座で投資資産と連携していれば評価額を出す（#1030）。口座タブのカードと同じ関数で決める
    const valuation = resolveAccountValuation(account)
    const investment = valuation.investment

    return (
        <div className="flex flex-col gap-4 px-1 pt-4 pb-8 md:px-2">
            <Link href="/ledger?tab=accounts" className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
                <ChevronLeft className="size-4" />
                口座に戻る
            </Link>
            <div
                className="flex flex-col gap-1 rounded-lg border border-t-[3px] bg-card p-4 shadow-xs"
                style={{ borderTopColor: accountDotColor(account.id, account.color) }}
            >
                <div className="flex items-center gap-2">
                    <h1 className="truncate text-lg font-semibold">{account.name}</h1>
                    <Badge variant="secondary">{LEDGER_ACCOUNT_KIND_LABELS[account.kind]}</Badge>
                    {account.hidden && <Badge variant="outline">非表示</Badge>}
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="ml-auto size-8 shrink-0"
                        aria-label={`${account.name}を編集`}
                        title="口座を編集"
                        onClick={() => setEditAccountId(account.id)}
                    >
                        <Pencil />
                    </Button>
                </div>
                <span className={cn("text-2xl font-semibold tabular-nums", valuation.shown < 0 && "text-destructive")}>
                    {investment && <span className="mr-1.5 text-xs font-normal text-muted-foreground">評価額</span>}
                    {isPoint ? formatLedgerPointBalance(pointBalanceOf(account), account.pointUnit) : formatYen(valuation.shown)}
                </span>
                {isPoint && <PointPendingLine accrual={account.pointAccrual} unit={account.pointUnit} />}
                {isPoint && (
                    <Button type="button" variant="outline" size="sm" className="mt-1 self-start" onClick={() => setBalanceOpen(true)}>
                        <Scale />
                        残高を合わせる
                    </Button>
                )}
                {recordable && account.latestRecord && (
                    <span className="text-xs text-muted-foreground">{formatMonthDay(account.latestRecord.date)}に記録した残高から計算</span>
                )}
                {recordable && (
                    <Button type="button" variant="outline" size="sm" className="mt-1 self-start" onClick={() => setRecordDialog({ edit: null })}>
                        <NotebookPen />
                        残高を記録
                    </Button>
                )}
                {investment && <InvestmentBreakdown investment={investment} />}
                {valuation.needsLink && (
                    <span className="text-xs text-amber-700 dark:text-amber-400">
                        投資資産と連携すると評価額で数えます（「編集」の中身の資産カテゴリで選びます）
                    </span>
                )}
                <span className="text-xs text-muted-foreground">取引 {account.entryCount}件（全期間）</span>
            </div>
            {account.reward && <RewardProgressCard accountId={account.id} reward={account.reward} benefit={account.rewardBenefit} />}
            {account.mileage && <MileageCard accountId={account.id} mileage={account.mileage} />}
            <LinkedCreditCards cards={account.creditCards} />
            {investment && account.holdings ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-[3fr_2fr]">
                    <div className="min-w-0">
                        <AccountBalanceChart series={data.balanceSeries} title="家計簿の残高の推移" />
                    </div>
                    <HoldingsPanel holdings={account.holdings} />
                </div>
            ) : recordable && data.balanceRecords.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-[3fr_2fr]">
                    <div className="min-w-0">
                        <AccountBalanceChart series={data.balanceSeries} />
                    </div>
                    <BalanceRecordsPanel
                        records={data.balanceRecords}
                        onEdit={(edit) => setRecordDialog({ edit })}
                        onDeleted={() => router.refresh()}
                    />
                </div>
            ) : (
                <AccountBalanceChart series={data.balanceSeries} />
            )}
            <EntryTimeline
                entries={entries}
                accounts={data.accounts}
                categories={data.categories}
                onOpen={(entry) => {
                    setEditing(entry)
                    setAddDate(null)
                    setIsFormOpen(true)
                }}
                onAddOnDate={(date) => {
                    setEditing(null)
                    setAddDate(date)
                    setIsFormOpen(true)
                }}
                canAdd
                collapseFutureAfter={data.today}
                emptyText="この口座の取引はまだありません"
                focusAccountId={account.id}
                showReward={!!account.reward}
                dayBalance={(date) => balanceOnDay(data.balanceSeries, date)}
            />
            {next != null && (
                <Button asChild variant="outline">
                    <Link href={`/ledger/accounts/${account.id}?limit=${next}`} scroll={false}>
                        さらに{next - limit}件を表示
                    </Link>
                </Button>
            )}
            {hasMore && next == null && (
                <p className="text-center text-xs text-muted-foreground">新しい{limit}件までを表示しています</p>
            )}
            <EntryFormDialog
                open={isFormOpen}
                onOpenChange={setIsFormOpen}
                entry={editing}
                accounts={data.accounts}
                categories={data.categories}
                defaultDate={addDate ?? data.today}
                defaultAccountId={account.id}
                counterpartyNames={data.counterpartyNames}
                onSaved={() => router.refresh()}
            />
            <BalanceAdjustDialog
                open={balanceOpen}
                accounts={[account]}
                today={data.today}
                onClose={() => setBalanceOpen(false)}
                onSaved={() => router.refresh()}
            />
            <BalanceRecordDialog
                open={recordDialog !== null}
                accounts={[account]}
                today={data.today}
                edit={recordDialog?.edit ?? null}
                onClose={() => setRecordDialog(null)}
                onSaved={() => router.refresh()}
            />
            <AccountSettings
                dialogOnly
                accounts={data.accounts}
                assetCategories={data.assetCategories}
                defaultOpeningDate={data.today}
                today={data.today}
                onChanged={() => router.refresh()}
                editAccountId={editAccountId}
                onEditHandled={() => setEditAccountId(null)}
                onAccountGone={() => router.push("/ledger?tab=accounts")}
            />
        </div>
    )
}

/** 記録の一覧に最初に出す件数 */
const VISIBLE_RECORDS = 8

/** 残高の記録（#2077）の一覧。新しい順。日付・金額の修正と削除ができる */
function BalanceRecordsPanel({
    records,
    onEdit,
    onDeleted,
}: {
    records: BalanceRecordView[]
    onEdit: (record: BalanceRecordView) => void
    onDeleted: () => void
}) {
    const [expanded, setExpanded] = React.useState(false)
    const [deleting, setDeleting] = React.useState<BalanceRecordView | null>(null)
    const visible = expanded ? records : records.slice(0, VISIBLE_RECORDS)
    const remove = async (record: BalanceRecordView) => {
        const result = await deleteBalanceRecordAction(record.id)
        if (!result.success) {
            toast.error(result.error)
            return
        }
        toast.success("記録を削除しました")
        onDeleted()
    }
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 shadow-xs">
            <h2 className="text-sm font-semibold">残高の記録</h2>
            <ul className="flex flex-col text-sm">
                {visible.map((record) => (
                    <li key={record.id} className="flex min-w-0 items-center gap-2 border-b py-1 last:border-b-0">
                        <span className="shrink-0 tabular-nums">{formatDate(record.date)}</span>
                        <Badge variant="secondary">{BALANCE_RECORD_SOURCE_LABELS[record.source]}</Badge>
                        <span className={cn("ml-auto shrink-0 font-medium tabular-nums", record.balance < 0 && "text-destructive")}>{formatYen(record.balance)}</span>
                        <span className="flex shrink-0">
                            <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${formatDate(record.date)}の記録を修正`} onClick={() => onEdit(record)}>
                                <Pencil />
                            </Button>
                            <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${formatDate(record.date)}の記録を削除`} onClick={() => setDeleting(record)}>
                                <Trash2 />
                            </Button>
                        </span>
                    </li>
                ))}
            </ul>
            {records.length > visible.length && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setExpanded(true)}>
                    残り{records.length - visible.length}件を表示
                </Button>
            )}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                title="残高の記録を削除しますか"
                description={
                    deleting ? `${formatDate(deleting.date)}の残高 ${formatYen(deleting.balance)} の記録を消します。残高は、それより前の記録か初期残高から計算し直します。` : ""
                }
                onConfirm={() => {
                    if (deleting) void remove(deleting)
                }}
            />
        </div>
    )
}

/** 評価額で出している口座（#1030）の、家計簿の残高・損益（概算）・評価額の記録日 */
function InvestmentBreakdown({ investment }: { investment: NonNullable<AccountValuation["investment"]> }) {
    const recorded =
        investment.latestRecordedOn == null
            ? "記録なし"
            : investment.oldestRecordedOn && investment.oldestRecordedOn !== investment.latestRecordedOn
              ? `${formatDate(investment.oldestRecordedOn)}〜${formatDate(investment.latestRecordedOn)}`
              : formatDate(investment.latestRecordedOn)
    return (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <div className="flex flex-col">
                <dt>家計簿の残高</dt>
                <dd className="text-sm font-medium text-foreground tabular-nums">{formatYen(investment.ledgerBalance)}</dd>
            </div>
            <div className="flex flex-col">
                <dt>損益（概算）</dt>
                <dd className={cn("text-sm font-medium tabular-nums text-foreground", gainClass(investment.gain))}>
                    {formatSignedYen(investment.gain)}
                    {investment.gainRate != null && `（${investment.gainRate > 0 ? "+" : ""}${(investment.gainRate * 100).toFixed(1)}%）`}
                </dd>
            </div>
            <div className="flex flex-col">
                <dt>評価額の記録日</dt>
                <dd className="text-sm font-medium text-foreground tabular-nums">{recorded}</dd>
            </div>
        </dl>
    )
}

/** 口座の中身（銘柄ごとのカテゴリ）の評価額（#1030）。投資資産の画面と同じ値で、各行からそのカテゴリの画面へ移る */
function HoldingsPanel({ holdings }: { holdings: AccountHoldings }) {
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">中身の評価額</h2>
                <Link href="/assets" className="text-xs text-muted-foreground hover:text-foreground">
                    投資資産で見る ›
                </Link>
            </div>
            <ul className="flex flex-col text-sm">
                {holdings.items.map((item) => (
                    <li key={item.categoryId} className="border-b last:border-b-0">
                        <Link
                            href={`/assets/${item.categoryId}`}
                            className="flex min-w-0 justify-between gap-2 py-1.5 hover:bg-accent/50"
                        >
                            <span className="truncate" title={item.name}>
                                {item.name}
                            </span>
                            <span className="shrink-0 tabular-nums">{item.recordedOn ? formatYen(item.value) : "記録なし"}</span>
                        </Link>
                    </li>
                ))}
            </ul>
            <p className="text-xs text-muted-foreground">最新の記録の評価額です</p>
        </div>
    )
}
