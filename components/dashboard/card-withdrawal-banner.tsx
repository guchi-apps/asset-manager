import type { ReactNode } from "react"
import Link from "next/link"
import { ChevronRight, CreditCard } from "lucide-react"

import { revertCardWithdrawalConfirmationAction } from "@/app/actions/ledger"
import { formatYen } from "@/components/ledger/format"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { balanceStatus, isGroupPaid, lowestRemainingGroup, withdrawalTimeline, type WithdrawalGroup, type WithdrawalItem, type WithdrawalStatus } from "@/lib/ledger-card-withdrawal"
import type { CardWithdrawalView } from "@/lib/ledger-card-withdrawal-service"
import { HelpTip } from "@/components/ui/help-tip"

const CHIP: Record<WithdrawalStatus, string> = {
    ok: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    tight: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    shortage: "bg-red-500/10 text-red-600 dark:text-red-400",
}

/** 引き落とし後の残高の色。足りるときは本文の色のまま */
const BALANCE_COLOR: Record<WithdrawalStatus, string> = {
    ok: "",
    tight: "text-amber-700 dark:text-amber-400",
    shortage: "text-red-600 dark:text-red-400",
}

/** `YYYY-MM-DD` を「11/27」にする */
function shortDate(date: string): string {
    return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

/** `YYYY-MM-DD` の曜日 */
function weekday(date: string): string {
    return "日月火水木金土"[new Date(`${date}T00:00:00Z`).getUTCDay()]
}

/** 引き落とし後の残高の表示。マイナスは不足と分かるようにする */
function balanceText(amount: number): string {
    return amount < 0 ? `−${formatYen(-amount)} 不足` : formatYen(amount)
}

/** 閉じた状態でも分かるように、残高が最も少なくなる日と金額を出す */
function summaryOf(groups: readonly WithdrawalGroup[]): { label: string; className: string } {
    const lowest = lowestRemainingGroup(groups)
    if (!lowest) return { label: "引き落とし済み", className: "bg-muted text-muted-foreground" }
    const date = shortDate(lowest.paymentDate)
    const label = lowest.remaining < 0 ? `${formatYen(-lowest.remaining)} 不足（${date}）` : `最低 ${formatYen(lowest.remaining)}（${date}）`
    return { label, className: CHIP[balanceStatus(lowest)] }
}

/** 引き落としの振替が家計簿に入り、残りが無い行（#1653） */
function isFullyPaid(item: WithdrawalItem): boolean {
    return item.paidAmount > 0 && item.amount === 0
}

function DateHeading({ date, label, children }: { date: string; label: string; children: ReactNode }) {
    return (
        <div className="flex items-baseline justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-[15px] font-semibold tabular-nums">
                    {shortDate(date)}（{weekday(date)}）
                </span>
                <span className="text-xs text-muted-foreground">{label}</span>
            </div>
            <span className="shrink-0 text-[15px] font-semibold tabular-nums">{children}</span>
        </div>
    )
}

function BalanceAfter({ amount, className = "" }: { amount: number; className?: string }) {
    return (
        <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="text-xs text-muted-foreground">残高予定</span>
            <span className={`text-xl font-semibold tabular-nums ${className}`}>{balanceText(amount)}</span>
        </div>
    )
}

function CardRow({ item }: { item: WithdrawalItem }) {
    const paid = isFullyPaid(item)
    return (
        <li className="pl-3 text-[13px] text-muted-foreground">
            <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0">{item.cardName}</span>
                <span className="flex shrink-0 items-baseline gap-2">
                    {item.confirmationId != null && <span className="text-xs text-sky-700 dark:text-sky-400">確定</span>}
                    {paid && <span className="text-xs">引き落とし済み</span>}
                    <span className="tabular-nums">{formatYen(item.billedAmount)}</span>
                </span>
            </div>
            {item.paidAmount > 0 && !paid && (
                <div className="text-right text-xs tabular-nums">
                    <span className="mr-3">引き落とし済み {formatYen(item.paidAmount)}</span>残り {formatYen(item.amount)}
                </div>
            )}
            {item.confirmationId != null && (
                <form action={revertCardWithdrawalConfirmationAction.bind(null, item.confirmationId)} className="flex justify-end gap-2 text-xs">
                    <span className="tabular-nums">見込み {formatYen(item.estimatedAmount)}</span>
                    <button type="submit" className="underline underline-offset-2">
                        見込みに戻す
                    </button>
                </form>
            )}
        </li>
    )
}

/**
 * カードの引き落とし口座の残高確認（Issue #1141・#1170）。今後30日に引き落としがあるカードがあるときだけ出す。
 * 置き場所は家計簿の口座タブの上部で、ホームは不足の見込みがあるときだけ出す（#1652）。
 * 場所を取らないよう既定は閉じた1行。引き落とし額は家計簿の取引からの推計（確定請求額ではない）。
 * 口座ごとに、引き落とし日ごとの合計・内訳・引き落とし後の残高予定を日付順に並べる（#1704）。
 * 枠の中に枠を重ねず、区切りは横線だけにする。
 * カード会社のメールの確定額が登録されたもの（#1446。AIDEが `POST /api/card-withdrawals` で入れる）は「確定」を付け、
 * 推計の見込みと「見込みに戻す」を並べる。
 * 給料日以降の引き落としは、口座ごとに推定した給与の見込みを加えて残高を出し、給与の行を挟む。
 * 引き落としの振替がすでに家計簿に入ったもの（#1653）は「引き落とし済み」とし、その日の合計には含めない。
 */
export function CardWithdrawalBanner({ data }: { data: CardWithdrawalView }) {
    const total = data.groups.reduce((sum, g) => sum + g.total, 0)
    const summary = summaryOf(data.groups)

    const banks = new Map<number, WithdrawalGroup[]>()
    for (const g of data.groups) banks.set(g.bankId, [...(banks.get(g.bankId) ?? []), g])

    return (
        <Collapsible defaultOpen={false} className="group rounded-lg border bg-card text-sm">
            <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left" aria-label="カード引き落とし予定を開閉">
                <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
                <CreditCard className="h-4 w-4 shrink-0" />
                <span className="font-medium">カード引き落とし</span>
                <span className={`ml-auto shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums ${summary.className}`}>{summary.label}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
                <div className="divide-y border-t px-3">
                    {[...banks.values()].map((groups) => (
                        <div key={groups[0].bankId} className="divide-y">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-2.5">
                                <span className="font-medium">{groups[0].bankName}</span>
                                <span className="text-xs text-muted-foreground">
                                    いまの残高 <span className="text-sm font-semibold tabular-nums text-foreground">{formatYen(groups[0].balance)}</span>
                                </span>
                            </div>
                            {withdrawalTimeline(groups).map((row) =>
                                row.kind === "salary" ? (
                                    <div key="salary" className="py-2.5">
                                        <DateHeading date={row.date} label="給与（見込み）">
                                            <span className="text-emerald-700 dark:text-emerald-400">+{formatYen(row.amount)}</span>
                                        </DateHeading>
                                        <BalanceAfter amount={row.balanceAfter} />
                                    </div>
                                ) : (
                                    <div key={row.group.paymentDate} className="py-2.5">
                                        <DateHeading date={row.group.paymentDate} label="引き落とし">
                                            {isGroupPaid(row.group) ? <span className="text-muted-foreground">済み</span> : `−${formatYen(row.group.total)}`}
                                        </DateHeading>
                                        <ul className="mt-1 space-y-0.5">
                                            {row.group.items.map((item) => (
                                                <CardRow key={item.cardId} item={item} />
                                            ))}
                                        </ul>
                                        <BalanceAfter amount={row.group.remaining} className={BALANCE_COLOR[balanceStatus(row.group)]} />
                                    </div>
                                )
                            )}
                        </div>
                    ))}
                    <p className="py-2 text-xs text-muted-foreground">
                        今後30日の引き落とし合計 {formatYen(total)}{" "}
                        <HelpTip>残高予定と給与は家計簿からの推計です。「確定」はカード会社の請求額です。「引き落とし済み」は残高に反映済みで、合計に含みません。</HelpTip>{" "}
                        <Link href="/credit-cards" className="whitespace-nowrap underline underline-offset-2">
                            引き落とし設定
                        </Link>
                    </p>
                </div>
            </CollapsibleContent>
        </Collapsible>
    )
}
