"use client"

import { ChevronRight, Plus, Split, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { CurrencyInput } from "@/components/ui/currency-input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { EXTERNAL_POINT_LABEL, LATER } from "@/components/ledger/account-picker-pane"
import type { ReceiptLedgerController } from "@/components/ledger/receipt-ledger-panel"
import { formatYen } from "@/components/receipts/receipt-status"
import { cn } from "@/lib/utils"

/** アプリ外のポイント・クーポンの1行（#1692） */
export interface PointRowDraft {
    key: number
    amount: string
}

let pointKey = 0
export const newPointRow = (amount = ""): PointRowDraft => ({ key: ++pointKey, amount })

const parseAmount = (value: string): number => {
    const n = Number(value.replace(/,/g, ""))
    return Number.isFinite(n) ? Math.round(n) : 0
}

/** ポイントの行の合計（円）。分けていなければ 0 */
export function pointRowsSum(enabled: boolean, rows: readonly PointRowDraft[]): number {
    return enabled ? rows.reduce((acc, r) => acc + Math.max(0, parseAmount(r.amount)), 0) : 0
}

/**
 * レシートの「支払いを分ける」（#1692）。手入力フォームの「支払いを分ける」と同じ「口座｜金額｜削除」の行で、
 * 支払い口座（残り）とアプリ外のポイント・クーポンに分ける。分けている間は「支払い口座」の行の代わりに出す。
 * 登録済み・旧運用の明細では出さない。
 */
export function ReceiptPointSplit({
    ctrl,
    enabled,
    rows,
    totalAmount,
    onToggle,
    onRowsChange,
}: {
    ctrl: ReceiptLedgerController
    enabled: boolean
    rows: PointRowDraft[]
    /** 総額（円）。未入力は null */
    totalAmount: number | null
    onToggle: (enabled: boolean) => void
    onRowsChange: (rows: PointRowDraft[]) => void
}) {
    const { state, accountId, receiptId } = ctrl
    if (!state || state.entry) return null
    const accountName = accountId === LATER ? "あとで決める" : state.accounts.find((a) => String(a.id) === accountId)?.name
    const pointSum = pointRowsSum(enabled, rows)
    const paid = totalAmount !== null ? totalAmount - pointSum : null
    const switchId = `receipt-split-pay-${receiptId}`

    return (
        <>
            <div className="flex min-h-12 items-center gap-3 px-4 py-1.5 sm:px-3.5">
                <Split className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <Label htmlFor={switchId} className="min-w-0 flex-1 text-[13px] font-normal sm:text-sm">
                    支払いを分ける（ポイント・現金などと併用）
                </Label>
                <Switch id={switchId} checked={enabled} onCheckedChange={onToggle} />
            </div>
            {enabled && (
                <div className="flex flex-col">
                    {paid === 0 ? (
                        // 全額をポイントで払った（支払0円。#1693）ときは、口座から払う分が無いので口座を選ばせない
                        <div className="grid grid-cols-[minmax(0,1fr)_7rem_2rem] items-center gap-2 px-4 py-2 sm:px-3.5">
                            <span className="flex h-9 min-w-0 items-center rounded-md border border-dashed border-input px-3 text-sm text-muted-foreground">
                                <span className="truncate">口座からの支払いなし</span>
                            </span>
                            <span className="text-right text-sm tabular-nums text-muted-foreground">{formatYen(0)}</span>
                            <span aria-hidden />
                        </div>
                    ) : (
                        <div className="grid grid-cols-[minmax(0,1fr)_7rem_2rem] items-center gap-2 px-4 py-2 sm:px-3.5">
                            <button
                                type="button"
                                id={`receipt-ledger-account-${receiptId}`}
                                aria-label="支払いの1行目の口座"
                                onClick={ctrl.openPicker}
                                className="flex h-9 w-full min-w-0 items-center justify-between gap-1 rounded-md border border-input bg-transparent px-3 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50">
                                <span className={cn("min-w-0 flex-1 truncate", !accountName && "text-muted-foreground")}>{accountName ?? "口座を選ぶ"}</span>
                                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            </button>
                            <span aria-label="支払いの1行目の金額（残り）" className="text-right text-sm tabular-nums text-muted-foreground">
                                {paid !== null && paid > 0 ? formatYen(paid) : "残り"}
                            </span>
                            <span aria-hidden />
                        </div>
                    )}
                    {rows.map((row, index) => (
                        <div key={row.key} className="grid grid-cols-[minmax(0,1fr)_7rem_2rem] items-center gap-2 px-4 py-2 sm:px-3.5">
                            <span className="flex h-9 min-w-0 items-center rounded-md border border-input px-3 text-sm">
                                <span className="truncate">{EXTERNAL_POINT_LABEL}</span>
                            </span>
                            <CurrencyInput
                                aria-label={`支払いの${index + 2}行目の金額`}
                                placeholder="金額"
                                className="h-9 text-right tabular-nums"
                                value={row.amount}
                                onChange={(v) => onRowsChange(rows.map((r) => (r.key === row.key ? { ...r, amount: v } : r)))}
                            />
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                aria-label={`支払いの${index + 2}行目を削除`}
                                onClick={() => {
                                    const next = rows.filter((r) => r.key !== row.key)
                                    // ポイントの行が無くなったら、分けるのをやめる（支払い口座の行に戻す）
                                    if (next.length === 0) onToggle(false)
                                    else onRowsChange(next)
                                }}>
                                <Trash2 />
                            </Button>
                        </div>
                    ))}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-2 sm:px-3.5">
                        <Button type="button" variant="ghost" size="sm" className="-ml-2 text-primary" onClick={() => onRowsChange([...rows, newPointRow()])}>
                            <Plus />
                            ポイント・クーポンを足す
                        </Button>
                        <span className={cn("text-xs tabular-nums", paid !== null && paid < 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                            {paid !== null && paid < 0
                                ? "ポイント・クーポンの金額が総額を超えています"
                                : paid === 0
                                  ? "全額ポイント払い（0円の支出として記録）"
                                  : `支払いの合計 ${formatYen(totalAmount ?? 0)}`}
                        </span>
                    </div>
                </div>
            )}
        </>
    )
}
