"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatYen } from "@/components/ledger/format"
import { splitEntryBySubscriptionsAction } from "@/app/actions/ledger"
import { SPLIT_MAX_PARTS, validateSplitParts } from "@/lib/ledger-subscription-split"
import type { LedgerSubscriptionState } from "@/lib/ledger-subscription-service"
import { HelpTip } from "@/components/ui/help-tip"

/**
 * まとめて請求されたカード明細を、定期払いごとの支出に分けて紐付ける（Issue #2003）。
 * 対象はカード明細フィード口座の確定済みの支出だけ（`state.split` が null なら出さない）。
 * 分けると明細の金額が変わるので、成功したら `onSplit` で編集画面を閉じてもらう。
 */
export function SubscriptionSplitSection({
    entryId,
    split,
    onSplit,
}: {
    entryId: number
    split: NonNullable<LedgerSubscriptionState["split"]>
    onSplit: () => void
}) {
    const total = split.total
    const [open, setOpen] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
    // 選んだ定期払い id → 入力中の金額（文字列）
    const [picked, setPicked] = React.useState<Record<number, string>>({})

    const parts = Object.entries(picked).map(([id, amount]) => ({ subscriptionId: Number(id), amount: amount.trim() === "" ? NaN : Number(amount) }))
    const sum = parts.reduce((acc, p) => acc + (Number.isFinite(p.amount) ? p.amount : 0), 0)
    const invalid = parts.length === 0 ? null : validateSplitParts(total, parts)

    const toggle = (id: number, amount: number | null) =>
        setPicked((current) => {
            const next = { ...current }
            if (id in next) delete next[id]
            else if (Object.keys(next).length < SPLIT_MAX_PARTS) next[id] = amount != null ? String(amount) : ""
            return next
        })

    const run = async () => {
        setBusy(true)
        try {
            const result = await splitEntryBySubscriptionsAction(entryId, parts)
            if (!result.success) return void toast.error(result.error)
            toast.success("定期払いごとに分けました")
            onSplit()
        } finally {
            setBusy(false)
        }
    }

    if (split.blockedReason) {
        return <p className="text-xs text-muted-foreground">定期払いに分けて紐付ける: {split.blockedReason}</p>
    }
    if (!open) {
        return (
            <div className="flex flex-col gap-1">
                <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setOpen(true)}>
                    定期払いに分けて紐付ける
                </Button>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    まとめて請求された明細向け
                    <HelpTip>まとめて請求された明細（例: {formatYen(3360)}＝{formatYen(3000)}＋{formatYen(360)}）を、定期払いごとの支払いに分けます。</HelpTip>
                </p>
            </div>
        )
    }
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-2.5">
            <p className="text-sm font-medium">定期払いに分けて紐付ける（{formatYen(total)}）</p>
            <p className="text-xs text-muted-foreground">
                選んだ定期払いごとに支払いを作ります。合計が{formatYen(total)}になれば、この明細が最後の1件になります。足りない分はこの明細に残ります（定期払いは付きません）。口座・日付は変わりません。元には戻せません。
            </p>
            <ul className="flex flex-col gap-1.5">
                {split.options.map((o) => {
                    const checked = o.id in picked
                    return (
                        <li key={o.id} className="flex min-w-0 items-center gap-2">
                            <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                                <input type="checkbox" className="size-4 shrink-0" checked={checked} disabled={busy} onChange={() => toggle(o.id, o.amount)} />
                                <span className="min-w-0 truncate">
                                    {o.name}
                                    {o.ended ? "（解約済み）" : ""}
                                </span>
                            </label>
                            {checked && (
                                <Input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    className="h-8 w-24 shrink-0 text-right tabular-nums"
                                    aria-label={`${o.name}の金額`}
                                    value={picked[o.id]}
                                    disabled={busy}
                                    onChange={(e) => setPicked((current) => ({ ...current, [o.id]: e.target.value }))}
                                />
                            )}
                        </li>
                    )
                })}
            </ul>
            <p className={`text-xs tabular-nums ${invalid ? "text-destructive" : "text-muted-foreground"}`}>
                <span className="mr-3">合計 {formatYen(sum)}</span>
                <span className="mr-3">明細 {formatYen(total)}</span>
                残り {formatYen(total - sum)}{invalid ? `　${invalid}` : ""}
            </p>
            <div className="flex gap-1.5">
                <Button type="button" size="sm" disabled={busy || parts.length === 0 || invalid !== null} onClick={() => void run()}>
                    {busy && <Loader2 className="animate-spin" />}
                    分けて紐付ける
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                    やめる
                </Button>
            </div>
        </div>
    )
}
