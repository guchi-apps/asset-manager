"use client"

import * as React from "react"
import { ChevronDown, ChevronUp, FileText, FileUp, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatYen } from "@/components/receipts/receipt-status"
import { importSmartReceiptAction, previewSmartReceiptsAction, registerSmartReceiptsAction } from "@/app/actions/smart-receipt"
import type { SmartReceiptPreviewRow } from "@/lib/smart-receipt-import"
import type { SmartReceiptState } from "@/lib/smart-receipt-tsv"
import { cn } from "@/lib/utils"

const STATE_LABEL: Record<SmartReceiptState, string> = {
    new: "新規",
    imported: "取り込み済み",
    deleted: "削除した明細",
    beforeStart: "開始日より前（保存のみ）",
}

const STATE_STYLE: Record<SmartReceiptState, string> = {
    new: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    imported: "bg-muted text-muted-foreground",
    deleted: "bg-red-500/15 text-red-700 dark:text-red-300",
    beforeStart: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
}

const isSelectable = (row: SmartReceiptPreviewRow): boolean => row.state === "new" || row.state === "beforeStart"

/** 出力ファイルはShift_JIS。UTF-8へ保存し直したものも読めるようにする */
function decode(buffer: ArrayBuffer): string {
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(buffer)
    } catch {
        return new TextDecoder("shift_jis").decode(buffer)
    }
}

interface Loaded {
    fileName: string
    text: string
    rows: SmartReceiptPreviewRow[]
}

/** スマートレシートのTSVを選び、取り込むレシートを確かめて取り込む（#2206） */
export function SmartReceiptImportButton({ onImported }: { onImported: () => Promise<unknown> }) {
    const inputRef = React.useRef<HTMLInputElement>(null)
    const [loaded, setLoaded] = React.useState<Loaded | null>(null)
    const [selected, setSelected] = React.useState<Set<string>>(new Set())
    const [open, setOpen] = React.useState<string | null>(null)
    const [reading, setReading] = React.useState(false)
    const [done, setDone] = React.useState<number | null>(null)
    const importing = done !== null

    const pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        // 同じファイルを選び直しても読めるように、選択を消しておく
        event.target.value = ""
        if (!file) return
        setReading(true)
        try {
            const text = decode(await file.arrayBuffer())
            const result = await previewSmartReceiptsAction(text)
            if (!result.success) return void toast.error(result.error)
            setLoaded({ fileName: file.name, text, rows: result.data })
            setSelected(new Set(result.data.filter((row) => row.state === "new").map((row) => row.key)))
            setOpen(null)
        } catch {
            toast.error("ファイルを読み込めませんでした")
        } finally {
            setReading(false)
        }
    }

    const toggle = (key: string) =>
        setSelected((current) => {
            const next = new Set(current)
            if (!next.delete(key)) next.add(key)
            return next
        })

    const submit = async () => {
        if (!loaded) return
        const keys = loaded.rows.filter((row) => selected.has(row.key)).map((row) => row.key).reverse()
        setDone(0)
        let imported = 0
        try {
            for (const [index, key] of keys.entries()) {
                const result = await importSmartReceiptAction(loaded.text, key)
                if (!result.success) {
                    toast.error(result.error)
                    break
                }
                if (result.data) imported += 1
                setDone(index + 1)
            }
            const registered = await registerSmartReceiptsAction()
            if (!registered.success) toast.error(registered.error)
            else if (registered.data > 0) toast.error(`${registered.data}件は家計簿に登録できませんでした。一覧から確認してください`)
            toast.success(`${imported}件を取り込みました`)
            setLoaded(null)
            await onImported()
        } finally {
            setDone(null)
        }
    }

    const rows = loaded?.rows ?? []
    const selectedTotal = rows.filter((row) => selected.has(row.key)).reduce((sum, row) => sum + row.total, 0)

    return (
        <>
            <input ref={inputRef} type="file" accept=".tsv,.txt,text/tab-separated-values" className="hidden" onChange={(event) => void pick(event)} aria-label="スマートレシートのTSVファイルを選ぶ" />
            <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()} disabled={reading}>
                {reading ? <Loader2 className="animate-spin" /> : <FileUp />}TSVを読み込む
            </Button>
            <Dialog open={loaded !== null} onOpenChange={(next) => { if (!next && !importing) setLoaded(null) }}>
                <DialogContent className="flex max-h-[90dvh] flex-col gap-3 sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>スマートレシートのTSVを読み込む</DialogTitle>
                        <DialogDescription>
                            取り込むと口座未定の反映待ちになり、「Zaimの確認」でカード明細と紐付けます。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs">
                        <FileText className="size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{loaded?.fileName}</span>
                        <span className="shrink-0 text-muted-foreground">{rows.length}件</span>
                        <button type="button" className="ml-auto shrink-0 underline" onClick={() => inputRef.current?.click()} disabled={importing}>選び直す</button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span aria-live="polite">選択中 <b>{selected.size}件</b> / {formatYen(selectedTotal)}</span>
                        <span className="flex gap-3">
                            <button type="button" className="underline" disabled={importing} onClick={() => setSelected(new Set(rows.filter((r) => r.state === "new").map((r) => r.key)))}>新規をすべて選ぶ</button>
                            <button type="button" className="underline" disabled={importing} onClick={() => setSelected(new Set())}>すべて外す</button>
                        </span>
                    </div>
                    <ul className="min-h-0 flex-1 overflow-y-auto border-y">
                        {rows.map((row) => (
                            <li key={row.key} className={cn("border-b last:border-b-0", !isSelectable(row) && "opacity-60")}>
                                <div className="flex items-center gap-3 py-2">
                                    <Checkbox
                                        checked={selected.has(row.key)}
                                        disabled={!isSelectable(row) || importing}
                                        onCheckedChange={() => toggle(row.key)}
                                        aria-label={`${row.date} ${row.storeName} ${formatYen(row.total)}を取り込む`}
                                    />
                                    <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? null : row.key)}>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-sm">{row.date.replaceAll("-", "/")} {row.storeName}</span>
                                            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                                {row.items.length}品目
                                                <Badge variant="secondary" className={STATE_STYLE[row.state]}>{STATE_LABEL[row.state]}</Badge>
                                            </span>
                                        </span>
                                        <span className="shrink-0 text-sm font-semibold tabular-nums">{formatYen(row.total)}</span>
                                        {open === row.key ? <ChevronUp className="size-4 shrink-0" aria-hidden /> : <ChevronDown className="size-4 shrink-0" aria-hidden />}
                                    </button>
                                </div>
                                {open === row.key && (
                                    <div className="mb-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
                                        {row.items.map((item, index) => (
                                            <div key={index} className="flex justify-between gap-3 py-0.5">
                                                <span className="min-w-0 break-words">
                                                    {item.name}
                                                    {item.quantity > 1 && ` ×${item.quantity}`}
                                                    <span className="ml-2 text-muted-foreground">{item.category}{item.discount > 0 && ` 値引 ${formatYen(item.discount)}`}</span>
                                                </span>
                                                <span className="shrink-0 tabular-nums">{formatYen(item.amount)}</span>
                                            </div>
                                        ))}
                                        <p className="pt-1 text-muted-foreground">税抜の単価に消費税とクーポンの差額を配り、合計を支払額に合わせています。</p>
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                    <DialogFooter>
                        <Button onClick={() => void submit()} disabled={importing || selected.size === 0}>
                            {importing && <Loader2 className="animate-spin" />}
                            {importing ? `取り込んでいます（${done}/${selected.size}）` : `${selected.size}件を取り込む`}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    )
}
