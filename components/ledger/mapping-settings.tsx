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
import { ChevronDown, GitMerge, Loader2, Wand2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    createAccountsForUnmappedAction,
    setAccountBalanceSourceAction,
    setAccountImportSourceAction,
    setAccountMappingAction,
    setAccountMappingRetiredAction,
    setCategoryMappingAction,
    type LedgerActionResult,
} from "@/app/actions/ledger"
import type { LedgerAccountView, LedgerCategoryView } from "@/lib/ledger-service"
import type { AccountNameView, MappingOverview } from "@/lib/ledger-sources/mapping-service"
import { MergeAccountDialog } from "@/components/ledger/account-settings"
import { buildAccountMappingLayout } from "@/lib/ledger-mapping-order"
import { accountRowTab, matchingAccountIds, type AccountTab, type RowBalance } from "@/lib/data-fetch-mapping-view"
import { CountTabs, ListGroup, OptionButton } from "@/components/data-fetch/list-ui"
import {
    hasAccountDetail,
    isSourceChoice,
    FOLLOW_STATEMENT,
    LEDGER_PROVIDERS,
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
import { formatYen } from "@/components/ledger/format"
import { HelpTip } from "@/components/ui/help-tip"
import { formatLedgerPointBalance, pointBalanceOf } from "@/lib/ledger-points"

const UNSET = "unset"
const INFO = "info"
/** MEの連携先の更新が止まっているとみなす日数 */
const SOURCE_STALE_DAYS = 3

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

/** MEが連携先から最後に取得した時刻（#2155）。止まっていると、新しい明細はMEにも無い */
function SourceUpdatedAt({ at, days }: { at: string; days: number }) {
    const label = `MEの最終更新 ${getCalendarDayKey(new Date(at)).replaceAll("-", "/")}`
    return days >= SOURCE_STALE_DAYS ? (
        <span className="text-xs text-amber-700 dark:text-amber-400">{label}（{days}日前）。MEで更新が必要です</span>
    ) : (
        <span className="text-xs text-muted-foreground">{label}</span>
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

/** 取得した残高の表示。MEで預金と負債の両方があるときは並べる */
function balanceText(balances: readonly RowBalance[]): string {
    if (balances.length === 1) return balances[0].kind === "point" ? `${balances[0].amount.toLocaleString("ja-JP")} ポイント・マイル` : formatYen(balances[0].amount)
    return balances.map((b) => `${b.kind === "liability" ? "負債" : "預金"} ${formatYen(b.amount)}`).join(" / ")
}

function rowBalances(row: AccountNameView): RowBalance[] {
    if (row.balances) return row.balances
    return row.balanceAmount === null ? [] : [{ kind: "any", amount: row.balanceAmount }]
}

const rowKey = (row: AccountNameView) => `a:${row.provider}:${row.externalName}`

/**
 * 取り込み元（Zaim・ME）の口座名と、家計簿の口座の対応（Issue #816・#2171）。1件1行で並べ、押すとその場で開いて選ぶ。
 * 対応を変えると、取り込み済みの取引にもすぐ適用する（手で選んだ口座は変えない）。
 */
export function AccountMappingSettings({
    mapping,
    accounts,
    showBalance,
    onChanged,
}: {
    mapping: MappingOverview
    accounts: LedgerAccountView[]
    /** 取り込み元の残高を読めるユーザーか。読めなければ残高の欄を出さない */
    showBalance: boolean
    onChanged: () => void
}) {
    const { busy, run } = useRunner(onChanged)
    const [mergeSource, setMergeSource] = React.useState<LedgerAccountView | null>(null)
    const [tab, setTab] = React.useState<AccountTab>("attention")
    const [openKey, setOpenKey] = React.useState<string | null>(null)
    // 残高だけの口座名（#1132）は家計簿に要らない口座（積立の目的別口座など）も混ざるので、まとめて作る対象から外し、行ごとに作る
    // 取り込み前のMEの名前（#2130）は、ふつう既存の口座に当たるため、まとめて作る対象にしない（重複した口座を作らない）
    // 対応の無いMEの内訳の行は連携先の対応に従う（#2140）。まとめて作る対象にもしない
    const unmappedNames = mapping.accounts.filter(
        (a) => a.target === null && !a.balanceOnly && !(a.sourceCount !== undefined && a.entryCount === 0) && !a.followsBase
    )
    const layout = React.useMemo(() => buildAccountMappingLayout(mapping.accounts, accounts), [mapping.accounts, accounts])
    const accountIds = new Set(accounts.map((a) => a.id))
    // 対応済みは口座画面と同じ順（口座ごと → 情報源 → 非表示の口座）
    const ordered = [
        ...layout.unmapped,
        ...layout.groups.flatMap((g) => g.items.flatMap((i) => i.rows)),
        ...layout.points.flatMap((i) => i.rows),
        ...layout.infoSources,
        ...layout.hidden.flatMap((i) => i.rows),
    ]
    const byTab: Record<AccountTab, AccountNameView[]> = { attention: [], done: [], empty: [] }
    for (const row of ordered) byTab[accountRowTab(row, accountIds)].push(row)

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                Zaim・MEの口座名を、家計簿の口座へ対応付けます。
                <HelpTip>
                    スマートレシートやAmazonのような連携サービスは「情報源」にすると取引にしません（支払いはカード明細で数えます）。
                    取り込み元は、対応済みの行を開くと口座ごとに選べます。
                    以前使っていた口座の名前は「旧口座」にすると、取引は同じ口座に入れたまま、Zaimの残高に使いません。
                    別の口座にしてしまった旧口座は「別の口座へ結合」でまとめます（押した口座が削除されます）。
                </HelpTip>
            </p>
            <CountTabs
                label="対応の状態"
                value={tab}
                onChange={setTab}
                options={[
                    { key: "attention", label: "要対応", count: byTab.attention.length },
                    { key: "done", label: "対応済み", count: byTab.done.length },
                    { key: "empty", label: "明細なし", count: byTab.empty.length },
                ]}
            />
            {byTab[tab].length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                    {mapping.accounts.length === 0
                        ? "Zaimから取り込んだ明細がまだありません。取り込むと、ここに口座名が並びます。"
                        : "該当する口座名はありません。"}
                </p>
            ) : (
                <ListGroup>
                    {byTab[tab].map((row) => (
                        <AccountRow
                            key={rowKey(row)}
                            row={row}
                            accounts={accounts}
                            options={layout.options}
                            showBalance={showBalance}
                            open={openKey === rowKey(row)}
                            onToggle={() => setOpenKey(openKey === rowKey(row) ? null : rowKey(row))}
                            busy={busy}
                            run={run}
                            onMerge={setMergeSource}
                        />
                    ))}
                </ListGroup>
            )}
            {tab === "attention" && unmappedNames.length > 0 && (
                <Button
                    variant="outline"
                    className="self-start"
                    disabled={busy !== null}
                    onClick={() =>
                        run(
                            "bulk",
                            async () => {
                                let result: LedgerActionResult = { success: true }
                                for (const provider of LEDGER_PROVIDERS) {
                                    const names = unmappedNames.filter((a) => a.provider === provider).map((a) => a.externalName)
                                    if (names.length === 0) continue
                                    result = await createAccountsForUnmappedAction(provider, names)
                                    if (!result.success) break
                                }
                                return result
                            },
                            "未対応の口座名から口座を作りました"
                        )
                    }
                >
                    {busy === "bulk" ? <Loader2 className="animate-spin" /> : <Wand2 />}
                    未対応の{unmappedNames.length}件から口座を作る
                </Button>
            )}
            <MergeAccountDialog source={mergeSource} accounts={accounts} onClose={() => setMergeSource(null)} onSaved={onChanged} />
        </div>
    )
}

/** 口座名1件。閉じた行に取得した残高、開くと対応先の候補を残高つきで並べる */
function AccountRow({
    row,
    accounts,
    options,
    showBalance,
    open,
    onToggle,
    busy,
    run,
    onMerge,
}: {
    row: AccountNameView
    accounts: LedgerAccountView[]
    options: { key: string; name: string | null; accounts: LedgerAccountView[] }[]
    showBalance: boolean
    open: boolean
    onToggle: () => void
    busy: string | null
    run: ReturnType<typeof useRunner>["run"]
    onMerge: (account: LedgerAccountView) => void
}) {
    const key = rowKey(row)
    const retiredId = `retired-${row.provider}-${row.externalName}`
    const inherited = row.followsBase
    const accountId = inherited?.accountId ?? row.accountId
    const account = accounts.find((a) => a.id === accountId)
    const balances = rowBalances(row)
    const matched = matchingAccountIds(balances, accounts)
    const unmapped = row.target === null && !inherited
    const targetName = (inherited?.target ?? row.target) === "INFO_SOURCE" ? "情報源" : account?.name
    const matchNames = unmapped ? accounts.filter((a) => matched.has(a.id)).map((a) => a.name) : []
    const all = options.flatMap((group) => group.accounts)
    // 非表示の口座は、いま対応付けている場合だけ候補に残す
    const current = account && !all.some((a) => a.id === account.id) ? [account] : []
    // 一致する口座を先頭に出す。自動では対応付けない
    // MEのポイントの行は、ポイントの口座だけに対応付ける（#2195）
    const pointRow = balances.some((b) => b.kind === "point")
    const candidates = [...current, ...all].filter((a) => !pointRow || a.kind === "POINT").sort((a, b) => Number(matched.has(b.id)) - Number(matched.has(a.id)))
    const select = (value: string) => run(key, () => setAccountMappingAction(row.provider, row.externalName, value))
    const counts = row.balanceOnly
        ? "取引なし"
        : row.entryCount === 0 && row.sourceCount !== undefined
          ? `明細 ${row.sourceCount}件`
          : `取引 ${row.entryCount}件${row.lastEntryDate ? `・最終 ${row.lastEntryDate.replaceAll("-", "/")}` : ""}`

    return (
        <div className="min-w-0">
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className="flex min-h-13 w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                <ProviderBadge provider={row.provider} />
                <span className="min-w-0 flex-1">
                    <span className={`block text-sm ${open ? "break-all" : "truncate"}`}>{row.externalName}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                        {matchNames.length > 0 && (
                            <span className="mr-2 font-semibold text-emerald-700 dark:text-emerald-400">残高が一致：{matchNames.join("・")}</span>
                        )}
                        {targetName && <span className="mr-2 text-foreground">→ {targetName}</span>}
                        {row.retired && <span className="mr-2">旧口座</span>}
                        {row.sourceUpdatedAt && row.sourceUpdatedAt.days >= SOURCE_STALE_DAYS && !row.retired && (
                            <span className="mr-2 text-amber-700 dark:text-amber-400">MEで更新が必要</span>
                        )}
                        {counts}
                    </span>
                </span>
                {showBalance &&
                    (balances.length > 0 ? (
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{balanceText(balances)}</span>
                    ) : (
                        <span className="shrink-0 text-[11px] text-muted-foreground">残高なし</span>
                    ))}
                <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
            </button>
            {open && (
                <div className="flex flex-col gap-2 border-t bg-muted/30 px-3 py-2">
                    <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        {row.sourceUpdatedAt && !row.retired && <SourceUpdatedAt {...row.sourceUpdatedAt} />}
                        {row.zaimHidden && <span>Zaimで非表示</span>}
                        {!row.balanceOnly && row.entryCount === 0 && row.sourceCount !== undefined && account && account.importProvider !== MF_PROVIDER && (
                            <span>明細の取得元が{account.importProvider === NO_PROVIDER ? "「取らない」" : "Zaim"}のため取り込みません</span>
                        )}
                    </div>
                    {pointRow && candidates.length === 0 && (
                        <p className="text-xs text-muted-foreground">対応付けられるポイントの口座がありません。口座タブで種類が「ポイント」の口座を作ってください。</p>
                    )}
                    <div role="group" aria-label={`${row.externalName} の対応先`} className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {candidates.map((a) => (
                            <OptionButton
                                key={a.id}
                                title={a.name}
                                selected={a.id === accountId}
                                hit={matched.has(a.id)}
                                disabled={busy !== null}
                                note={
                                    matched.has(a.id) ? (
                                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">残高が一致</span>
                                    ) : a.hidden ? "非表示の口座" : null
                                }
                                amount={a.kind === "POINT" ? formatLedgerPointBalance(pointBalanceOf(a), a.pointUnit) : formatYen(a.balance)}
                                onClick={() => select(String(a.id))}
                            />
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {unmapped && !pointRow && (
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={busy !== null}
                                onClick={() =>
                                    run(`${key}:create`, () => createAccountsForUnmappedAction(row.provider, [row.externalName]), `「${row.externalName}」の口座を作りました`)
                                }
                            >
                                {busy === `${key}:create` ? <Loader2 className="animate-spin" /> : <Wand2 />}
                                口座を作る
                            </Button>
                        )}
                        {row.target !== "INFO_SOURCE" && (
                            <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => select(INFO)}>
                                情報源にする（取引にしない）
                            </Button>
                        )}
                        {row.target !== null && (
                            <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => select(UNSET)}>
                                {hasAccountDetail(row.provider, row.externalName) && !pointRow ? "連携先の対応に従う" : "対応を外す"}
                            </Button>
                        )}
                        {row.target === "ACCOUNT" && row.accountId !== null && (
                            <span className="flex items-center gap-1.5">
                                <Checkbox
                                    id={retiredId}
                                    checked={row.retired}
                                    disabled={busy !== null}
                                    onCheckedChange={(v) => run(`${key}:retired`, () => setAccountMappingRetiredAction(row.provider, row.externalName, v === true))}
                                />
                                <label htmlFor={retiredId} className="text-xs">
                                    旧口座
                                </label>
                            </span>
                        )}
                    </div>
                    {account && (
                        <div className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-2">
                                <span className="min-w-0 truncate text-xs font-semibold">口座「{account.name}」の設定</span>
                                {accounts.length > 1 && (
                                    <Button variant="outline" size="sm" className="h-7 shrink-0 text-xs" disabled={busy !== null} onClick={() => onMerge(account)}>
                                        <GitMerge />
                                        別の口座へ結合
                                    </Button>
                                )}
                            </div>
                            <ImportSourceControl account={account} busy={busy} run={run} />
                        </div>
                    )}
                </div>
            )}
        </div>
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
