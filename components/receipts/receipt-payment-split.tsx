"use client"

import { ChevronRight, Plus, Split, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { CurrencyInput } from "@/components/ui/currency-input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { EXTERNAL_POINT, EXTERNAL_POINT_LABEL, LATER } from "@/components/ledger/account-picker-pane"
import { newPayRow, type ReceiptLedgerController, type ReceiptPaySplit } from "@/components/ledger/receipt-ledger-panel"
import { formatYen } from "@/components/receipts/receipt-status"
import { cn } from "@/lib/utils"

const ROW_CLASS = "grid grid-cols-[minmax(0,1fr)_7rem_2rem] items-center gap-2 px-4 py-2 sm:px-3.5"

/** 口座を選ぶボタン（手入力の「支払いを分ける」の行と同じ見た目） */
function AccountButton({ id, label, name, onClick }: { id: string; label: string; name: string | undefined; onClick: () => void }) {
    return (
        <button
            type="button"
            id={id}
            aria-label={label}
            onClick={onClick}
            className="flex h-9 w-full min-w-0 items-center justify-between gap-1 rounded-md border border-input bg-transparent px-3 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <span className={cn("min-w-0 flex-1 truncate", !name && "text-muted-foreground")}>{name ?? "口座を選ぶ"}</span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
    )
}

/**
 * レシートの「支払いを分ける」（#1692・#1694）。手入力フォームと同じ「口座｜金額｜削除」の行で、
 * 1行目の支払い口座が残りを持ち、足した行（登録済みの口座・アプリ外のポイント・クーポン）に金額を入れる。
 * 分けている間は「支払い口座」の行の代わりに出す。登録済み・旧運用の明細では出さない。
 */
export function ReceiptPaymentSplit({
    ctrl,
    split,
    totalAmount,
}: {
    ctrl: ReceiptLedgerController
    split: ReceiptPaySplit
    /** 総額（円）。未入力は null */
    totalAmount: number | null
}) {
    const { state, accountId, receiptId } = ctrl
    if (!state || state.entry) return null
    const accountName = (value: string) => {
        if (value === LATER) return "あとで決める"
        if (value === EXTERNAL_POINT) return EXTERNAL_POINT_LABEL
        return state.accounts.find((a) => String(a.id) === value)?.name
    }
    const { enabled, rows, paid, primaryAmount } = split
    const switchId = `receipt-split-pay-${receiptId}`

    return (
        <>
            <div className="flex min-h-12 items-center gap-3 px-4 py-1.5 sm:px-3.5">
                <Split className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <Label htmlFor={switchId} className="min-w-0 flex-1 text-[13px] font-normal sm:text-sm">
                    支払いを分ける（ポイント・現金などと併用）
                </Label>
                <Switch id={switchId} checked={enabled} onCheckedChange={split.toggle} />
            </div>
            {enabled && (
                <div className="flex flex-col">
                    {paid === 0 ? (
                        // 全額をポイントで払った（支払0円。#1693）ときは、口座から払う分が無いので口座を選ばせない
                        <div className={ROW_CLASS}>
                            <span className="flex h-9 min-w-0 items-center rounded-md border border-dashed border-input px-3 text-sm text-muted-foreground">
                                <span className="truncate">口座からの支払いなし</span>
                            </span>
                            <span className="text-right text-sm tabular-nums text-muted-foreground">{formatYen(0)}</span>
                            <span aria-hidden />
                        </div>
                    ) : (
                        <div className={ROW_CLASS}>
                            <AccountButton
                                id={`receipt-ledger-account-${receiptId}`}
                                label="支払いの1行目の口座"
                                name={accountName(accountId)}
                                onClick={() => ctrl.openPicker()}
                            />
                            <span aria-label="支払いの1行目の金額（残り）" className="text-right text-sm tabular-nums text-muted-foreground">
                                {primaryAmount !== null && primaryAmount > 0 ? formatYen(primaryAmount) : "残り"}
                            </span>
                            <span aria-hidden />
                        </div>
                    )}
                    {rows.map((row, index) => (
                        <div key={row.key} className={ROW_CLASS}>
                            <AccountButton
                                id={`receipt-pay-row-${row.key}`}
                                label={`支払いの${index + 2}行目の口座`}
                                name={accountName(row.accountId)}
                                onClick={() => ctrl.openPicker(row.key)}
                            />
                            <CurrencyInput
                                aria-label={`支払いの${index + 2}行目の金額`}
                                placeholder="金額"
                                className="h-9 text-right tabular-nums"
                                value={row.amount}
                                onChange={(v) => split.setRows(rows.map((r) => (r.key === row.key ? { ...r, amount: v } : r)))}
                            />
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                aria-label={`支払いの${index + 2}行目を削除`}
                                onClick={() => {
                                    const next = rows.filter((r) => r.key !== row.key)
                                    // 足した行が無くなったら、分けるのをやめる（支払い口座の行に戻す）
                                    if (next.length === 0) split.toggle(false)
                                    else split.setRows(next)
                                }}>
                                <Trash2 />
                            </Button>
                        </div>
                    ))}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-2 sm:px-3.5">
                        <Button type="button" variant="ghost" size="sm" className="-ml-2 text-primary" onClick={() => split.setRows([...rows, newPayRow()])}>
                            <Plus />
                            支払いを足す
                        </Button>
                        <span className={cn("text-xs tabular-nums", split.error ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                            {split.error ?? (paid === 0 ? "全額ポイント払い（0円の支出として記録）" : `支払いの合計 ${formatYen(totalAmount ?? 0)}`)}
                        </span>
                    </div>
                </div>
            )}
        </>
    )
}
