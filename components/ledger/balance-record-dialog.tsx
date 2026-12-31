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
import {
    canReadBalanceImageAction,
    getStatementImportContextAction,
    previewBalanceRecordsAction,
    readBalanceCsvAction,
    readBalanceImageAction,
    saveBalanceRecordsAction,
    saveStatementImportAction,
} from "@/app/actions/ledger"
import { formatDate, formatYen } from "@/components/ledger/format"
import { resolveEntry, StatementEntryList, type DraftEntry, type ResolvedEntry } from "@/components/ledger/statement-entry-list"
import { useExternalBalances } from "@/components/ledger/use-external-balances"
import { ZaimHoldField } from "@/components/ledger/zaim-hold-field"
import { mergeReadRows, type BalanceRecordInput, type BalanceRecordSource, type ReadBalances } from "@/lib/ledger-balance-record"
import type { BalanceRecordPreview, BalanceRecordView } from "@/lib/ledger-balance-record-service"
import { externalSourceLabel, externalSourceLabels, prefersBalanceRecord, unreadSourceLabel, type ExternalBalance } from "@/lib/ledger-external-balance"
import { balanceSourceAt } from "@/lib/ledger-sources/routing"
import type { EntryInput } from "@/lib/ledger-input"
import type { LedgerAccountView } from "@/lib/ledger-service"
import { findRepeatedRows, judgeStatementRows, MAX_STATEMENT_ENTRIES, mergeStatementRows, type CandidateRow } from "@/lib/ledger-statement-import"
import type { StatementImportContext } from "@/lib/ledger-statement-import-service"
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
    /** 画像・CSVから読んだ取引（#2084・#2231） */
    entries: DraftEntry[]
    /** 開いている口座とは別の口座の画像とみなした欄の、画像に書かれていた名前。該当しなければ null */
    foreign: string | null
    /** たたまずに全部の日付を出す */
    expanded: boolean
}

/** 読み取った日付がこれより多いときは、新しいほうだけを出してたたむ */
const COLLAPSED_ROWS = 8

let nextKey = 1
const newRow = (date: string, balance = ""): Row => ({ key: nextKey++, checked: true, date, balance })
const newGroup = (
    accountId: number | null,
    rows: Row[],
    source: BalanceRecordSource = "MANUAL",
    label: string | null = null,
    entries: DraftEntry[] = []
): Group => ({
    key: nextKey++,
    accountId,
    label,
    source,
    rows,
    entries,
    foreign: null,
    expanded: false,
})

const isEmpty = (group: Group) => group.rows.every((r) => r.balance === "") && group.entries.length === 0
const EMPTY_CONTEXT: StatementImportContext = { accounts: [], categories: { EXPENSE: [], INCOME: [] }, movements: [] }

/**
 * 口座の残高を日付ごとに記録する（Issue #2077）。手入力のほか、画像・CSVから読み取って確かめてから保存する。
 * 画像の明細に入出金があれば、取引も確かめて一緒に登録できる（#2084）。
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
    external?: { balances: ReadonlyMap<number, ExternalBalance>; loading: boolean; unread: ("Zaim" | "ME")[] }
    edit?: BalanceRecordView | null
    onClose: () => void
    onSaved: () => void
}) {
    const [groups, setGroups] = React.useState<Group[]>([])
    const [reading, setReading] = React.useState<"image" | "csv" | null>(null)
    /** 画像を複数枚読むときの、いま何枚目か */
    const [progress, setProgress] = React.useState<{ current: number; total: number } | null>(null)
    const [notes, setNotes] = React.useState<string[]>([])
    const [holdZaim, setHoldZaim] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [preview, setPreview] = React.useState<{ data: BalanceRecordPreview[]; error: string | null }>({ data: [], error: null })
    const [context, setContext] = React.useState<{ range: string; data: StatementImportContext; error: string | null }>({
        range: "",
        data: EMPTY_CONTEXT,
        error: null,
    })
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
    /** 保存できたか分からなかったあとに、登録済みの取引と残高を読み直すための番号 */
    const [reload, setReload] = React.useState(0)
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
        setProgress(null)
        setHoldZaim(edit ? edit.zaimAmount !== null : true)
        setPreview({ data: [], error: null })
        // 前に保存した取引を判定に入れるため、登録済みの取引は開くたびに読み直す
        setContext({ range: "", data: EMPTY_CONTEXT, error: null })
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
    // Zaim・MEの残高が出る可能性のある口座（残高の取得元がある口座）を選んでいるか
    const sourceOf = (accountId: number | null) => {
        const account = accountId === null ? undefined : accountById.get(accountId)
        return account ? balanceSourceAt(account, today) : "none"
    }
    const pickedFeed = picked.some(({ group }) => sourceOf(group.accountId) !== "none")
    const zaimPending = pickedFeed && zaimSource.loading
    const holdSources = picked.flatMap(({ group }) => {
        const ext = group.accountId === null ? undefined : zaim.get(group.accountId)
        return ext !== undefined && ext.lastUpdatedAt === null ? [ext.provider] : []
    })
    const needsHold = holdSources.length > 0
    // 読み込み中・失敗の文言に出す取り込み元。残高を読む前でも分かるよう、口座の設定から決める（#2130）
    const feedProviders = picked.flatMap(({ group }) => {
        const source = sourceOf(group.accountId)
        return source === "none" ? [] : [source === "mf" ? "mf" : null]
    })
    const feedSources = externalSourceLabels(feedProviders)
    const unreadSources = unreadSourceLabel(feedProviders, zaimSource.unread)
    const incompleteRecord = picked.some(({ group, row }) => group.accountId === null || row.date === "")
    const pickedRecords = picked.flatMap(({ group, row }): BalanceRecordInput[] => {
        if (group.accountId === null || row.date === "") return []
        const ext = zaim.get(group.accountId)
        // Zaimの残高が分からないまま記録を直すときは、控えてある値を消さない
        const zaimAmount = !holdZaim ? null : !ext ? (edit?.zaimAmount ?? null) : ext.lastUpdatedAt === null ? ext.amount : null
        return [{ accountId: group.accountId, date: row.date, balance: row.balance, source: group.source, zaimAmount }]
    })

    // 重なって写った画像が別の欄になっていると、同じ記録が2つできる。同じ内容は1つにする
    const records = pickedRecords.filter(
        (r, i) => pickedRecords.findIndex((o) => o.accountId === r.accountId && o.date === r.date && o.balance === r.balance) === i
    )

    const entryDates = groups.flatMap((g) => g.entries.map((e) => e.edit.date ?? e.date)).filter((d) => d !== "").sort()
    const range = entryDates.length === 0 ? "" : `${entryDates[0]}|${entryDates[entryDates.length - 1]}`
    React.useEffect(() => {
        if (!open || range === "") return
        let cancelled = false
        setContext((prev) => ({ ...prev, range: "", error: null }))
        const [from, to] = range.split("|")
        getStatementImportContextAction(from, to)
            .then((result) => {
                if (cancelled) return
                setContext(result.success ? { range, data: result.data, error: null } : { range: "", data: EMPTY_CONTEXT, error: result.error })
            })
            .catch(() => {
                if (!cancelled) setContext({ range: "", data: EMPTY_CONTEXT, error: "登録済みの取引を読めませんでした" })
            })
        return () => {
            cancelled = true
        }
    }, [open, range, reload])
    // 登録済みの判定が済むまで保存できない（初期のチェックのまま二重に登録しないため）
    const contextReady = range === "" || context.range === range

    const resolved = new Map<number, ResolvedEntry>()
    const candidates: CandidateRow[] = []
    // 別の口座の画像とみなした欄は、この口座の行を外す相手にしないよう分けて判定する
    const foreignCandidates: CandidateRow[] = []
    const repeated = findRepeatedRows(
        groups.map((g) => ({ group: g.accountId === null ? null : `${g.accountId}|${g.foreign ?? ""}`, rows: g.entries }))
    )
    for (const group of groups) {
        for (const entry of group.entries) {
            const value = resolveEntry(entry, group.accountId, context.data.accounts, context.data.categories)
            resolved.set(entry.key, value)
            if (repeated.has(entry)) continue
            ;(group.foreign === null ? candidates : foreignCandidates).push({
                key: entry.key,
                accountId: group.accountId,
                date: value.date,
                amount: value.signed,
                kind: value.kind,
                counterAccountId: value.counterAccountId,
            })
        }
    }
    const reasons = new Map([
        ...judgeStatementRows(candidates, context.data.movements),
        ...judgeStatementRows(foreignCandidates, context.data.movements),
    ])
    for (const entry of repeated) reasons.set(entry.key, "duplicate")
    const pickedEntries = groups.flatMap((g) => g.entries.filter((e) => e.checked ?? !reasons.has(e.key)).map((entry) => ({ group: g, entry })))
    const entryInputs = pickedEntries.flatMap(({ entry }) => resolved.get(entry.key)?.input ?? [])
    const incompleteEntry = entryInputs.length !== pickedEntries.length

    const previewKey = JSON.stringify([records, entryInputs])
    React.useEffect(() => {
        if (!open) return
        const [input, added] = JSON.parse(previewKey) as [BalanceRecordInput[], EntryInput[]]
        if (input.length === 0 && added.length === 0) {
            setPreview({ data: [], error: null })
            return
        }
        let cancelled = false
        const timer = setTimeout(() => {
            previewBalanceRecordsAction(input, edit?.id ?? null, added)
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
    }, [open, previewKey, edit, reload])

    const updateGroup = (key: number, change: (group: Group) => Group) => setGroups((prev) => prev.map((g) => (g.key === key ? change(g) : g)))
    const updateRow = (group: Group, key: number, change: Partial<Row>) =>
        updateGroup(group.key, (g) => ({ ...g, rows: g.rows.map((r) => (r.key === key ? { ...r, ...change } : r)) }))
    const removeRow = (group: Group, key: number) =>
        setGroups((prev) =>
            prev
                .map((g) => (g.key === group.key ? { ...g, rows: g.rows.filter((r) => r.key !== key) } : g))
                .filter((g) => g.rows.length > 0 || g.entries.length > 0)
        )

    /** `chosen` は、読み取る前に何も入れていない欄で選んであった口座 */
    const applyRead = (source: "IMAGE" | "CSV", fileName: string, data: ReadBalances, chosen: number | null) => {
        const count = data.groups.reduce((sum, g) => sum + g.rows.length, 0)
        const entryCount = data.groups.reduce((sum, g) => sum + (g.entries?.length ?? 0), 0)
        if (count === 0 && entryCount === 0) {
            toast.error(`${fileName} に使える残高がありませんでした`)
            return
        }
        setGroups((prev) => {
            const next = prev.filter((g) => !isEmpty(g))
            for (const g of data.groups) {
                const entries = (g.entries ?? []).map((e): DraftEntry => ({ ...e, key: nextKey++, checked: null, edit: {} }))
                if (g.rows.length === 0 && entries.length === 0) continue
                // 開いている口座と違う口座の画像は、この口座の欄に入れるが、選ばれるまで記録も登録もしない
                const foreign = only !== null && g.accountId !== null && g.accountId !== only ? g.label || fileName : null
                if (foreign !== null) for (const entry of entries) entry.checked = false
                // CSVには口座名が無いので、選んであった口座を引き継ぐ
                const accountId = only ?? g.accountId ?? (data.groups.length === 1 ? chosen : null)
                const rows = [...g.rows].reverse().map((r) => ({ ...newRow(r.date, String(r.balance)), checked: foreign === null }))
                // 同じ口座を写した画像が続くときは、1つの欄にまとめる
                const index = accountId === null ? -1 : next.findIndex((n) => n.accountId === accountId && n.source === source && n.foreign === foreign)
                if (index < 0) next.push({ ...newGroup(accountId, rows, source, g.label || fileName, mergeStatementRows([], entries)), foreign })
                else {
                    next[index] = {
                        ...next[index],
                        rows: mergeReadRows(next[index].rows, rows),
                        entries: mergeStatementRows(next[index].entries, entries),
                    }
                }
            }
            return next
        })
        const skipped = data.skipped > 0 ? `（${data.skipped}行は日付か残高を読めず、使っていません）` : ""
        const found = entryCount > 0 ? `${count}件の残高と${entryCount}件の取引` : `${count}件の残高`
        setNotes((prev) => [...prev, `${fileName} から ${found}を読み取りました${skipped}`])
    }

    const readFiles = async (kind: "image" | "csv", files: File[]) => {
        const current = session.current
        const chosen = groups.find((g) => isEmpty(g) && g.accountId !== null)?.accountId ?? null
        setReading(kind)
        // 1枚ずつ順に読む。途中の1枚が失敗しても、残りは続ける
        for (const [index, file] of files.entries()) {
            if (files.length > 1) setProgress({ current: index + 1, total: files.length })
            try {
                const form = new FormData()
                form.append(kind === "image" ? "image" : "file", kind === "image" ? await shrinkImage(file) : file)
                const result = await (kind === "image" ? readBalanceImageAction(form) : readBalanceCsvAction(form))
                if (current !== session.current) return
                if (!result.success) toast.error(`${file.name}: ${result.error}`)
                else applyRead(kind === "image" ? "IMAGE" : "CSV", file.name, result.data, chosen)
            } catch {
                if (current !== session.current) return
                toast.error(`${file.name} を読み取れませんでした`)
            }
        }
        setReading(null)
        setProgress(null)
    }

    const pickFile = (kind: "image" | "csv") => (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? [])
        // 同じファイルを続けて選べるようにする
        event.target.value = ""
        if (files.length > 0) void readFiles(kind, files)
    }

    const submit = async (event: React.FormEvent) => {
        event.preventDefault()
        event.stopPropagation()
        setSaving(true)
        try {
            const result =
                entryInputs.length > 0
                    ? await saveStatementImportAction(records, entryInputs)
                    : await saveBalanceRecordsAction(records, edit?.id ?? null)
            if (!result.success) {
                toast.error(result.error)
                return
            }
            toast.success(edit ? "残高の記録を直しました" : `${saveSummary}しました`)
            onSaved()
            onClose()
        } catch {
            if (entryInputs.length === 0) toast.error("保存できませんでした")
            else {
                // 応答が届かなくても保存は済んでいることがある。読み直して、登録できた行はチェックを外す
                toast.error("保存できたか確かめられませんでした。登録済みの取引を読み直すので、確かめてから保存してください")
                // 別の口座の画像とみなした欄は、自動でもチェックが入らないようにする
                setGroups((prev) =>
                    prev.map((g) => ({ ...g, entries: g.entries.map((e) => (e.checked ? { ...e, checked: g.foreign === null ? null : false } : e)) }))
                )
                setReload((n) => n + 1)
                onSaved()
            }
        } finally {
            setSaving(false)
        }
    }

    const previewByAccount = new Map(preview.data.map((p) => [p.accountId, p]))
    const shownAccounts = new Set(groups.map((g) => g.accountId))
    /** 欄の無い口座（振替の相手）の残高の変わり方 */
    const otherImpacts = preview.data.filter((p) => !shownAccounts.has(p.accountId))
    const canSave =
        records.length + entryInputs.length > 0 &&
        !incompleteRecord &&
        !incompleteEntry &&
        entryInputs.length <= MAX_STATEMENT_ENTRIES &&
        contextReady &&
        !preview.error &&
        reading === null &&
        !zaimPending
    const saveSummary = [records.length > 0 ? `${records.length}件の残高を記録` : null, entryInputs.length > 0 ? `${entryInputs.length}件の取引を登録` : null]
        .filter(Boolean)
        .join("・")

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{edit ? "残高の記録を直す" : "残高を記録"}</DialogTitle>
                    <DialogDescription>
                        その日の終わりの残高を入れます。その日までの明細があとから届いても残高は変わりません。
                        {!edit && `入出金明細の${canReadImage ? "画像・CSV" : "CSV"}からは、取引も登録できます。`}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
                    {!edit && (
                        <div className="flex flex-wrap gap-2">
                            <input ref={imageRef} type="file" accept="image/*" multiple className="hidden" tabIndex={-1} aria-hidden onChange={pickFile("image")} />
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
                        {reading === "image" && (
                            <p>
                                画像を読み取っています{progress && `（${progress.current}/${progress.total}枚目）`}。1枚に数十秒かかることがあります。
                            </p>
                        )}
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
                                {group.foreign !== null && (
                                    <span className="break-words text-xs text-amber-700 dark:text-amber-400">
                                        別の口座の画像かもしれません（{group.foreign}）。この口座のものなら、記録・登録する行にチェックを入れてください
                                    </span>
                                )}
                                {impact && <Impact impact={impact} zaim={zaim.get(impact.accountId)} />}
                                {visible.map((row) => {
                                    const tooEarly = isTooEarly(group, row)
                                    const replaced = impact?.replaces.find((r) => r.date === row.date)
                                    const conflicting = group.rows.some((r) => r.key !== row.key && r.date !== "" && r.date === row.date)
                                    return (
                                        <div key={row.key} className="flex min-w-0 flex-col gap-1">
                                            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto]">
                                                <Checkbox
                                                    checked={row.checked && !tooEarly}
                                                    disabled={tooEarly || edit !== null}
                                                    onCheckedChange={(v) => updateRow(group, row.key, { checked: v === true })}
                                                    aria-label={`${row.date ? formatDate(row.date) : "日付なし"}の残高を記録する`}
                                                />
                                                <DateField value={row.date} max={today} onChange={(date) => updateRow(group, row.key, { date })} required />
                                                {/* スマホの幅では日付が切れるので、残高は日付の下の段に置く */}
                                                <CurrencyInput
                                                    className="col-start-2 row-start-2 sm:col-start-auto sm:row-start-auto"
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
                                                    className="col-start-3 row-start-1 size-8 sm:col-start-auto sm:row-start-auto"
                                                    aria-label="この行を外す"
                                                    disabled={edit !== null || (groups.length === 1 && group.rows.length === 1)}
                                                    onClick={() => removeRow(group, row.key)}
                                                >
                                                    <Trash2 />
                                                </Button>
                                            </div>
                                            {conflicting && (
                                                <span className="text-xs text-amber-700 dark:text-amber-400">
                                                    同じ日付で金額の違う行があります。その日の最後の残高を1つだけ選んでください
                                                </span>
                                            )}
                                            {tooEarly && (
                                                <span className="text-xs text-amber-700 dark:text-amber-400">
                                                    初期残高の基準日（{formatDate(account?.openingDate ?? "")}）より前は記録できません
                                                </span>
                                            )}
                                            {replaced && !tooEarly && (
                                                <span className="text-xs text-muted-foreground">
                                                    {String(replaced.balance) === row.balance
                                                        ? "この日は同じ金額で記録済みです"
                                                        : `この日の記録 ${formatYen(replaced.balance)} を置き換えます`}
                                                </span>
                                            )}
                                        </div>
                                    )
                                })}
                                {group.rows.length > visible.length && (
                                    <Button type="button" size="sm" variant="ghost" onClick={() => updateGroup(group.key, (g) => ({ ...g, expanded: true }))}>
                                        残り{group.rows.length - visible.length}件を表示
                                    </Button>
                                )}
                                {group.entries.length > 0 && (
                                    <div className="flex min-w-0 flex-col gap-1 border-t pt-2">
                                        <span className="text-sm font-medium">取引</span>
                                        {group.rows.length === 0 && (
                                            <span className="text-xs text-muted-foreground">
                                                残高が書かれていないため記録はしません。登録した取引がそのまま残高を動かします。
                                            </span>
                                        )}
                                        <StatementEntryList
                                            entries={group.entries}
                                            accountId={group.accountId}
                                            accounts={context.data.accounts}
                                            today={today}
                                            resolved={resolved}
                                            reasons={reasons}
                                            onChange={(key, change) =>
                                                updateGroup(group.key, (g) => ({ ...g, entries: g.entries.map((e) => (e.key === key ? { ...e, ...change } : e)) }))
                                            }
                                        />
                                    </div>
                                )}
                                {account?.kind === "CARD" && group.rows.length > 0 && <span className="text-xs text-muted-foreground">カードは、未払いの額をマイナスで入れます</span>}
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
                    {otherImpacts.length > 0 && (
                        <ul className="flex min-w-0 flex-col gap-1.5">
                            {otherImpacts.map((impact) => (
                                <li key={impact.accountId} className="flex min-w-0 flex-col">
                                    <span className="truncate text-sm font-medium">{impact.name}</span>
                                    <Impact impact={impact} zaim={zaim.get(impact.accountId)} />
                                </li>
                            ))}
                        </ul>
                    )}
                    {needsHold && <ZaimHoldField source={externalSourceLabels(holdSources)} checked={holdZaim} onCheckedChange={setHoldZaim} />}
                    <p role="status" className="text-xs text-muted-foreground empty:hidden">
                        {zaimPending
                            ? `${feedSources}の残高を確認しています…`
                            : unreadSources
                              ? `${unreadSources}の残高を読めなかったため、「${unreadSources}が更新されるまで使う」は変更できません`
                              : null}
                    </p>
                    <p role="alert" className="text-sm text-destructive empty:hidden">
                        {preview.error ??
                            context.error ??
                            (missingAccount || pickedEntries.some(({ group }) => group.accountId === null)
                                ? "口座を選んでください"
                                : incompleteEntry
                                  ? "登録する取引の日付・金額・相手の口座を確かめてください"
                                  : entryInputs.length > MAX_STATEMENT_ENTRIES
                                    ? `一度に登録できる取引は${MAX_STATEMENT_ENTRIES}件までです`
                                    : null)}
                    </p>
                    {context.error && (
                        <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setReload((n) => n + 1)}>
                            登録済みの取引を読み直す
                        </Button>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                            キャンセル
                        </Button>
                        <Button type="submit" disabled={!canSave || saving}>
                            {saving && <Loader2 className="animate-spin" />}
                            {edit ? "保存" : entryInputs.length > 0 ? saveSummary : records.length > 0 ? `${records.length}件を記録` : "記録"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

/** 保存すると口座タブの残高がどう変わるか。Zaimの残高が勝つ口座では、記録しても表示が変わらないことを添える */
function Impact({ impact, zaim }: { impact: BalanceRecordPreview; zaim: ExternalBalance | undefined }) {
    const before = zaim && !prefersBalanceRecord(impact.previousLatest, zaim) ? zaim.amount : impact.before
    const zaimStays = zaim !== undefined && !prefersBalanceRecord(impact.latest, zaim)
    const after = zaimStays ? zaim.amount : impact.after
    return (
        <span className="text-sm text-muted-foreground tabular-nums">
            現在の残高 {before === after ? <b className="font-semibold text-foreground">{formatYen(after)}（変わりません）</b> : (
                <>
                    {formatYen(before)} → <b className="font-semibold text-foreground">{formatYen(after)}</b>
                </>
            )}
            {zaimStays && <span className="block text-xs">口座タブには{externalSourceLabel(zaim.provider)}の残高を出します</span>}
        </span>
    )
}
