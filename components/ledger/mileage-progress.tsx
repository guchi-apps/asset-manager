"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { deleteMileageSnapshotAction, saveMileageSnapshotAction } from "@/app/actions/ledger"
import { formatDate } from "@/components/ledger/format"
import { Button } from "@/components/ui/button"
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog"
import { CurrencyInput } from "@/components/ui/currency-input"
import { DateField } from "@/components/ui/date-field"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import type { MileageCreditSnapshot, MileageProgress } from "@/lib/etc-mileage"
import { jstTodayKey } from "@/lib/date-field"

/** `YYYY-MM-DD` を「11/20」にする */
function formatMonthDay(date: string): string {
    return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

const SOURCE_LABELS = { manual: "手入力", mf: "ME" } as const

function formatCredit(value: number) {
    return `${value.toLocaleString("ja-JP")}円分`
}

function formatPoints(value: number): string {
    return `${value.toLocaleString("ja-JP")} pt`
}

/** 口座タブの「ポイント」区画に並べる、ETCマイレージのカード。ポイント数と還元額は別のカードにする（押すと口座の詳細へ） */
export function MileagePointCard({ accountId, mileage, kind, handle }: { accountId: number; mileage: MileageProgress; kind: "points" | "credit"; handle?: React.ReactNode }) {
    const label = kind === "points" ? "ETCマイレージ ポイント" : "ETCマイレージ 還元額"
    const value =
        kind === "points"
            ? mileage.points && { text: formatPoints(mileage.points.value), date: mileage.points.date }
            : mileage.credit && { text: formatCredit(mileage.credit.amount), date: mileage.credit.date }
    return (
        <Link
            href={`/ledger/accounts/${accountId}`}
            aria-label={`${label}の詳細を開く`}
            className="flex min-w-0 flex-col gap-1 rounded-lg border border-t-[3px] border-t-violet-400 bg-card p-3 shadow-xs hover:bg-accent/50"
        >
            <span className="flex min-w-0 items-center gap-1.5">
                {handle}
                <span className="min-w-0 text-sm font-medium">{label}</span>
            </span>
            <span className="py-1 text-center text-lg font-semibold tabular-nums">{value ? value.text : "未入力"}</span>
            {value && <span className="text-center text-xs text-muted-foreground">{formatMonthDay(value.date)}時点</span>}
        </Link>
    )
}

/** 口座の詳細画面に出す、ETCマイレージのポイント数と還元額（ETC利用照会の口座） */
export function MileageCard({ accountId, mileage }: { accountId: number; mileage: MileageProgress }) {
    const [inputOpen, setInputOpen] = React.useState(false)
    return (
        <section className="flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-xs" aria-label="ETCマイレージ">
            <h2 className="text-sm font-semibold">ETCマイレージ</h2>
            <dl className="grid grid-cols-2 gap-3">
                <div className="flex min-w-0 flex-col">
                    <dt className="text-xs text-muted-foreground">ポイント{mileage.points && `（${formatMonthDay(mileage.points.date)}時点）`}</dt>
                    <dd className="text-xl font-semibold tabular-nums">{mileage.points ? formatPoints(mileage.points.value) : "未取得"}</dd>
                </div>
                <div className="flex min-w-0 flex-col">
                    <dt className="text-xs text-muted-foreground">
                        還元額{mileage.credit && `（${formatMonthDay(mileage.credit.date)}時点・${SOURCE_LABELS[mileage.credit.source]}）`}
                    </dt>
                    <dd className="text-xl font-semibold tabular-nums">{mileage.credit ? formatCredit(mileage.credit.amount) : "未入力"}</dd>
                </div>
            </dl>
            <p className="text-xs text-muted-foreground">MEから取り込んだ値です。還元額は、ETCマイレージサービスで見た値を手で入れることもできます</p>
            <div className="flex justify-end">
                <Button type="button" variant="outline" size="sm" className="max-sm:w-full" onClick={() => setInputOpen(true)}>
                    還元額を入力
                </Button>
            </div>
            <MileageSnapshotDialog open={inputOpen} onClose={() => setInputOpen(false)} accountId={accountId} snapshots={mileage.snapshots} />
        </section>
    )
}

/** 還元額（日付・円分）の入力と、これまでの入力の一覧 */
function MileageSnapshotDialog({
    open,
    onClose,
    accountId,
    snapshots,
}: {
    open: boolean
    onClose: () => void
    accountId: number
    snapshots: MileageCreditSnapshot[]
}) {
    const router = useRouter()
    const [date, setDate] = React.useState("")
    const [amount, setAmount] = React.useState("")
    const [saving, setSaving] = React.useState(false)
    const [deleting, setDeleting] = React.useState<MileageCreditSnapshot | null>(null)
    const today = jstTodayKey()

    React.useEffect(() => {
        if (!open) return
        setDate(jstTodayKey())
        setAmount("")
    }, [open])

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault()
        event.stopPropagation()
        setSaving(true)
        try {
            const result = await saveMileageSnapshotAction(accountId, { date, amount })
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success("還元額を保存しました")
            router.refresh()
            onClose()
        } finally {
            setSaving(false)
        }
    }

    const handleDelete = async () => {
        if (!deleting) return
        const result = await deleteMileageSnapshotAction(deleting.id)
        if (!result.success) {
            toast.error(result.error)
            return
        }
        toast.success("削除しました")
        setDeleting(null)
        router.refresh()
    }

    return (
        <>
            <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>還元額を入力</DialogTitle>
                        <DialogDescription>
                            ETCマイレージサービスの「還元額」と、その日付を入れます。同じ日付では、手入力がMEの値より優先されます。
                        </DialogDescription>
                    </DialogHeader>
                    <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor="mileage-snapshot-date">日付（値を見た日）</Label>
                                <DateField id="mileage-snapshot-date" value={date} onChange={setDate} max={today} required />
                            </div>
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor="mileage-snapshot-amount">還元額（円分）</Label>
                                <CurrencyInput id="mileage-snapshot-amount" value={amount} onChange={setAmount} required />
                            </div>
                        </div>
                        <DialogFooter>
                            <Button type="submit" disabled={saving || !date || !amount}>
                                {saving && <Loader2 className="animate-spin" />}
                                保存
                            </Button>
                        </DialogFooter>
                    </form>
                    {snapshots.length > 0 && (
                        <div className="flex flex-col gap-1 border-t pt-3">
                            <span className="text-xs text-muted-foreground">これまでの値</span>
                            <ul className="flex flex-col">
                                {snapshots.map((s) => (
                                    <li key={s.id} className="flex items-center justify-between gap-2 border-b border-dashed py-1.5 text-sm last:border-b-0">
                                        <span className="tabular-nums">
                                            {formatDate(s.date)}　{formatCredit(s.amount)}
                                            <span className="ml-2 text-xs text-muted-foreground">{SOURCE_LABELS[s.source ?? "manual"]}</span>
                                        </span>
                                        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`${formatDate(s.date)}の値を削除`} onClick={() => setDeleting(s)}>
                                            <Trash2 />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(next) => !next && setDeleting(null)}
                title="還元額を削除しますか？"
                description={deleting ? `${formatDate(deleting.date)}時点の ${formatCredit(deleting.amount)} を削除します。` : ""}
                onConfirm={handleDelete}
            />
        </>
    )
}
