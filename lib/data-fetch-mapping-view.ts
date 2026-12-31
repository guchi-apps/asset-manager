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
import { accountHoldingName, holdingRowName, OCCURRENCE_PREFIX, toMatchKey, type ValuationSourceKey } from "@/lib/zaim-match"
import type { ZaimHolding, ZaimSnapshot } from "@/lib/zaim-aide"
import { listSourceOptions } from "@/lib/valuation-test-view"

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

/** 取得元の金額の種類（#2239）。`mixed` はMEの預金と銘柄を足した金融機関の合計 */
export type SourceAmountKind = "balance" | "valuation" | "mixed"

export interface SourceMappingOption {
    source: ValuationSourceKey
    name: string
    /** 画面でまとめる口座名 */
    group: string
    amount: number
    amountKind: SourceAmountKind
    /** 評価損益。全部の行にあるときだけ */
    profit?: number
    /** 銘柄名だけの指定（口座をまたいだ合計） */
    crossAccount?: boolean
    updated: string | null
    stale: boolean
}

export const NO_ACCOUNT_GROUP = "口座指定なし"

/**
 * 取得結果を、画面の取得項目の元になる一覧にする（#2239）。`aliases` は投資資産の名前欄の指定。
 * 行番号の指定と銘柄名だけの指定は、指定があるものだけを足す
 */
export function buildSourceOptions(
    source: ValuationSourceKey,
    snapshot: Pick<ZaimSnapshot, "balances" | "holdings">,
    aliases: readonly string[],
    day: string,
): SourceMappingOption[] {
    const timestamps = new Map(snapshot.balances.map((balance) => [balance.name, balance.lastUpdatedAt]))
    const older = (left: string | null, right: string | null) => !left || (right && right < left) ? right : left
    for (const holding of snapshot.holdings) {
        timestamps.set(holdingRowName(holding), holding.lastUpdatedAt)
        const name = accountHoldingName(holding)
        timestamps.set(name, older(timestamps.get(name) ?? null, holding.lastUpdatedAt))
    }
    const describe = (rows: readonly ZaimHolding[]) => {
        const cash = rows.filter((row) => row.cash).length
        const amountKind: SourceAmountKind = rows.length > 0 && cash === 0 ? "valuation" : cash === rows.length ? "balance" : "mixed"
        const profits = rows.flatMap((row) => typeof row.profit === "number" ? [row.profit] : [])
        const profit = amountKind === "valuation" && profits.length === rows.length ? profits.reduce((sum, value) => sum + value, 0) : undefined
        return { amountKind, ...(profit !== undefined && { profit }) }
    }
    const option = (name: string, group: string, amount: number, updated: string | null) =>
        ({ source, name, group, amount, updated, stale: isStaleForDay(updated, day) })
    const byName = new Map(snapshot.holdings.map((holding) => [holdingRowName(holding), holding]))

    const options: SourceMappingOption[] = listSourceOptions(snapshot).map((listed) => {
        const base = option(listed.name, "", listed.amount, timestamps.get(listed.name) ?? null)
        if (listed.holdingName === undefined) {
            // Zaimの残高は口座の合計。MEの合計は預金・負債と銘柄を足した値
            const rows = source === "ZAIM" ? [] : snapshot.holdings.filter((holding) => toMatchKey(holding.account) === toMatchKey(listed.name))
            return { ...base, group: listed.name, ...(rows.length > 0 ? describe(rows) : { amountKind: "balance" as const }) }
        }
        const single = listed.row === undefined ? undefined : byName.get(listed.name)
        const rows = single ? [single] : snapshot.holdings.filter((holding) => toMatchKey(accountHoldingName(holding)) === toMatchKey(listed.title))
        return { ...base, group: rows[0]?.account ?? listed.title, ...describe(rows) }
    })

    const known = new Set(options.map((item) => itemKey(source, item.name)))
    const configured = new Map(aliases.map((alias) => [itemKey(source, alias), alias]))
    for (const [key, alias] of configured) {
        if (known.has(key)) continue
        // 1行しかない銘柄にも行番号の指定（`#1`）はできる
        const indexed = snapshot.holdings.find((holding) => itemKey(source, `${accountHoldingName(holding)}${OCCURRENCE_PREFIX}${holding.occurrence}`) === key)
        if (indexed) {
            options.push({ ...option(alias, indexed.account, indexed.amount, indexed.lastUpdatedAt), ...describe([indexed]) })
            continue
        }
        // 照合（`lib/zaim-match.ts`）と同じく、口座名付きで一致しなければ銘柄名だけで一致する行を使う
        const rows = snapshot.holdings.filter((holding) => toMatchKey(holding.name) === toMatchKey(alias))
        if (rows.length === 0) continue
        const updated = rows.reduce<string | null>((value, row) => older(value, row.lastUpdatedAt), null)
        options.push({
            ...option(alias, NO_ACCOUNT_GROUP, rows.reduce((sum, row) => sum + row.amount, 0), updated),
            ...describe(rows),
            crossAccount: true,
        })
    }
    return options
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
        const group = source === "MONEYFORWARD" ? baseAccountName(account.externalName) : account.externalName
        const row = find(source, account.externalName, group)
        if (!row.account || account.target !== null) row.account = account
    }
    for (const option of options) {
        const row = find(option.source, option.name, option.group)
        row.option = option
        row.aliasName = option.name
    }
    const matchesById = new Map(matches.map((match) => [match.id, match]))
    for (const asset of assets) {
        for (const source of ["ZAIM", "MONEYFORWARD"] as const) {
            const match = matchesById.get(asset.id)
            for (const name of aliasParts(asset[aliasField(source)])) {
                const row = find(source, name, name.split("/")[0])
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
