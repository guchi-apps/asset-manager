"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { ChevronDown } from "lucide-react"
import { toast } from "sonner"
import { saveSourceMapping } from "@/app/actions/source-mapping"
import type { DataFetchPageData } from "@/app/actions/data-fetch"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { formatSignedYen, formatYen } from "@/components/ledger/format"
import { formatLedgerPointBalance } from "@/lib/ledger-points"
import { cn } from "@/lib/utils"
import type { SourceMappingItem } from "@/lib/data-fetch-mapping-view"
import { prefersBalanceRecord } from "@/lib/ledger-external-balance"
import { guessAccount } from "@/lib/ledger-sources/mapping"
import { balanceSourceAt, statementSourceAt } from "@/lib/ledger-sources/routing"
import { AccountMappingControls } from "@/components/ledger/mapping-settings"
import { matchingAccountIds } from "@/lib/data-fetch-mapping-view"
import { ledgerProvider } from "@/lib/source-mapping"
import { getCalendarDayKey } from "@/lib/valuation-day"
import type { LedgerAccountView } from "@/lib/ledger-service"
import { ValuationSettings } from "./valuation-settings"

const sourceLabels = { ZAIM: "Zaim", MONEYFORWARD: "マネーフォワード ME" }
const inputClass = "min-w-0 rounded-md border bg-background px-2 py-2 text-sm"
type Assets = DataFetchPageData["valuationAssets"]

function describe(item: SourceMappingItem, accounts: LedgerAccountView[], day: string) {
    const mapping = item.account?.followsBase ?? item.account
    const account = accounts.find((account) => account.id === mapping?.accountId)
    const unused = mapping?.target === "INFO_SOURCE" || mapping?.target === "UNUSED"
    const conflict = item.assets.length > 1 || (item.assets.length > 0 && (!!account || unused))
    const provider = ledgerProvider(item.source)
    const details = !!(item.account?.entryCount || item.account?.sourceCount)
    const balance = !!(item.account?.balances?.length || item.account?.balanceOnly || (item.option && item.option.amountKind !== "valuation"))
    const updated = item.option?.updated ?? item.account?.sourceUpdatedAt?.at ?? null
    const stale = item.option?.stale || (item.account?.sourceUpdatedAt?.days ?? 0) >= 3

    const held: string[] = []
    if (account) {
        if (!details && !balance) held.push("この取得項目の明細・残高を確認できません")
        if (details) {
            if (statementSourceAt(account, day) !== provider) held.push("明細は別の取得元または手入力")
            else held.push(item.account?.entryAccountIds?.includes(account.id) ? "明細の取り込みあり" : "明細の取り込み待ち")
        }
        if (balance) {
            if (item.account?.retired) held.push("旧口座のため残高は使用しません")
            else if (balanceSourceAt(account, day) !== provider) held.push("残高は別の取得元または手入力")
            else if (stale) held.push("残高の更新が必要です")
            else if (item.balanceRecord && prefersBalanceRecord(account.latestRecord, item.balanceRecord)) held.push("口座側の残高記録を優先")
            else if (item.balanceRecord) held.push("残高の取得記録あり")
            else held.push("残高の取得対象 · 取得記録なし")
        }
    }

    const destinations = [
        ...(account ? [`家計簿の口座 · ${account.shortName || account.name}`] : []),
        ...item.assets.map((asset) => `投資資産 · ${asset.name}`),
        ...(unused ? [mapping?.target === "INFO_SOURCE" ? "情報源 · 家計簿の取引にしない" : "使わない"] : []),
    ]
    return { account, unused, conflict, destinations, held, stale, updated }
}

const balanceLabels = { deposit: "残高（預金）", liability: "残高（負債）", any: "残高", point: "残高" }

/** 取得元から受け取っている数値（#2239）。口座の残高がある項目は、一覧の金額を重ねて出さない */
function values(item: SourceMappingItem, pointUnit: string | null) {
    const rows: { label: string; value: string }[] = []
    const { account, option } = item
    if (account?.balances?.length) {
        for (const balance of account.balances) {
            rows.push({
                label: balanceLabels[balance.kind],
                value: balance.kind === "point" ? formatLedgerPointBalance(balance.amount, pointUnit) : formatYen(balance.amount),
            })
        }
    } else if (option) {
        const label = option.amountKind === "balance" ? "残高" : option.amountKind === "mixed" ? "合計（預金・評価額）"
            : option.crossAccount ? "評価額（全口座の合計）" : "評価額"
        rows.push({ label, value: formatYen(option.amount) })
        if (option.profit !== undefined) rows.push({ label: "評価損益", value: formatSignedYen(option.profit) })
    } else if (account?.balanceOnly && account.balanceAmount !== null) {
        rows.push({ label: "残高", value: formatYen(account.balanceAmount) })
    }
    // 2つの件数は母数が違う（直近の取得分と、取り込み済みの累計）ので別々に出す
    if (account && (account.entryCount > 0 || (account.sourceCount ?? 0) > 0)) {
        if (account.sourceCount !== undefined) rows.push({ label: "取得元の明細（直近の取得分）", value: `${account.sourceCount.toLocaleString("ja-JP")}件` })
        rows.push({ label: "取り込み済み（累計）", value: `${account.entryCount.toLocaleString("ja-JP")}件` })
    }
    return rows
}

export function SourceMappingSettings({ data }: { data: DataFetchPageData }) {
    const router = useRouter()
    const [provider, setProvider] = useState("all")
    const [filter, setFilter] = useState("all")
    const [editing, setEditing] = useState<string | null>(null)
    const [assetSettings, setAssetSettings] = useState(false)
    const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
    const accounts = data.ledger?.accounts ?? []
    const day = getCalendarDayKey(new Date())
    const groups = new Map<string, SourceMappingItem[]>()
    for (const item of data.sourceMappings) {
        const view = describe(item, accounts, day)
        if (provider !== "all" && item.source !== provider) continue
        if (filter === "unassigned" && view.destinations.length > 0) continue
        if (filter === "review" && !(view.conflict || view.stale || item.assets.some((asset) => asset.reason))) continue
        const key = `${item.source}:${item.group}`
        const group = groups.get(key)
        if (group) group.push(item)
        else groups.set(key, [item])
    }

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className="text-sm text-muted-foreground">取得項目ごとに、取れるデータと家計簿・投資資産への反映状況を確認できます。</p>
            {!data.ledger && <p role="status" className="text-sm">家計簿の設定を読み込めませんでした。</p>}
            {data.sourceError && <p role="status" className="text-sm text-muted-foreground">Zaimの最新の取得結果を読み込めませんでした。</p>}
            {data.moneyForward?.warning && <p role="status" className="text-sm text-muted-foreground">{data.moneyForward.warning}</p>}
            <div className="flex flex-wrap gap-3">
                <label className="grid gap-1 text-sm">取得元
                    <select className={inputClass} value={provider} onChange={(event) => setProvider(event.target.value)}>
                        <option value="all">すべて</option>
                        {Object.entries(sourceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                </label>
                <label className="grid gap-1 text-sm">状態
                    <select className={inputClass} value={filter} onChange={(event) => setFilter(event.target.value)}>
                        <option value="all">すべて</option>
                        <option value="review">要確認</option>
                        <option value="unassigned">未設定</option>
                    </select>
                </label>
            </div>
            {groups.size === 0 && <p className="py-4 text-sm text-muted-foreground">該当する取得項目はありません。</p>}
            {[...groups].map(([key, items]) => {
                const views = items.map((item) => describe(item, accounts, day))
                const needsReview = items.some((item, index) => views[index].conflict || views[index].stale || item.assets.some((asset) => asset.reason))
                const unassigned = views.some((view) => view.destinations.length === 0)
                const counted = items.some((item) => (item.account?.entryCount ?? 0) > 0 || (item.account?.sourceCount ?? 0) > 0)
                const entries = items.reduce((sum, item) => sum + (item.account?.entryCount ?? 0), 0)
                const open = openGroups.has(key)
                return (
                    <Collapsible key={key} open={open} className="overflow-hidden rounded-xl border bg-card" onOpenChange={(next) => {
                        setOpenGroups((current) => {
                            const opened = new Set(current)
                            if (next) opened.add(key)
                            else opened.delete(key)
                            return opened
                        })
                        // 閉じると中の編集欄も消えるので、編集中の状態も解く
                        if (!next && items.some((item) => item.key === editing)) setEditing(null)
                    }}>
                        <h2>
                            <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left">
                                <span className="min-w-0 flex-1 wrap-anywhere">
                                    <span className="block text-sm font-semibold">{sourceLabels[items[0].source]} · {items[0].group}</span>
                                    <span className="block text-xs text-muted-foreground">
                                        {items.length}項目{counted && ` · 取り込み済み 累計${entries.toLocaleString("ja-JP")}件`}
                                    </span>
                                </span>
                                {needsReview && <span className="shrink-0 rounded-full border border-amber-600 px-2 text-xs text-amber-700 dark:text-amber-400">要確認</span>}
                                {unassigned && <span className="shrink-0 rounded-full border px-2 text-xs text-muted-foreground">未設定</span>}
                                <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
                            </CollapsibleTrigger>
                        </h2>
                        <CollapsibleContent className="divide-y border-t">
                            {items.map((item, index) => {
                                const view = views[index]
                                const amounts = values(item, view.account?.pointUnit ?? null)
                                return (
                                <div key={item.key} className="p-4">
                                    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                                        <div className="min-w-0 space-y-1 wrap-anywhere">
                                            <p className="text-xs font-medium text-muted-foreground">取れているもの</p>
                                            <p className="text-sm font-semibold">{item.name}</p>
                                            {item.aliasName && item.aliasName !== item.name && <p className="text-xs">{item.aliasName}</p>}
                                            {amounts.length > 0 ? (
                                                <dl className="space-y-1 rounded-lg bg-muted px-3 py-2">
                                                    {amounts.map((row) => (
                                                        <div key={row.label} className="flex flex-wrap items-baseline justify-between gap-x-3">
                                                            <dt className="text-xs text-muted-foreground">{row.label}</dt>
                                                            <dd className="ml-auto text-base font-semibold tabular-nums">{row.value}</dd>
                                                        </div>
                                                    ))}
                                                </dl>
                                            ) : (
                                                <p className="text-sm">{data.source || data.moneyForward ? "取得を確認できません" : "取得状況が不明"}</p>
                                            )}
                                            <p className="text-xs text-muted-foreground">
                                                {view.updated ? `最終更新 ${getCalendarDayKey(new Date(view.updated))}` : "最終更新日不明"}
                                                {view.stale && " · 更新が必要"}
                                            </p>
                                            {item.account?.zaimHidden && <p className="text-xs text-muted-foreground">Zaimで非表示</p>}
                                            {item.account?.lastEntryDate && <p className="text-xs text-muted-foreground">最新の明細 {item.account.lastEntryDate}</p>}
                                        </div>
                                        <div className="min-w-0 space-y-1 wrap-anywhere">
                                            <p className="text-xs font-medium text-muted-foreground">行き先</p>
                                            <p className="text-sm font-semibold">{view.destinations.join("／") || "未設定"}</p>
                                            {view.conflict && <p className="text-sm text-amber-700 dark:text-amber-400">登録が重複しています。残す行き先を選んでください。</p>}
                                            {view.held.map((label) => <p key={label} className="text-xs text-muted-foreground">{label}</p>)}
                                            {item.assets.map((asset) => (
                                                <p key={asset.id} className="text-xs text-muted-foreground">{asset.name} · {asset.reason || "評価額を反映済み"}</p>
                                            ))}
                                            {item.overlappingAssets.length > 0 && <p className="text-xs text-muted-foreground">合計と個別行の指定が重なる資産 · {item.overlappingAssets.join("、")}</p>}
                                            {item.referenceAssets.length > 0 && <p className="text-xs text-muted-foreground">照合用の名前 · {item.referenceAssets.join("、")}</p>}
                                        </div>
                                        <Button type="button" variant="outline" size="sm" className="justify-self-start" aria-expanded={editing === item.key}
                                            disabled={assetSettings} onClick={() => setEditing(editing === item.key ? null : item.key)}>
                                            {editing === item.key ? "閉じる" : view.conflict ? "重複を解消" : view.destinations.length ? "行き先を変更" : "行き先を設定"}
                                        </Button>
                                    </div>
                                    {editing === item.key && (
                                        <DestinationForm item={item} accounts={accounts} assets={data.valuationAssets} current={view}
                                            onSaved={() => { setEditing(null); router.refresh() }} />
                                    )}
                                    {editing === item.key && view.account && item.account && (
                                        <AccountMappingControls account={view.account} row={item.account} accounts={accounts} onChanged={() => router.refresh()} />
                                    )}
                                </div>
                                )
                            })}
                        </CollapsibleContent>
                    </Collapsible>
                )
            })}
            {data.canUseZaim && (
                <section className="rounded-xl border p-3">
                    <Button variant="ghost" disabled={editing !== null} aria-expanded={assetSettings} onClick={() => setAssetSettings(!assetSettings)}>
                        投資資産ごとの取得設定
                    </Button>
                    {assetSettings && <ValuationSettings onDone={() => { setAssetSettings(false); router.refresh() }} />}
                </section>
            )}
        </div>
    )
}

function DestinationForm({ item, accounts, assets, current, onSaved }: {
    item: SourceMappingItem
    accounts: LedgerAccountView[]
    assets: Assets
    current: ReturnType<typeof describe>
    onSaved: () => void
}) {
    const [value, setValue] = useState("")
    const [saving, start] = useTransition()
    const eligibleAssets = assets.filter((asset) => asset.valuationSource === item.source)
    const point = item.account?.balances?.some((balance) => balance.kind === "point")
    const matches = matchingAccountIds(item.account?.balances ?? [], accounts)
    const candidates = accounts.filter((account) => (!point || account.kind === "POINT") && (!account.hidden || account.id === current.account?.id))
        .sort((a, b) => Number(matches.has(b.id)) - Number(matches.has(a.id)))

    return (
        <form className="mt-3 grid gap-2 border-t pt-3" onSubmit={(event) => {
            event.preventDefault()
            const [kind, id] = value.split(":")
            if (kind !== "account" && kind !== "asset" && kind !== "unused" && kind !== "unset" && kind !== "create" && kind !== "info") return
            start(async () => {
                try {
                    const destination: Parameters<typeof saveSourceMapping>[2] = kind === "account" || kind === "asset" ? { kind, id: Number(id) } : { kind }
                    const result = await saveSourceMapping(item.source, item.name, destination, item.aliasName)
                    if (!result.success) toast.error(result.error)
                    else {
                        toast.success("行き先を保存しました")
                        onSaved()
                    }
                } catch {
                    toast.error("行き先を保存できませんでした")
                }
            })
        }}>
            <label className="grid max-w-full gap-1 text-sm sm:w-80">行き先
                <select className={inputClass} value={value} disabled={saving} onChange={(event) => setValue(event.target.value)}>
                    <option value="">選択してください</option>
                    <option value="unused">使わない</option>
                    {item.account && <option value="info">情報源にする（家計簿の取引にしない）</option>}
                    {item.account && !point && guessAccount(item.name).target === "ACCOUNT" && <option value="create">家計簿に口座を作る</option>}
                    {(current.destinations.length > 0 || current.conflict) && <option value="unset">登録を解除</option>}
                    {accounts.length > 0 && <optgroup label="家計簿の口座">
                        {candidates.map((account) => (
                            <option key={account.id} value={`account:${account.id}`}>{account.shortName || account.name}{matches.has(account.id) && "（残高が一致）"}</option>
                        ))}
                    </optgroup>}
                    {eligibleAssets.length > 0 && <optgroup label="投資資産">
                        {eligibleAssets.map((asset) => <option key={asset.id} value={`asset:${asset.id}`}>{asset.name}</option>)}
                    </optgroup>}
                </select>
            </label>
            {current.destinations.length > 0 && <p className="text-xs text-muted-foreground">保存すると、この取得項目の以前の紐づけを外します。</p>}
            {item.overlappingAssets.length > 0 && <p className="text-xs text-muted-foreground">保存すると、重なる合計または個別行の指定も外します。</p>}
            <Button type="submit" size="sm" className="justify-self-start" disabled={!value || saving}>{saving ? "保存中" : "保存"}</Button>
        </form>
    )
}
