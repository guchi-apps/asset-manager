"use client"

import * as React from "react"
import { ChevronDown, GitMerge, Loader2, Wand2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    createAccountsForUnmappedAction,
    setAccountMappingAction,
    setAccountMappingRetiredAction,
    setCategoryMappingAction,
    type LedgerActionResult,
} from "@/app/actions/ledger"
import type { LedgerAccountView, LedgerCategoryView } from "@/lib/ledger-service"
import type { AccountNameView, MappingOverview } from "@/lib/ledger-sources/mapping-service"
import { MergeAccountDialog } from "@/components/ledger/account-settings"
import { buildAccountMappingLayout, type MappedAccount } from "@/lib/ledger-mapping-order"
import { accountDotColor } from "@/lib/ledger-filters"
import { sourceCategoryLabel } from "@/lib/ledger-sources/mapping"
import { formatYen } from "@/components/ledger/format"
import { HelpTip } from "@/components/ui/help-tip"

const UNSET = "unset"
const INFO = "info"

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

/**
 * 取り込み元（Zaim）の口座名と、家計簿の口座の対応（Issue #816）。口座画面と同じ順に、口座ごとにまとめて出す（#2104）。
 * 対応を変えると、取り込み済みの取引にもすぐ適用する（手で選んだ口座は変えない）。
 */
export function AccountMappingSettings({
    mapping,
    accounts,
    onChanged,
}: {
    mapping: MappingOverview
    accounts: LedgerAccountView[]
    onChanged: () => void
}) {
    const { busy, run } = useRunner(onChanged)
    const [mergeSource, setMergeSource] = React.useState<LedgerAccountView | null>(null)
    // 残高だけの口座名（#1132）は家計簿に要らない口座（積立の目的別口座など）も混ざるので、まとめて作る対象から外し、行ごとに作る
    const unmappedNames = mapping.accounts.filter((a) => a.target === null && !a.balanceOnly)
    const layout = React.useMemo(() => buildAccountMappingLayout(mapping.accounts, accounts), [mapping.accounts, accounts])

    const renderRow = (row: AccountNameView) => {
        const value = row.target === "INFO_SOURCE" ? INFO : row.accountId != null ? String(row.accountId) : UNSET
        const key = `a:${row.externalName}`
        const retiredId = `retired-${row.provider}-${row.externalName}`
        return (
            <div key={key} className="flex flex-wrap items-center gap-2 border-t py-2 max-sm:[&>div:first-child]:basis-full">
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm">
                        <span className="truncate max-md:whitespace-normal" title={row.externalName}>
                            {row.externalName}
                        </span>
                        {row.retired && <Badge variant="outline" className="shrink-0 text-muted-foreground">旧口座</Badge>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {row.balanceOnly ? (
                            <>
                                <span className="mr-3">取引なし</span>Zaimの残高 {formatYen(row.balanceAmount ?? 0)}
                            </>
                        ) : (
                            <>
                                <span className="mr-3">取引 {row.entryCount}件</span>
                                {row.lastEntryDate && `最終 ${row.lastEntryDate.replaceAll("-", "/")}`}
                            </>
                        )}
                    </span>
                </div>
                {row.balanceOnly && row.target === null && (
                    <>
                        <Badge variant="outline" className="text-muted-foreground">残高のみ</Badge>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() =>
                                run(`${key}:create`, () => createAccountsForUnmappedAction("zaim", [row.externalName]), `「${row.externalName}」の口座を作りました`)
                            }
                        >
                            {busy === `${key}:create` ? <Loader2 className="animate-spin" /> : <Wand2 />}
                            口座を作る
                        </Button>
                    </>
                )}
                {row.zaimHidden && (
                    <Badge variant="outline" className="border-teal-700 text-teal-700 dark:border-teal-300 dark:text-teal-300">Zaimで非表示</Badge>
                )}
                <Select value={value} disabled={busy !== null} onValueChange={(v) => run(key, () => setAccountMappingAction("zaim", row.externalName, v))}>
                    <SelectTrigger size="sm" className="w-48 max-sm:min-w-0 max-sm:flex-1 max-md:data-[size=sm]:h-11" aria-label={`${row.externalName} の対応先`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={UNSET}>未対応</SelectItem>
                        <SelectItem value={INFO}>情報源（取引にしない）</SelectItem>
                        <SelectSeparator />
                        {layout.options.map((group) => (
                            <SelectGroup key={group.name ?? ""}>
                                {group.name && <SelectLabel>{group.name}</SelectLabel>}
                                {group.accounts.map((a) => (
                                    <SelectItem key={a.id} value={String(a.id)}>
                                        {a.name}
                                    </SelectItem>
                                ))}
                            </SelectGroup>
                        ))}
                        {layout.hidden
                            .filter((h) => h.account.id === row.accountId)
                            .map(({ account }) => (
                                <SelectItem key={account.id} value={String(account.id)}>
                                    {account.name}（非表示）
                                </SelectItem>
                            ))}
                    </SelectContent>
                </Select>
                {row.target === "ACCOUNT" && row.accountId != null && (
                    <div className="flex shrink-0 items-center gap-1.5">
                        <Checkbox
                            id={retiredId}
                            checked={row.retired}
                            disabled={busy !== null}
                            onCheckedChange={(v) => run(`${key}:retired`, () => setAccountMappingRetiredAction("zaim", row.externalName, v === true))}
                        />
                        <label htmlFor={retiredId} className="text-xs">
                            旧口座
                        </label>
                    </div>
                )}
            </div>
        )
    }

    const renderAccount = ({ account, rows }: MappedAccount<LedgerAccountView, AccountNameView>) => (
        <div
            key={account.id}
            className="min-w-0 break-inside-avoid rounded-lg border border-t-[3px] px-3 pt-2"
            style={{ borderTopColor: accountDotColor(account.id, account.color) }}
        >
            <div className="flex items-center justify-between gap-2 pb-2">
                <span className="min-w-0 truncate text-sm font-semibold" title={account.name}>
                    {account.name}
                </span>
                {accounts.length > 1 && (
                    <Button variant="outline" size="sm" className="h-7 shrink-0 text-xs" disabled={busy !== null} onClick={() => setMergeSource(account)}>
                        <GitMerge />
                        別の口座へ結合
                    </Button>
                )}
            </div>
            {rows.map(renderRow)}
        </div>
    )

    const renderSection = (key: string, title: string | null, items: MappedAccount<LedgerAccountView, AccountNameView>[]) => (
        <section key={key} className="mb-4 flex break-inside-avoid flex-col gap-2">
            {title && (
                <div className="flex items-baseline justify-between gap-2 border-b pb-1">
                    <h3 className="truncate text-sm font-semibold">{title}</h3>
                    <span className="shrink-0 text-xs text-muted-foreground">{items.length}口座</span>
                </div>
            )}
            {items.map(renderAccount)}
        </section>
    )

    return (
        <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <CardDescription className="flex items-center gap-1.5">
                    Zaimの口座名を、家計簿の口座へ対応付けます。
                    <HelpTip>
                        スマートレシートやAmazonのような連携サービスは「情報源」にすると取引にしません（支払いはカード明細で数えます）。
                        Zaimに残高だけがある口座は「残高のみ」として並ぶので、要るものだけ口座を作ってください。
                        以前使っていた口座の名前は「旧口座」にすると、取引は同じ口座に入れたまま、Zaimの残高に使いません。
                        別の口座にしてしまった旧口座は「別の口座へ結合」でまとめます（押した口座が削除されます）。
                    </HelpTip>
                </CardDescription>
                {unmappedNames.length > 0 && (
                    <Button
                        size="sm"
                        disabled={busy !== null}
                        onClick={() =>
                            run(
                                "bulk",
                                () => createAccountsForUnmappedAction("zaim", unmappedNames.map((a) => a.externalName)),
                                "未対応の口座名から口座を作りました"
                            )
                        }
                    >
                        {busy === "bulk" ? <Loader2 className="animate-spin" /> : <Wand2 />}
                        未対応の{unmappedNames.length}件から口座を作る
                    </Button>
                )}
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col">
                {mapping.accounts.length === 0 && (
                    <p className="py-2 text-sm text-muted-foreground">
                        Zaimから取り込んだ明細がまだありません。取り込むと、ここに口座名が並びます。
                    </p>
                )}
                {layout.unmapped.length > 0 && (
                    <section className="mb-4 flex flex-col">
                        <div className="flex items-baseline justify-between gap-2 pb-1">
                            <h3 className="text-sm font-semibold text-amber-700 dark:text-amber-400">未対応</h3>
                            <span className="text-xs text-muted-foreground">{layout.unmapped.length}件</span>
                        </div>
                        {layout.unmapped.map(renderRow)}
                    </section>
                )}
                <div className="gap-4 lg:columns-2">
                    {layout.groups.map((g) => renderSection(`g:${g.name ?? ""}`, g.title, g.items))}
                    {layout.points.length > 0 && renderSection("points", "ポイント", layout.points)}
                </div>
                {layout.infoSources.length > 0 && (
                    <MappingFold title={`情報源（取引にしない）${layout.infoSources.length}件`}>{layout.infoSources.map(renderRow)}</MappingFold>
                )}
                {layout.hidden.length > 0 && (
                    <MappingFold title={`非表示の口座 ${layout.hidden.length}件`}>
                        <div className="flex flex-col gap-2">{layout.hidden.map(renderAccount)}</div>
                    </MappingFold>
                )}
            </CardContent>
            <MergeAccountDialog source={mergeSource} accounts={accounts} onClose={() => setMergeSource(null)} onSaved={onChanged} />
        </Card>
    )
}

function MappingFold({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <Collapsible className="flex flex-col gap-2">
            <CollapsibleTrigger className="group flex w-full items-center gap-1 py-1 text-left text-xs text-muted-foreground">
                <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                {title}
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col">{children}</CollapsibleContent>
        </Collapsible>
    )
}

/** 取り込み元（Zaim）のカテゴリ名と、家計簿のカテゴリの対応（Issue #816）。手で分類した品目は変えない */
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

    return (
        <Card>
            <CardHeader>
                <CardDescription className="flex items-center gap-1.5">
                    Zaimのカテゴリを、家計簿のカテゴリへ対応付けます。
                    <HelpTip>内訳ごとの対応が無ければ、同じカテゴリの「内訳を問わない」対応を使います。手で分類した品目は変えません。</HelpTip>
                </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col">
                {mapping.categories.length === 0 && (
                    <p className="py-2 text-sm text-muted-foreground">取り込んだ品目にZaimの分類名がまだありません。</p>
                )}
                {mapping.categories.map((row) => {
                    const key = `c:${row.externalCategory}\u0000${row.externalGenre}`
                    const inherited = row.categoryId === null && row.resolvedCategoryId !== null
                    return (
                        <div key={key} className="flex flex-wrap items-center gap-2 border-b py-2 last:border-b-0 max-sm:[&>div:first-child]:basis-full">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm max-md:whitespace-normal">
                                    {sourceCategoryLabel(row.externalCategory, row.externalGenre || null)}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    <span className="mr-3">品目 {row.lineCount}件</span>
                                    {inherited && "カテゴリだけの対応を使用中"}
                                </span>
                            </div>
                            {row.resolvedCategoryId === null && (
                                <Badge variant="outline" className="text-amber-700 dark:text-amber-400">未対応</Badge>
                            )}
                            <Select
                                value={row.categoryId != null ? String(row.categoryId) : UNSET}
                                disabled={busy !== null}
                                onValueChange={(v) =>
                                    run(key, () => setCategoryMappingAction("zaim", row.externalCategory, row.externalGenre, v))
                                }
                            >
                                <SelectTrigger size="sm" className="w-48 max-md:w-full max-md:data-[size=sm]:h-11" aria-label={`${row.externalCategory} の対応先`}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={UNSET}>{inherited ? "カテゴリだけの対応に従う" : "未対応"}</SelectItem>
                                    {categoryOptions.map((o) => (
                                        <SelectItem key={o.id} value={String(o.id)}>
                                            {o.label}
                                            {o.kind === "INCOME" ? "（収入）" : ""}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {row.externalGenre !== "" && !mapping.categories.some((c) => c.externalCategory === row.externalCategory && c.externalGenre === "") && (
                                <CategoryOnlyButton
                                    disabled={busy !== null || row.resolvedCategoryId === null}
                                    onClick={() =>
                                        run(
                                            `${key}:all`,
                                            () =>
                                                setCategoryMappingAction(
                                                    "zaim",
                                                    row.externalCategory,
                                                    "",
                                                    String(row.resolvedCategoryId)
                                                ),
                                            `「${row.externalCategory}」の他の内訳にも同じカテゴリを使います`
                                        )
                                    }
                                />
                            )}
                        </div>
                    )
                })}
            </CardContent>
        </Card>
    )
}

function CategoryOnlyButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
    return (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={onClick} title="同じカテゴリの他の内訳にも、この対応先を使う">
            他の内訳にも
        </Button>
    )
}

