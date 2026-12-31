"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { CurrencyInput } from "@/components/ui/currency-input"
import { DateField } from "@/components/ui/date-field"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { setAccountBalanceAction } from "@/app/actions/ledger"
import { useExternalBalances } from "@/components/ledger/use-external-balances"
import { ZaimHoldField } from "@/components/ledger/zaim-hold-field"
import { adjustsByRecord, externalSourceLabel, unreadSourceLabel } from "@/lib/ledger-external-balance"
import { balanceSourceAt } from "@/lib/ledger-sources/routing"
import { isPointAccount, pointBalanceOf, pointUnitLabel } from "@/lib/ledger-points"
import type { LedgerAccountView } from "@/lib/ledger-service"
import { HelpTip } from "@/components/ui/help-tip"

/**
 * 口座の残高を手で直す（Issue #1032）。その日の終わりの実際の残高を入れると、今の計算との差額を
 * 残高調整の取引として残す（収支には含めない）。明細が届く口座・残高の記録のある口座では、取引を作らず残高の記録にする（#2077）。口座設定の「残高を直す」と、取引入力の詳細設定の両方から使う。
 * `accounts` が2件以上のときだけ口座を選べる（1件なら口座は固定）。
 */
export function BalanceAdjustDialog({
    open,
    accounts,
    initialAccountId,
    today,
    onClose,
    onSaved,
}: {
    open: boolean
    accounts: LedgerAccountView[]
    /** 開いたときに選んでおく口座。見つからなければ先頭 */
    initialAccountId?: number | null
    today: string
    onClose: () => void
    onSaved: () => void
}) {
    const [accountId, setAccountId] = React.useState<number | null>(null)
    const [balance, setBalance] = React.useState("")
    const [date, setDate] = React.useState(today)
    const [saving, setSaving] = React.useState(false)

    const account = accounts.find((a) => a.id === accountId) ?? null
    // 残高調整の取引ではなく、残高の記録にする口座か（#2077）
    const byRecord = account !== null && adjustsByRecord(account, account.latestRecord !== null)
    const { balances: zaimBalances, loading: zaimLoading, unread } = useExternalBalances("", open && byRecord)
    const zaim = account ? zaimBalances.get(account.id) : undefined
    const [holdZaim, setHoldZaim] = React.useState(true)
    // 残高を読む前から名前を出せるよう、口座の取り込み元の設定から決める（MEへ切り替えた口座はMEの残高。#2130）
    const balanceSource = account ? balanceSourceAt(account, today) : "none"
    const provider = balanceSource === "mf" ? "mf" : null
    const source = externalSourceLabel(provider)
    const unreadSource = unreadSourceLabel([provider], unread)
    const canHold = byRecord && zaim !== undefined && zaim.lastUpdatedAt === null
    // Zaimの残高が出る可能性のある口座は、読み終えるまで保存させない（「Zaimが更新されるまで使う」が付かないため）
    const zaimPending = byRecord && balanceSource !== "none" && zaimLoading

    // 開くたびに口座・日付・残高を初期化する
    React.useEffect(() => {
        if (!open) return
        const first = accounts.find((a) => a.id === initialAccountId) ?? accounts[0] ?? null
        setAccountId(first?.id ?? null)
        setBalance(first ? String(pointBalanceOf(first)) : "")
        setDate(today)
        setHoldZaim(true)
        // accounts は開いている間の再描画で変わりうるが、入力中の値を巻き戻さないため open の切り替わりだけで初期化する
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, initialAccountId, today])

    const handleAccountChange = (value: string) => {
        const next = accounts.find((a) => a.id === Number(value))
        setAccountId(next?.id ?? null)
        if (next) setBalance(String(pointBalanceOf(next)))
    }

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault()
        event.stopPropagation()
        if (!account || zaimPending) return
        setSaving(true)
        try {
            // Zaimの残高を読めないときは、同じ日の記録に控えてある値を消さない
            const kept = !zaim && account.latestRecord?.date === date ? account.latestRecord.zaimAmount : null
            const result = await setAccountBalanceAction(account.id, balance, date, canHold && holdZaim ? zaim.amount : kept)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(byRecord ? "残高を記録しました" : "残高を直しました。差額を残高調整として記録しました")
            onSaved()
            onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{account ? `${account.name} の残高を直す` : "残高を直す"}</DialogTitle>
                    <DialogDescription>
                        その日の終わりの実際の残高を入れてください。{" "}
                        <HelpTip>
                            {byRecord
                                ? "この日の残高として記録します。取引は作らず、この日までの明細があとから届いても残高は変わりません。"
                                : "今の計算との差額を、残高調整の取引として記録します（収支には含めません）。"}
                        </HelpTip>
                    </DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
                    {accounts.length > 1 && (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <Label htmlFor="balance-account">口座</Label>
                            <Select value={accountId === null ? "" : String(accountId)} onValueChange={handleAccountChange}>
                                <SelectTrigger id="balance-account" className="w-full">
                                    <SelectValue placeholder="口座を選ぶ" />
                                </SelectTrigger>
                                <SelectContent>
                                    {accounts.map((a) => (
                                        <SelectItem key={a.id} value={String(a.id)}>
                                            {a.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <Label htmlFor="balance-date">日付</Label>
                            <DateField id="balance-date" value={date} onChange={setDate} required />
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <Label htmlFor="balance-amount">実際の残高（{account && isPointAccount(account) ? pointUnitLabel(account.pointUnit) : "円"}）</Label>
                            <CurrencyInput id="balance-amount" allowNegative value={balance} onChange={setBalance} required />
                        </div>
                    </div>
                    {canHold && <ZaimHoldField source={source} checked={holdZaim} onCheckedChange={setHoldZaim} />}
                    {account && isPointAccount(account) && balanceSource !== "none" && (
                        <p className="text-xs text-muted-foreground">
                            残高の取得元が{source}のため、読めている間は{source}の残高が出ます。手入力の残高を出すには、口座の編集で「取らない」にします。
                        </p>
                    )}
                    <p role="status" className="text-xs text-muted-foreground empty:hidden">
                        {zaimPending
                            ? `${source}の残高を確認しています…`
                            : byRecord && balanceSource !== "none" && unreadSource
                              ? `${source}の残高を読めなかったため、「${source}が更新されるまで使う」は選べません`
                              : null}
                    </p>
                    <DialogFooter>
                        <Button type="submit" disabled={saving || !account || zaimPending}>
                            {saving && <Loader2 className="animate-spin" />}
                            残高を直す
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
