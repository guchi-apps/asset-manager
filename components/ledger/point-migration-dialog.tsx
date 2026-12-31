"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { migrateZaimPointsAction } from "@/app/actions/ledger"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatLedgerPointBalance, formatPointAmount, pointBalanceOf, pointDisplayName, zaimPointKey, type PointSettingView } from "@/lib/ledger-points"
import type { LedgerAccountView } from "@/lib/ledger-service"
import type { ZaimPoint } from "@/lib/zaim-aide"

const NEW = "new"
const SKIP = "skip"

/** Zaimのポイント・マイルを家計簿のポイントの口座へ移すダイアログ（Issue #2195） */
export function PointMigrationDialog({
    open,
    points,
    settings,
    accounts,
    onClose,
    onSaved,
}: {
    open: boolean
    points: ZaimPoint[]
    settings: Record<string, PointSettingView>
    /** 移す先に選べるポイントの口座 */
    accounts: LedgerAccountView[]
    onClose: () => void
    onSaved: () => void
}) {
    // 選び直したものだけを持つ。無いものは初期値（同じ名前の口座があればその口座、無ければ新しい口座）
    const [chosen, setChosen] = React.useState<Record<string, string>>({})
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        if (open) setChosen({})
    }, [open])

    const labelOf = (p: ZaimPoint) => pointDisplayName(p.name, settings[zaimPointKey(p.name)])
    const targetOf = (p: ZaimPoint) => {
        if (chosen[p.name]) return chosen[p.name]
        const same = accounts.find((a) => a.name === p.name || a.name === labelOf(p))
        return same ? String(same.id) : NEW
    }
    const items = points
        .filter((p) => targetOf(p) !== SKIP)
        .map((p) => ({ name: p.name, accountId: targetOf(p) === NEW ? null : Number(targetOf(p)) }))

    const submit = async () => {
        setSaving(true)
        try {
            const result = await migrateZaimPointsAction(items)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success("ポイントを口座へ移しました")
            onSaved()
            onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>ポイントを口座へ移す</DialogTitle>
                    <DialogDescription>
                        残高・表示名・色・並びを引き継いだ口座を作ります。移したあとはZaimの値を使わず、残高は手で直します。有効期限の内訳は引き継ぎません。
                    </DialogDescription>
                </DialogHeader>
                <ul className="flex flex-col divide-y">
                    {points.map((p) => {
                        const target = targetOf(p)
                        const existing = accounts.find((a) => String(a.id) === target)
                        return (
                            <li key={p.name} className="flex min-w-0 flex-col gap-1.5 py-2.5">
                                <div className="flex min-w-0 items-baseline justify-between gap-2">
                                    <span className="min-w-0 truncate text-sm font-medium">{labelOf(p)}</span>
                                    <span className="shrink-0 text-sm tabular-nums">{formatPointAmount(p)}</span>
                                </div>
                                <Select value={target} onValueChange={(v) => setChosen((prev) => ({ ...prev, [p.name]: v }))}>
                                    <SelectTrigger className="w-full" aria-label={`${labelOf(p)}の移す先`}>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value={NEW}>新しい口座を作る</SelectItem>
                                        {accounts.map((a) => (
                                            <SelectItem key={a.id} value={String(a.id)}>
                                                既にある口座「{a.name}」にまとめる
                                            </SelectItem>
                                        ))}
                                        <SelectItem value={SKIP}>今は移さない</SelectItem>
                                    </SelectContent>
                                </Select>
                                {existing && (
                                    <p className="text-xs text-muted-foreground">
                                        口座の残高（{formatLedgerPointBalance(pointBalanceOf(existing), existing.pointUnit)}）は変えず、Zaimの表示だけをやめます
                                    </p>
                                )}
                            </li>
                        )
                    })}
                </ul>
                <DialogFooter>
                    <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                        キャンセル
                    </Button>
                    <Button type="button" disabled={saving || items.length === 0} onClick={submit}>
                        {saving && <Loader2 className="animate-spin" />}
                        {items.length}件を移す
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
