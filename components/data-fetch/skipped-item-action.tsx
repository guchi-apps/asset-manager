"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
    applySkippedItemAction,
    keepCurrentValueAction,
    prepareSkippedItemAction,
    type SkippedItemPreview,
} from "@/app/actions/data-fetch-items"
import { resolveSkippedItemAction } from "@/lib/data-fetch-resolve"
import type { DataFetchItemView } from "@/lib/data-fetch-log"

const ACTION_LABEL = {
    acceptValue: "この値で記録する",
    zeroAndDetach: "0円で記録して自動取得から外す",
} as const

function yen(value: number): string {
    return `¥${value.toLocaleString()}`
}

/**
 * 見送った明細から、その値を記録する・0円にして自動取得から外す（#1724）・今の記録のままにする（#1767）。
 *
 * 押すとまずサーバーで明細が古くなっていないか・取得原価が残っていないかを確かめ、
 * 確認ダイアログを出す。売却を記録する前に評価額を下げると、売却フォームが元本・実現損益を
 * 計算できなくなるため、取得原価が残るアセットでは先に資産詳細で売却を記録するよう案内する。
 */
export function SkippedItemActions({ item }: { item: DataFetchItemView }) {
    const router = useRouter()
    const action = resolveSkippedItemAction(item)
    const [preview, setPreview] = React.useState<SkippedItemPreview | null>(null)
    const [isLoading, setIsLoading] = React.useState(false)
    const [isApplying, setIsApplying] = React.useState(false)
    const [isKeepOpen, setIsKeepOpen] = React.useState(false)

    if (item.outcome === "SKIPPED" && item.resolvedAt) {
        return (
            <p className="mt-2 text-xs font-medium text-muted-foreground">
                {item.reason === "largeDiffKept" ? "今の記録のままにしました（値は変えていません）" : "画面から記録済みです"}
            </p>
        )
    }

    const assetLink =
        item.categoryId !== null && (item.reason === "sourceMissing" || item.reason === "largeDiff") ? (
            <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
                <Link href={`/assets/${item.categoryId}`}>資産詳細を開く</Link>
            </Button>
        ) : null

    if (!action) {
        return assetLink ? <div className="mt-2 flex flex-wrap gap-1.5">{assetLink}</div> : null
    }

    const open = async () => {
        setIsLoading(true)
        try {
            const result = await prepareSkippedItemAction(item.id)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            setPreview(result.preview)
        } finally {
            setIsLoading(false)
        }
    }

    const apply = async () => {
        setIsApplying(true)
        try {
            const result = await applySkippedItemAction(item.id)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(
                action === "zeroAndDetach"
                    ? `${item.label}を0円で記録し、自動取得から外しました`
                    : `${item.label}を${yen(item.amount ?? 0)}で記録しました`
            )
            setPreview(null)
            router.refresh()
        } finally {
            setIsApplying(false)
        }
    }

    const keep = async () => {
        setIsApplying(true)
        try {
            const result = await keepCurrentValueAction(item.id)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(`${item.label}は今の記録のままにしました`)
            setIsKeepOpen(false)
            router.refresh()
        } finally {
            setIsApplying(false)
        }
    }

    return (
        <>
            <div className="mt-2 flex flex-wrap gap-1.5">
                <Button
                    size="sm"
                    variant={action === "acceptValue" ? "default" : "outline"}
                    className="h-7 px-2.5 text-xs"
                    disabled={isLoading}
                    onClick={open}
                >
                    {isLoading && <Loader2 className="size-3.5 animate-spin" />}
                    {ACTION_LABEL[action]}
                </Button>
                {action === "acceptValue" && (
                    <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={() => setIsKeepOpen(true)}>
                        今の記録のままにする
                    </Button>
                )}
                {assetLink}
            </div>

            <AlertDialog open={isKeepOpen} onOpenChange={(next) => !isApplying && setIsKeepOpen(next)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>「{item.label}」を今の記録のままにしますか？</AlertDialogTitle>
                        <AlertDialogDescription>
                            取得した {yen(item.amount ?? 0)} は記録せず、いまの評価額を変えません。ホームの警告からは外れます。
                            次の取得でも大きく乖離していれば、また警告します。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={isApplying}>キャンセル</AlertDialogCancel>
                        <Button disabled={isApplying} onClick={keep}>
                            {isApplying && <Loader2 className="size-4 animate-spin" />}
                            今の記録のままにする
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <AlertDialog open={preview !== null} onOpenChange={(next) => !next && !isApplying && setPreview(null)}>
                {preview && (
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>
                                {preview.action === "zeroAndDetach"
                                    ? `「${preview.categoryName}」を0円にして自動取得から外しますか？`
                                    : `「${preview.categoryName}」を${yen(preview.target)}で記録しますか？`}
                            </AlertDialogTitle>
                            <AlertDialogDescription asChild>
                                <div className="flex flex-col gap-2 text-sm">
                                    <p>
                                        {preview.recordDay.replaceAll("-", "/")}の評価額を
                                        {preview.previousValue === null ? "" : ` ${yen(preview.previousValue)} から`}
                                        {` ${yen(preview.target)} にします。`}
                                        {preview.action === "zeroAndDetach"
                                            ? "毎晩のZaim取得の対象から外し、「Zaimに見当たらない」に出なくなります。買い直したときは「Zaim対応付け設定」で対象に戻してください。"
                                            : "翌晩からはこの値を基準に取得します。"}
                                    </p>
                                    {preview.recordSaleFirst && (
                                        <div className="rounded-md border border-amber-500/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                                            取得原価が {yen(preview.costBasis)} 残っています。売却した場合は、
                                            先に資産詳細で「売却・出金」を記録してください（評価額を先に下げると、
                                            売却の元本・実現損益を自動計算できなくなります）。
                                            <Link
                                                href={`/assets/${preview.categoryId}`}
                                                className="mt-1 block font-semibold underline underline-offset-2"
                                            >
                                                資産詳細で売却を記録する →
                                            </Link>
                                        </div>
                                    )}
                                </div>
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel disabled={isApplying}>キャンセル</AlertDialogCancel>
                            {/* AlertDialogAction は押すと閉じてしまうため、失敗を出せるよう普通のボタンにする */}
                            <Button disabled={isApplying} onClick={apply}>
                                {isApplying && <Loader2 className="size-4 animate-spin" />}
                                {preview.action === "zeroAndDetach" ? "0円で記録して外す" : `${yen(preview.target)}で記録する`}
                            </Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                )}
            </AlertDialog>
        </>
    )
}
