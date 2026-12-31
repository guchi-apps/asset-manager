/**
 * データ連携の「口座の対応」「カテゴリの対応」の振り分けと、取得した残高と家計簿の口座の一致（Issue #2171）。
 * **純粋関数だけを置く**（クライアントコンポーネントから読む）。
 */

import { baseAccountName, MF_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { resolveSkippedReasonKey, describeDataFetchReason } from "@/lib/data-fetch-view"
import type { DataFetchRunDetail } from "@/lib/data-fetch-log"
import type { AccountNameView } from "@/lib/ledger-sources/mapping-service"
import { aliasField, aliasParts, itemKey, overlapsSourceItem, valuationSource, type SourceAsset } from "@/lib/source-mapping"
import { isStaleForDay } from "@/lib/zaim-freshness"
import type { ValuationSourceKey } from "@/lib/zaim-match"

/** 取り込み元から取得した残高1つ。MEは預金と負債を分けて持つ（同じ金融機関名が両方に出るため） */
export interface RowBalance {
    /** `point` はポイント・マイルの数量（円ではない。#2195） */
    kind: "any" | "deposit" | "liability" | "point"
    amount: number
}

export type AccountTab = "attention" | "done" | "empty"

export interface AccountTabRow {
    target: "ACCOUNT" | "INFO_SOURCE" | "UNUSED" | null
    accountId: number | null
    entryCount: number
    sourceCount?: number
    balances?: readonly unknown[]
    followsBase?: unknown
}

/** 要対応（未対応）・対応済み・明細なし（未対応で、明細も残高も無い連携先。#2155）に分ける。バッジとタブはこの1つで数える */
export function accountRowTab(row: AccountTabRow, accountIds: ReadonlySet<number>): AccountTab {
    if (row.followsBase || row.target === "INFO_SOURCE" || row.target === "UNUSED") return "done"
    if (row.target === "ACCOUNT" && row.accountId !== null && accountIds.has(row.accountId)) return "done"
    return row.entryCount === 0 && row.sourceCount === 0 && !row.balances?.length ? "empty" : "attention"
}

export interface MatchableAccount {
    id: number
    kind: string
    purpose: string | null
    hidden: boolean
    balance: number
}

function isDebtAccount(account: MatchableAccount): boolean {
    return account.kind === "CARD" || account.purpose === "CREDIT_CARD" || account.purpose === "DEBT"
}

/** 取得した残高と金額が一致する口座。0円はどの口座にも当たるので一致にしない */
export function matchingAccountIds(balances: readonly RowBalance[], accounts: readonly MatchableAccount[]): Set<number> {
    const ids = new Set<number>()
    for (const account of accounts) {
        if (account.hidden) continue
        const debt = isDebtAccount(account)
        const hit = balances.some((b) => {
            if (b.amount === 0) return false
            if (b.kind === "point") return account.kind === "POINT" && b.amount === account.balance
            if (b.kind === "any") return b.amount === account.balance
            // MEの負債は符号を持たない形で届いても比べられるようにする
            if (b.kind === "liability") return debt && account.balance <= 0 && Math.abs(b.amount) === -account.balance
            return !debt && b.amount === account.balance
        })
        if (hit) ids.add(account.id)
    }
    return ids
}

export interface SourceMappingOption {
    source: ValuationSourceKey
    name: string
    holding: boolean
    updated: string | null
    stale: boolean
}

export interface SourceMappingItem {
    key: string
    source: ValuationSourceKey
    name: string
    aliasName?: string
    group: string
    account?: AccountNameView
    option?: SourceMappingOption
    assets: { id: number; name: string; reason: string | null }[]
    referenceAssets: string[]
    overlappingAssets: string[]
    balanceRecord?: { accountId: number; amount: number; lastUpdatedAt: string | null }
}

export function buildSourceMappingItems(
    accounts: readonly AccountNameView[],
    options: readonly SourceMappingOption[],
    assets: readonly SourceAsset[],
    matches: readonly { id: number; names: string[]; reason: string | null }[],
    day: string,
    runs: readonly DataFetchRunDetail[] = [],
    balanceRecords: readonly { accountId: number; provider: string; sourceName: string; amount: number; sourceUpdatedAt: Date | null }[] = [],
): SourceMappingItem[] {
    const rows = new Map<string, SourceMappingItem>()
    const find = (source: ValuationSourceKey, name: string, group: string) => {
        const key = itemKey(source, name)
        const existing = rows.get(key)
        if (existing) return existing
        const row: SourceMappingItem = { key, source, name, group, assets: [], referenceAssets: [], overlappingAssets: [] }
        rows.set(key, row)
        return row
    }
    for (const account of accounts) {
        if (account.provider !== MF_PROVIDER && account.provider !== ZAIM_PROVIDER) continue
        const source = valuationSource(account.provider)
        const group = source === "MONEYFORWARD" ? baseAccountName(account.externalName) : "Zaim"
        const row = find(source, account.externalName, group)
        if (!row.account || account.target !== null) row.account = account
    }
    for (const option of options) {
        const group = option.source === "ZAIM" ? "Zaim" : option.name.split("/")[0]
        const row = find(option.source, option.name, group)
        row.option = option
        row.aliasName = option.name
    }
    const matchesById = new Map(matches.map((match) => [match.id, match]))
    for (const asset of assets) {
        for (const source of ["ZAIM", "MONEYFORWARD"] as const) {
            const match = matchesById.get(asset.id)
            for (const name of aliasParts(asset[aliasField(source)])) {
                const row = find(source, name, source === "ZAIM" ? "Zaim" : name.split("/")[0])
                row.aliasName ??= name
                if (asset.valuationSource !== source) {
                    row.referenceAssets.push(asset.name)
                    continue
                }
                const reflected = match?.names.some((actual) => itemKey(source, actual) === row.key)
                const job = source === "ZAIM" ? "ZAIM_VALUATION" : "MF_VALUATION"
                const recorded = runs.find((run) => run.job === job)?.items.find((item) =>
                    item.categoryId === asset.id && (item.source?.split(" + ").some((actual) => itemKey(source, actual) === row.key) || (!item.source && match?.names.length === 1))
                )
                const recordReason = recorded ? resolveSkippedReasonKey(recorded) : null
                const reason = reflected
                    ? row.option?.updated && isStaleForDay(row.option.updated, day) ? "評価額の更新が必要です"
                        : recorded?.outcome === "REFLECTED" || recordReason === "alreadyRecorded" ? null
                        : recordReason ? describeDataFetchReason(recordReason, recorded?.detail, source === "ZAIM" ? "Zaim" : "ME").advice
                        : "反映できる取得項目です。取り込み結果はまだ確認できません"
                    : match?.reason ?? (row.option ? "この指定の評価額は反映対象になっていません" : "取得元でこの名前を確認できません")
                if (!row.assets.some((other) => other.id === asset.id)) row.assets.push({ id: asset.id, name: asset.name, reason })
            }
        }
    }
    for (const record of balanceRecords) {
        const row = rows.get(itemKey(valuationSource(record.provider), record.sourceName))
        if (!row || (row.account?.followsBase?.accountId ?? row.account?.accountId) !== record.accountId) continue
        row.balanceRecord = { accountId: record.accountId, amount: record.amount, lastUpdatedAt: record.sourceUpdatedAt?.toISOString() ?? null }
    }
    const valuedRows = [...rows.values()].filter((row) => row.assets.length > 0)
    for (const row of rows.values()) {
        row.overlappingAssets = [...new Set(valuedRows
            .filter((other) => row.key !== other.key && overlapsSourceItem(row.key, other.key))
            .flatMap((other) => other.assets.map((asset) => asset.name)))]
    }
    return [...rows.values()].sort((a, b) => a.source.localeCompare(b.source) || a.group.localeCompare(b.group, "ja") || a.name.localeCompare(b.name, "ja", { numeric: true }))
}
