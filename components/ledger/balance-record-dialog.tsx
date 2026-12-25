"use client"

import * as React from "react"
import { FileSpreadsheet, ImageUp, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { CurrencyInput } from "@/components/ui/currency-input"
import { DateField } from "@/components/ui/date-field"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { canReadBalanceImageAction, previewBalanceRecordsAction, readBalanceCsvAction, readBalanceImageAction, saveBalanceRecordsAction } from "@/app/actions/ledger"
import { formatDate, formatYen } from "@/components/ledger/format"
import { useExternalBalances } from "@/components/ledger/use-external-balances"
import { ZaimHoldField } from "@/components/ledger/zaim-hold-field"
import type { BalanceRecordInput, BalanceRecordSource, ReadBalances } from "@/lib/ledger-balance-record"
import type { BalanceRecordPreview, BalanceRecordView } from "@/lib/ledger-balance-record-service"
import { prefersBalanceRecord, type ExternalBalance } from "@/lib/ledger-external-balance"
import type { LedgerAccountView } from "@/lib/ledger-service"
import { shrinkImage } from "@/lib/receipt-image-resize"

interface Row {
    key: number
    checked: boolean
    date: string
    balance: string
}

interface Group {
    key: number
    accountId: number | null
    /** 画像・CSVに書かれていた名前。手入力なら null */
    label: string | null
    source: BalanceRecordSource
    rows: Row[]
    /** たたまずに全部の日付を出す */
    expanded: boolean
}

/** 読み取った日付がこれより多いときは、新しいほうだけを出してたたむ */
const COLLAPSED_ROWS = 8

let nextKey = 1
const newRow = (date: string, balance = ""): Row => ({ key: nextKey++, checked: true, date, balance })
const newGroup = (accountId: number | null, rows: Row[], source: BalanceRecordSource = "MANUAL", label: string | null = null): Group => ({
    key: nextKey++,
    accountId,
    label,
    source,
    rows,
    expanded: false,
})

const isEmpty = (group: Group) => group.rows.every((r) => r.balance === "")

/**
 * 口座の残高を日付ごとに記録する（Issue #2077）。手入力のほか、画像・CSVから読み取って確かめてから保存する。
 * 保存する前に、現在の残高がどう変わるかを出す。`edit` を渡すと、その記録1件の日付・金額を直す。
 */
export function BalanceRecordDialog({
    open,
    accounts,
    initialAccountId = null,
    today,
    external,
    edit = null,
    onClose,
    onSaved,
}: {
    open: boolean
    /** 選べる口座（残高を記録できるものだけを渡す） */
    accounts: LedgerAccountView[]
    initialAccountId?: number | null
    today: string
    /** 呼び出し側が読んでいるZaimの残高（読み込みの状況も）。無ければこのダイアログで読む */
    external?: { balances: ReadonlyMap<number, ExternalBalance>; loading: boolean; error: string | null }
    edit?: BalanceRecordView | null
    onClose: () => void
    onSaved: () => void
}) {
    const [groups, setGroups] = React.useState<Group[]>([])
    const [reading, setReading] = React.useState<"image" | "csv" | null>(null)
    const [notes, setNotes] = React.useState<string[]>([])
    const [holdZaim, setHoldZaim] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [preview, setPreview] = React.useState<{ data: BalanceRecordPreview[]; error: string | null }>({ data: [], error: null })
    const loaded = useExternalBalances("", open && !external)
    const zaimSource = external ?? loaded
    const zaim: ReadonlyMap<number, ExternalBalance> = zaimSource.balances
    // 画像の読み取りはサーバー側で管理者に限られるので、使えない人にはボタンを出さない
    const [canReadImage, setCanReadImage] = React.useState(false)
    React.useEffect(() => {
        if (!open) return
        canReadBalanceImageAction()
            .then(setCanReadImage)
            .catch(() => setCanReadImage(false))
    }, [open])
    const imageRef = React.useRef<HTMLInputElement>(null)
    const csvRef = React.useRef<HTMLInputElement>(null)
    // 閉じたあとに終わった読み取りの結果を、次に開いた画面へ入れないための番号
    const session = React.useRef(0)

    const accountById = React.useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
    const only = accounts.length === 1 ? accounts[0].id : null

    React.useEffect(() => {
        session.current += 1
        if (!open) return
        setGroups([newGroup(only ?? initialAccountId, [edit ? newRow(edit.date, String(edit.balance)) : newRow(today)], edit?.source)])
        setNotes([])
        setReading(null)
        setHoldZaim(edit ? edit.zaimAmount !== null : true)
        setPreview({ data: [], error: null })
        // 開いている間に accounts が変わっても、入力中の値を巻き戻さない
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    /** 初期残高の基準日より前か（記録できない） */
    const isTooEarly = (group: Group, row: Row) => {
        const opening = group.accountId === null ? null : accountById.get(group.accountId)?.openingDate
        return !!opening && row.date !== "" && row.date < opening
    }
    /** 保存する行か。空のままの行は数えない */
    const isPicked = (group: Group, row: Row) => row.checked && row.balance !== "" && !isTooEarly(group, row)
    const picked = groups.flatMap((g) => g.rows.filter((r) => isPicked(g, r)).map((row) => ({ group: g, row })))
    const missingAccount = picked.some(({ group }) => group.accountId === null)
    // Zaimの残高が出る可能性のある口座（明細が届く口座）を選んでいるか
    const pickedFeed = picked.some(({ group }) => group.accountId !== null && accountById.get(group.accountId)?.hasStatementFeed)
    const zaimPending = pickedFeed && zaimSource.loading
    const needsHold = picked.some(({ group }) => {
        const ext = group.accountId === null ? undefined : zaim.get(group.accountId)
        return ext !== undefined && ext.lastUpdatedAt === null
    })
    const records = picked.flatMap(({ group, row }): BalanceRecordInput[] => {
        if (group.accountId === null || row.date === "") return []
        const ext = zaim.get(group.accountId)
        // Zaimの残高が分からないまま記録を直すときは、控えてある値を消さない
        const zaimAmount = !holdZaim ? null : !ext ? (edit?.zaimAmount ?? null) : ext.lastUpdatedAt === null ? ext.amount : null
        return [{ accountId: group.accountId, date: row.date, balance: row.balance, source: group.source, zaimAmount }]
    })

    const recordsKey = JSON.stringify(records)
    React.useEffect(() => {
        if (!open) return
        const input = JSON.parse(recordsKey) as BalanceRecordInput[]
        if (input.length === 0) {
            setPreview({ data: [], error: null })
            return
        }
        let cancelled = false
        const timer = setTimeout(() => {
            previewBalanceRecordsAction(input, edit?.id ?? null)
                .then((result) => {
                    if (!cancelled) setPreview(result.success ? { data: result.data, error: null } : { data: [], error: result.error })
                })
                .catch(() => {
                    if (!cancelled) setPreview({ data: [], error: "残高を計算できませんでした" })
                })
        }, 400)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [open, recordsKey, edit])

    const updateGroup = (key: number, change: (group: Group) => Group) => setGroups((prev) => prev.map((g) => (g.key === key ? change(g) : g)))
    const updateRow = (group: Group, key: number, change: Partial<Row>) =>
        updateGroup(group.key, (g) => ({ ...g, rows: g.rows.map((r) => (r.key === key ? { ...r, ...change } : r)) }))
    const removeRow = (group: Group, key: number) =>
        setGroups((prev) => prev.map((g) => (g.key === group.key ? { ...g, rows: g.rows.filter((r) => r.key !== key) } : g)).filter((g) => g.rows.length > 0))

    const applyRead = (source: "IMAGE" | "CSV", fileName: string, data: ReadBalances) => {
        const count = data.groups.reduce((sum, g) => sum + g.rows.length, 0)
        if (count === 0) {
            toast.error("使える残高がありませんでした")
            return
        }
        setGroups((prev) => {
            // CSVには口座名が無いので、まだ何も入れていない欄で選んである口座を引き継ぐ
            const chosen = prev.find((g) => isEmpty(g) && g.accountId !== null)?.accountId ?? null
            const added = data.groups
                .filter((g) => g.rows.length > 0)
                .map((g) =>
                    newGroup(
                        only ?? g.accountId ?? (data.groups.length === 1 ? chosen : null),
                        [...g.rows].reverse().map((r) => newRow(r.date, String(r.balance))),
                        source,
                        g.label || fileName
                    )
                )
            return [...prev.filter((g) => !isEmpty(g)), ...added]
        })
        const skipped = data.skipped > 0 ? `（${data.skipped}行は日付か残高を読めず、使っていません）` : ""
        setNotes((prev) => [...prev, `${fileName} から ${count}件の残高を読み取りました${skipped}`])
    }

    const readFile = async (kind: "image" | "csv", file: File) => {
        const current = session.current
        setReading(kind)
        try {
            const form = new FormData()
            form.append(kind === "image" ? "image" : "file", kind === "image" ? await shrinkImage(file) : file)
            const result = await (kind === "image" ? readBalanceImageAction(form) : readBalanceCsvAction(form))
            if (current !== session.current) return
            if (!result.success) toast.error(result.error)
            else applyRead(kind === "image" ? "IMAGE" : "CSV", file.name, result.data)
        } catch {
            if (current === session.current) toast.error("ファイルを読み取れませんでした")
        } finally {
            if (current === session.current) setReading(null)
        }
    }

    const pickFile = (kind: "image" | "csv") => (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        // 同じファイルを続けて選べるようにする
        event.target.value = ""
        if (file) void readFile(kind, file)
    }

    const submit = async (event: React.FormEvent) => {
        event.preventDefault()
        event.stopPropagation()
        setSaving(true)
        try {
            const result = await saveBalanceRecordsAction(records, edit?.id ?? null)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(edit ? "残高の記録を直しました" : `${records.length}件の残高を記録しました`)
            onSaved()
            onClose()
        } catch {
            toast.error("保存できませんでした")
        } finally {
            setSaving(false)
        }
    }

    const previewByAccount = new Map(preview.data.map((p) => [p.accountId, p]))
    const canSave = records.length > 0 && records.length === picked.length && !preview.error && reading === null && !zaimPending

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{edit ? "残高の記録を直す" : "残高を記録"}</DialogTitle>
                    <DialogDescription>
                        その日の終わりの残高を入れます。取引は作られず、その日までの明細があとから届いても残高は変わりません。
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
                    {!edit && (
                        <div className="flex flex-wrap gap-2">
                            <input ref={imageRef} type="file" accept="image/*" className="hidden" tabIndex={-1} aria-hidden onChange={pickFile("image")} />
                            <input ref={csvRef} type="file" accept=".csv,text/csv" className="hidden" tabIndex={-1} aria-hidden onChange={pickFile("csv")} />
                            {canReadImage && (
                                <Button type="button" size="sm" variant="outline" disabled={reading !== null || saving} onClick={() => imageRef.current?.click()}>
                                    {reading === "image" ? <Loader2 className="animate-spin" /> : <ImageUp />}
                                    画像から
                                </Button>
                            )}
                            <Button type="button" size="sm" variant="outline" disabled={reading !== null || saving} onClick={() => csvRef.current?.click()}>
                                {reading === "csv" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
                                CSVから
                            </Button>
                            {only === null && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={saving}
                                    onClick={() => setGroups((prev) => [...prev, newGroup(null, [newRow(today)])])}
                                >
                                    <Plus />
                                    口座を追加
                                </Button>
                            )}
                        </div>
                    )}
                    <div role="status" className="flex flex-col gap-1 text-xs text-muted-foreground empty:hidden">
                        {reading === "image" && <p>画像を読み取っています。数十秒かかることがあります。</p>}
                        {notes.map((note, i) => (
                            <p key={i} className="break-words">
                                {note}
                            </p>
                        ))}
                    </div>
                    {groups.map((group) => {
                        const account = group.accountId === null ? undefined : accountById.get(group.accountId)
                        const impact = group.accountId === null ? undefined : previewByAccount.get(group.accountId)
                        const visible = group.expanded ? group.rows : group.rows.slice(0, COLLAPSED_ROWS)
                        return (
                            <fieldset key={group.key} className="flex min-w-0 flex-col gap-2.5 rounded-lg border p-3">
                                <legend className="sr-only">{account?.name ?? group.label ?? "口座を選んでください"}</legend>
                                {only !== null ? (
                                    <span className="text-sm font-medium">{account?.name}</span>
                                ) : (
                                    <Select
                                        value={group.accountId === null ? "" : String(group.accountId)}
                                        onValueChange={(v) => updateGroup(group.key, (g) => ({ ...g, accountId: Number(v) }))}
                                    >
                                        <SelectTrigger className="w-full" aria-label="口座">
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
                                )}
                                {group.label && <span className="truncate text-xs text-muted-foreground">読み取り元: {group.label}</span>}
                                {impact && <Impact impact={impact} account={account} zaim={zaim.get(impact.accountId)} />}
                                {visible.map((row) => {
                                    const tooEarly = isTooEarly(group, row)
                                    const replaced = impact?.replaces.find((r) => r.date === row.date)
                                    return (
                                        <div key={row.key} className="flex min-w-0 flex-col gap-1">
                                            <div className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                                                <Checkbox
                                                    checked={row.checked && !tooEarly}
                                                    disabled={tooEarly || edit !== null}
                                                    onCheckedChange={(v) => updateRow(group, row.key, { checked: v === true })}
                                                    aria-label={`${row.date ? formatDate(row.date) : "日付なし"}の残高を記録する`}
                                                />
                                                <DateField value={row.date} max={today} onChange={(date) => updateRow(group, row.key, { date })} required />
                                                <CurrencyInput
                                                    allowNegative
                                                    value={row.balance}
                                                    onChange={(balance) => updateRow(group, row.key, { balance })}
                                                    aria-label="残高（円）"
                                                    placeholder="残高"
                                                />
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="ghost"
                                                    className="size-8"
                                                    aria-label="この行を外す"
                                                    disabled={edit !== null || (groups.length === 1 && group.rows.length === 1)}
                                                    onClick={() => removeRow(group, row.key)}
                                                >
                                                    <Trash2 />
                                                </Button>
                                            </div>
                                            {tooEarly && (
                                                <span className="text-xs text-amber-700 dark:text-amber-400">
                                                    初期残高の基準日（{formatDate(account?.openingDate ?? "")}）より前は記録できません
                                                </span>
                                            )}
                                            {replaced && !tooEarly && (
                                                <span className="text-xs text-muted-foreground">この日の記録 {formatYen(replaced.balance)} を置き換えます</span>
                                            )}
                                        </div>
                                    )
                                })}
                                {group.rows.length > visible.length && (
                                    <Button type="button" size="sm" variant="ghost" onClick={() => updateGroup(group.key, (g) => ({ ...g, expanded: true }))}>
                                        残り{group.rows.length - visible.length}件を表示
                                    </Button>
                                )}
                                {account?.kind === "CARD" && <span className="text-xs text-muted-foreground">カードは、未払いの額をマイナスで入れます</span>}
                                {!edit && group.source === "MANUAL" && (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="self-start"
                                        onClick={() => updateGroup(group.key, (g) => ({ ...g, expanded: true, rows: [...g.rows, newRow("")] }))}
                                    >
                                        <Plus />
                                        別の日付を追加
                                    </Button>
                                )}
                            </fieldset>
                        )
                    })}
                    {needsHold && <ZaimHoldField checked={holdZaim} onCheckedChange={setHoldZaim} />}
                    <p role="status" className="text-xs text-muted-foreground empty:hidden">
                        {zaimPending
                            ? "Zaimの残高を確認しています…"
                            : pickedFeed && zaimSource.error
                              ? "Zaimの残高を読めなかったため、「Zaimが更新されるまで使う」は変更できません"
                              : null}
                    </p>
                    <p role="alert" className="text-sm text-destructive empty:hidden">
                        {preview.error ?? (missingAccount ? "口座を選んでください" : null)}
                    </p>
                    <DialogFooter>
                        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                            キャンセル
                        </Button>
                        <Button type="submit" disabled={!canSave || saving}>
                            {saving && <Loader2 className="animate-spin" />}
                            {edit ? "保存" : records.length > 0 ? `${records.length}件を記録` : "記録"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

/** 保存すると口座タブの残高がどう変わるか。Zaimの残高が勝つ口座では、記録しても表示が変わらないことを添える */
function Impact({ impact, account, zaim }: { impact: BalanceRecordPreview; account: LedgerAccountView | undefined; zaim: ExternalBalance | undefined }) {
    const before = zaim && !prefersBalanceRecord(account?.latestRecord, zaim) ? zaim.amount : impact.before
    const zaimStays = zaim !== undefined && !prefersBalanceRecord(impact.latest, zaim)
    const after = zaimStays ? zaim.amount : impact.after
    return (
        <span className="text-sm text-muted-foreground tabular-nums">
            現在の残高 {before === after ? <b className="font-semibold text-foreground">{formatYen(after)}（変わりません）</b> : (
                <>
                    {formatYen(before)} → <b className="font-semibold text-foreground">{formatYen(after)}</b>
                </>
            )}
            {zaimStays && <span className="block text-xs">口座タブにはZaimの残高を出します</span>}
        </span>
    )
}
