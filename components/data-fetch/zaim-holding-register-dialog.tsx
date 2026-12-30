"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { formatZaimFetchedAt } from "@/lib/zaim-freshness"
import type { ZaimHoldingCandidate } from "@/lib/zaim-holding-candidates"
import {
    getUnregisteredZaimHoldingsAction,
    registerZaimHoldingsAction,
} from "@/app/actions/zaim"

/**
 * Zaimの保有銘柄のうち、どの資産にも対応付いていないものをまとめて登録する（#1726）。
 *
 * 残高一覧の一括登録（`ZaimBulkRegisterDialog`）の銘柄版。`口座名/銘柄名` をそのまま
 * Zaim表示名に入れるので、翌晩から自動で評価額が入る。
 *
 * - 証券口座の合計を資産として持っている口座の銘柄は選べない（二重計上になる。理由を行に出す）
 * - 同じ口座の同名銘柄（旧NISA・新NISAなど）は合計で1件にまとめてある
 */
type RowState = ZaimHoldingCandidate & { selected: boolean }

export function ZaimHoldingRegisterDialog({
    open,
    onOpenChange,
    onRegistered,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** 登録後に呼ぶ。呼び出し側で画面を作り直す。 */
    onRegistered?: () => void
}) {
    const [rows, setRows] = React.useState<RowState[]>([])
    const [isLoading, setIsLoading] = React.useState(false)
    const [isSaving, setIsSaving] = React.useState(false)
    const [unlinked, setUnlinked] = React.useState<string[]>([])
    const [error, setError] = React.useState<string | null>(null)

    // 開くたびに読み直す。閉じているあいだに対応付けが増えていることがある。
    React.useEffect(() => {
        if (!open) {
            setRows([])
            setError(null)
            return
        }

        let cancelled = false
        setIsLoading(true)
        getUnregisteredZaimHoldingsAction()
            .then((result) => {
                if (cancelled) return
                if (!result.success) {
                    setError(result.error)
                    return
                }
                setUnlinked(result.unlinkedMoneyForward)
                // 既定では選ばない。売却途中の銘柄など、資産として持たないものもある
                setRows(result.candidates.map((candidate) => ({ ...candidate, selected: false })))
            })
            .catch((cause) => {
                console.error("Fetch error:", cause)
                if (!cancelled) setError("Zaimの保有銘柄を取得できませんでした")
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false)
            })

        return () => {
            cancelled = true
        }
    }, [open])

    const selectable = rows.filter((row) => row.accountTotalCategory === null)
    const selectedRows = rows.filter((row) => row.selected)
    const allSelected = selectable.length > 0 && selectedRows.length === selectable.length

    const toggleAll = (next: boolean) => {
        setRows((current) =>
            current.map((row) => (row.accountTotalCategory === null ? { ...row, selected: next } : row))
        )
    }

    const toggleRow = (alias: string, next: boolean) => {
        setRows((current) =>
            current.map((row) => (row.alias === alias ? { ...row, selected: next } : row))
        )
    }

    const handleRegister = async () => {
        setIsSaving(true)
        try {
            const result = await registerZaimHoldingsAction(
                selectedRows.map((row) => ({ alias: row.alias }))
            )
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(`${result.created}件の銘柄を資産として登録しました`, {
                description:
                    result.skipped.length > 0
                        ? `${result.skipped.length}件は登録済みか登録できない状態のため見送りました`
                        : "取得原価は資産詳細の「入金・投資」で記録してください。評価額は翌晩から自動で更新されます",
            })
            onOpenChange(false)
            onRegistered?.()
        } finally {
            setIsSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[640px]">
                <DialogHeader>
                    <DialogTitle>Zaimの保有銘柄から資産を登録</DialogTitle>
                    <DialogDescription>
                        どの資産にも対応付いていない銘柄です。チェックした銘柄を資産として作り、
                        「口座名/銘柄名」をZaim表示名に設定します。いまの評価額も記録します。
                    </DialogDescription>
                </DialogHeader>

                {unlinked.length > 0 && (
                    <p className="rounded-md border border-amber-500/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                        取得元がMEで、Zaimでの名前が無い資産があります（{unlinked.join("、")}）。
                        同じ口座や銘柄を登録すると二重に数えるため、選ばないでください。
                    </p>
                )}

                {isLoading ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" />
                        Zaimの保有銘柄を読み込んでいます
                    </div>
                ) : error ? (
                    <p className="py-6 text-sm text-muted-foreground">{error}</p>
                ) : rows.length === 0 ? (
                    <p className="py-6 text-sm text-muted-foreground">
                        Zaimの保有銘柄はすべて資産に対応付いています。
                    </p>
                ) : (
                    <>
                        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                            <Checkbox
                                id="zaim-holding-all"
                                checked={allSelected}
                                disabled={selectable.length === 0}
                                onCheckedChange={(checked) => toggleAll(checked === true)}
                            />
                            <label htmlFor="zaim-holding-all" className="cursor-pointer">
                                すべて選択
                            </label>
                            <span className="ml-auto tabular-nums">
                                {selectedRows.length}件を選択中
                            </span>
                        </div>

                        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
                            {rows.map((row) => (
                                <HoldingRow key={row.alias} row={row} onToggle={toggleRow} />
                            ))}
                        </div>

                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                            同じ口座の同名銘柄（旧NISA・新NISAなど）は合計で1件にしています。分けて持つなら、登録後に
                            「投資資産の取得元」で同じ表示名をもう1つの資産にも付けます。取得原価は登録後に資産詳細の
                            「入金・投資」で記録してください。
                        </p>
                    </>
                )}

                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
                        キャンセル
                    </Button>
                    <Button
                        onClick={handleRegister}
                        disabled={isSaving || selectedRows.length === 0}
                    >
                        {isSaving && <Loader2 className="size-4 animate-spin" />}
                        {selectedRows.length > 0 ? `${selectedRows.length}件を登録` : "登録"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function HoldingRow({
    row,
    onToggle,
}: {
    row: RowState
    onToggle: (alias: string, next: boolean) => void
}) {
    const blocked = row.accountTotalCategory !== null
    const checkboxId = `zaim-holding-${row.alias}`

    return (
        <div
            className={cn(
                "grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 border-b px-3 py-2.5 last:border-b-0",
                "sm:grid-cols-[auto_minmax(0,1fr)_7rem]",
                !row.selected && "bg-muted/40"
            )}
        >
            <Checkbox
                id={checkboxId}
                className="mt-0.5"
                checked={row.selected}
                disabled={blocked}
                onCheckedChange={(checked) => onToggle(row.alias, checked === true)}
            />
            <div className="min-w-0">
                <label
                    htmlFor={checkboxId}
                    className={cn("block truncate text-sm font-medium", !blocked && "cursor-pointer")}
                >
                    {row.categoryName}
                </label>
                <p className="truncate text-[11px] text-muted-foreground">Zaim表示名: {row.alias}</p>
                <p className="text-[10px] text-muted-foreground">
                    {row.rows > 1 && `${row.rows}行の合計・`}
                    {row.lastUpdatedAt
                        ? `Zaim最終更新 ${formatZaimFetchedAt(row.lastUpdatedAt)}`
                        : "連携なし"}
                </p>
                {blocked && (
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
                        口座の合計を資産「{row.accountTotalCategory}」で反映しているため登録できません（二重に数えます）。
                        銘柄ごとに管理するなら、先に「投資資産の取得元」でその資産を自動取得から外し、資産詳細で
                        評価額を0円にします（外しただけでは最後の値のまま残り、銘柄と二重に数えます）。
                    </p>
                )}
                {!blocked && row.sameNameCategory && (
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
                        同じ名前の資産「{row.sameNameCategory}」があります。手で作ってあるなら、登録せずに
                        「投資資産の取得元」でその資産に表示名を登録します。
                    </p>
                )}
            </div>
            <span className="col-start-2 text-sm font-semibold tabular-nums sm:col-start-3 sm:text-right">
                ¥{row.amount.toLocaleString()}
            </span>
        </div>
    )
}
