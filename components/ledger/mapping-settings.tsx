"use client"

import * as React from "react"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ChevronDown, GitMerge } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    setAccountBalanceSourceAction,
    setAccountImportSourceAction,
    setAccountMappingRetiredAction,
    setCategoryMappingAction,
    type LedgerActionResult,
} from "@/app/actions/ledger"
import type { LedgerAccountView, LedgerCategoryView } from "@/lib/ledger-service"
import type { AccountNameView, MappingOverview } from "@/lib/ledger-sources/mapping-service"
import { MergeAccountDialog } from "@/components/ledger/account-settings"
import { CountTabs, ListGroup, OptionButton } from "@/components/data-fetch/list-ui"
import {
    isSourceChoice,
    FOLLOW_STATEMENT,
    MF_PROVIDER,
    NO_PROVIDER,
    pendingConfirmNote,
    providerLabel,
    SOURCE_CHOICE_LABELS,
    sourceCategoryLabel,
    ZAIM_PROVIDER,
    type SourceChoice,
} from "@/lib/ledger-sources/mapping"
import { balanceSourceAt } from "@/lib/ledger-sources/routing"
import { DateField } from "@/components/ui/date-field"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { HelpTip } from "@/components/ui/help-tip"

const UNSET = "unset"

function useRunner(onChanged: () => void) {
    const [busy, setBusy] = React.useState<string | null>(null)
    const run = async (key: string, action: () => Promise<LedgerActionResult>, success?: string) => {
        setBusy(key)
        try {
            const result = await action()
            if (!result.success) {
                toast.error(result.error)
                return
            }
            if (success) toast.success(success)
            onChanged()
        } finally {
            setBusy(null)
        }
    }
    return { busy, run }
}

/** 取り込み元の名前のバッジ */
function ProviderBadge({ provider }: { provider: string }) {
    return (
        <Badge
            variant="outline"
            className={
                provider === MF_PROVIDER
                    ? "shrink-0 border-orange-600 text-orange-700 dark:border-orange-300 dark:text-orange-300"
                    : "shrink-0 border-teal-700 text-teal-700 dark:border-teal-300 dark:text-teal-300"
            }
        >
            {providerLabel(provider)}
        </Badge>
    )
}

/**
 * 口座ごとの明細・残高の取得元と切り替え日（Issue #2130・#2193）。MEの明細は日付を決めて保存するまで切り替わらない
 */
function ImportSourceControl({ account, busy, run }: { account: LedgerAccountView; busy: string | null; run: ReturnType<typeof useRunner>["run"] }) {
    const today = getCalendarDayKey(new Date())
    const savedSource: SourceChoice = isSourceChoice(account.importProvider) ? account.importProvider : ZAIM_PROVIDER
    const saved = savedSource === MF_PROVIDER
    const [source, setSource] = React.useState<SourceChoice>(savedSource)
    const [date, setDate] = React.useState(account.importSwitchDate ?? today)
    const [confirmLeave, setConfirmLeave] = React.useState<SourceChoice | null>(null)
    const key = `source:${account.id}`
    const mf = source === MF_PROVIDER
    const dirty = mf && (!saved || date !== account.importSwitchDate)
    const dateId = `switch-date-${account.id}`

    React.useEffect(() => {
        setSource(savedSource)
        if (account.importSwitchDate) setDate(account.importSwitchDate)
    }, [savedSource, account.importSwitchDate])

    const save = (next: SourceChoice) =>
        run(key, () => setAccountImportSourceAction(account.id, next, null), `明細の取得元を「${SOURCE_CHOICE_LABELS[next]}」にしました`)
    const options = [NO_PROVIDER, ZAIM_PROVIDER, MF_PROVIDER].map((value) => (
        <SelectItem key={value} value={value}>
            {SOURCE_CHOICE_LABELS[value as SourceChoice]}
        </SelectItem>
    ))

    return (
        <div className="mb-2 flex flex-col gap-2 rounded-md bg-muted/50 p-2">
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">明細の取得元</span>
                <Select
                    value={source}
                    disabled={busy !== null}
                    onValueChange={(v) => {
                        const next = v as SourceChoice
                        // MEは切り替え日を入れて保存する。保存済みのMEから変えるときは確認してから保存する
                        if (next === MF_PROVIDER) setSource(next)
                        else if (saved || (next === NO_PROVIDER && account.pendingCount > 0)) setConfirmLeave(next)
                        else {
                            setSource(next)
                            if (next !== savedSource) save(next)
                        }
                    }}
                >
                    <SelectTrigger size="sm" className="w-52 max-md:data-[size=sm]:h-11" aria-label={`${account.name} の明細の取得元`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>{options}</SelectContent>
                </Select>
                {mf && (
                    <>
                        <label htmlFor={dateId} className="text-xs text-muted-foreground">
                            切り替え日
                        </label>
                        <DateField id={dateId} value={date} onChange={setDate} className="w-44" />
                        {dirty && (
                            <Button
                                size="sm"
                                disabled={busy !== null || !date}
                                onClick={() => run(key, () => setAccountImportSourceAction(account.id, MF_PROVIDER, date), "明細の取得元をMEにしました")}
                            >
                                保存
                            </Button>
                        )}
                    </>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">残高の取得元</span>
                <Select
                    value={account.balanceProvider ?? FOLLOW_STATEMENT}
                    disabled={busy !== null}
                    onValueChange={(v) =>
                        run(
                            `balance:${account.id}`,
                            () => setAccountBalanceSourceAction(account.id, v === FOLLOW_STATEMENT ? null : v),
                            v === FOLLOW_STATEMENT
                                ? "残高の取得元を明細の取得元に合わせました"
                                : `残高の取得元を「${SOURCE_CHOICE_LABELS[v as SourceChoice]}」にしました`
                        )
                    }
                >
                    <SelectTrigger size="sm" className="w-52 max-md:data-[size=sm]:h-11" aria-label={`${account.name} の残高の取得元`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={FOLLOW_STATEMENT}>
                            明細に合わせる（{SOURCE_CHOICE_LABELS[balanceSourceAt({ ...account, balanceProvider: null }, today)]}）
                        </SelectItem>
                        {options}
                    </SelectContent>
                </Select>
            </div>
            {mf && saved && !dirty && (
                <p className="text-xs text-muted-foreground">
                    {date.replaceAll("-", "/")} 以降はMEから取り込みます。それより前の明細はそのまま残ります。
                </p>
            )}
            <AlertDialog open={confirmLeave !== null} onOpenChange={(open) => !open && setConfirmLeave(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {confirmLeave === NO_PROVIDER ? "明細を取らないようにしますか" : "取り込み元をZaimに戻しますか"}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirmLeave === NO_PROVIDER
                                ? `取り込み済みの取引は残ります。これから届くこの口座の明細は取り込みません。${
                                      account.pendingCount > 0 ? pendingConfirmNote(account.pendingCount) : ""
                                  }`
                                : "MEで取り込んだ取引は残ります。同じ期間のZaimの明細は突き合わせますが、日付がずれるものは確認待ちになり、大きくずれるものや金額が違うものは二重になることがあります。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>やめる</AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-primary text-primary-foreground hover:bg-primary/90"
                            onClick={() => confirmLeave && save(confirmLeave)}
                        >
                            {confirmLeave === NO_PROVIDER ? "取らない" : "Zaimに戻す"}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}

/** 行き先に選んだ口座の取得設定と、既存口座の整理。 */
export function AccountMappingControls({ account, row, accounts, onChanged }: {
    account: LedgerAccountView
    row: AccountNameView
    accounts: LedgerAccountView[]
    onChanged: () => void
}) {
    const { busy, run } = useRunner(onChanged)
    const [merging, setMerging] = React.useState(false)
    return (
        <details className="mt-3 rounded-md border p-2 text-sm">
            <summary className="cursor-pointer">口座の取得設定と整理</summary>
            <div className="mt-2 grid gap-2">
                <ImportSourceControl account={account} busy={busy} run={run} />
                {row.accountId !== null && (
                    <label className="flex items-center gap-2 text-xs">
                        <Checkbox checked={row.retired} disabled={busy !== null}
                            onCheckedChange={(checked) => run("retired", () => setAccountMappingRetiredAction(row.provider, row.externalName, checked === true))} />
                        旧口座として明細だけを使う
                    </label>
                )}
                {accounts.length > 1 && (
                    <Button size="sm" variant="outline" className="justify-self-start" disabled={busy !== null} onClick={() => setMerging(true)}>
                        <GitMerge /> 別の口座へ結合
                    </Button>
                )}
            </div>
            <MergeAccountDialog source={merging ? account : null} accounts={accounts} onClose={() => setMerging(false)} onSaved={onChanged} />
        </details>
    )
}

/** 取り込み元（Zaim）のカテゴリ名と、家計簿のカテゴリの対応（Issue #816・#2171）。手で分類した品目は変えない */
export function CategoryMappingSettings({
    mapping,
    categories,
    onChanged,
}: {
    mapping: MappingOverview
    categories: LedgerCategoryView[]
    onChanged: () => void
}) {
    const { busy, run } = useRunner(onChanged)
    const [tab, setTab] = React.useState<"attention" | "done">("attention")
    const [openKey, setOpenKey] = React.useState<string | null>(null)
    const categoryOptions = React.useMemo(() => {
        const options: { id: number; label: string; kind: string }[] = []
        for (const top of categories.filter((c) => c.parentId === null && !c.hidden)) {
            options.push({ id: top.id, label: top.name, kind: top.kind })
            for (const child of categories.filter((c) => c.parentId === top.id && !c.hidden)) {
                options.push({ id: child.id, label: `${top.name} / ${child.name}`, kind: child.kind })
            }
        }
        return options
    }, [categories])

    const attention = mapping.categories.filter((c) => c.resolvedCategoryId === null)
    const done = mapping.categories.filter((c) => c.resolvedCategoryId !== null)
    const rows = tab === "attention" ? attention : done

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                Zaim・MEのカテゴリを、家計簿のカテゴリへ対応付けます。
                <HelpTip>内訳ごとの対応が無ければ、同じカテゴリの「内訳を問わない」対応を使います。手で分類した品目は変えません。</HelpTip>
            </p>
            <CountTabs
                label="対応の状態"
                value={tab}
                onChange={setTab}
                options={[
                    { key: "attention", label: "要対応", count: attention.length },
                    { key: "done", label: "対応済み", count: done.length },
                ]}
            />
            {rows.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                    {mapping.categories.length === 0 ? "取り込んだ品目に取り込み元の分類名がまだありません。" : "該当するカテゴリはありません。"}
                </p>
            ) : (
                <ListGroup>
                    {rows.map((row) => {
                        const key = `c:${row.provider}:${row.externalCategory}\u0000${row.externalGenre}`
                        const inherited = row.categoryId === null && row.resolvedCategoryId !== null
                        const open = openKey === key
                        const label = sourceCategoryLabel(row.externalCategory, row.externalGenre || null)
                        const target = categoryOptions.find((o) => o.id === row.resolvedCategoryId)?.label
                        const select = (value: string) =>
                            run(key, () => setCategoryMappingAction(row.provider, row.externalCategory, row.externalGenre, value))
                        const canApplyAll =
                            row.externalGenre !== "" &&
                            row.resolvedCategoryId !== null &&
                            !mapping.categories.some(
                                (c) => c.provider === row.provider && c.externalCategory === row.externalCategory && c.externalGenre === ""
                            )
                        return (
                            <div key={key} className="min-w-0">
                                <button
                                    type="button"
                                    aria-expanded={open}
                                    onClick={() => setOpenKey(open ? null : key)}
                                    className="flex min-h-13 w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                >
                                    <ProviderBadge provider={row.provider} />
                                    <span className="min-w-0 flex-1">
                                        <span className={`block text-sm ${open ? "break-all" : "truncate"}`}>{label}</span>
                                        <span className="block truncate text-[11px] text-muted-foreground">
                                            {target && <span className="mr-2 text-foreground">→ {target}</span>}
                                            {inherited && <span className="mr-2">カテゴリだけの対応を使用中</span>}
                                            品目 {row.lineCount}件
                                        </span>
                                    </span>
                                    <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                                </button>
                                {open && (
                                    <div className="flex flex-col gap-2 border-t bg-muted/30 px-3 py-2">
                                        <div role="group" aria-label={`${label} の対応先`} className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                            {categoryOptions.map((o) => (
                                                <OptionButton
                                                    key={o.id}
                                                    title={`${o.label}${o.kind === "INCOME" ? "（収入）" : ""}`}
                                                    selected={o.id === row.resolvedCategoryId}
                                                    disabled={busy !== null}
                                                    onClick={() => select(String(o.id))}
                                                />
                                            ))}
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            {row.categoryId !== null && (
                                                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => select(UNSET)}>
                                                    対応を外す
                                                </Button>
                                            )}
                                            {canApplyAll && (
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    disabled={busy !== null}
                                                    onClick={() =>
                                                        run(
                                                            `${key}:all`,
                                                            () => setCategoryMappingAction(row.provider, row.externalCategory, "", String(row.resolvedCategoryId)),
                                                            `「${row.externalCategory}」の他の内訳にも同じカテゴリを使います`
                                                        )
                                                    }
                                                >
                                                    他の内訳にも使う
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </ListGroup>
            )}
        </div>
    )
}
