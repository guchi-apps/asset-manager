"use server"

import { getCurrentUser } from "@/lib/auth"
import { hasZaimValuationTargets, loadUsesZaimForLedger } from "@/lib/zaim-usage"
import { isZaimAllowedEmail } from "@/lib/zaim-access"
import { prisma } from "@/lib/prisma"
import { fetchZaimSnapshotFromAide, ZaimAideError, type ZaimSnapshot } from "@/lib/zaim-aide"
import { accountHoldingName, holdingRowName, resolveEntriesForSource, type ValuationSourceKey } from "@/lib/zaim-match"
import { buildTestRows, listSourceOptions } from "@/lib/valuation-test-view"
import { pickMfBalanceSources, withoutPointMappings, type MfInstitutionBalances } from "@/lib/ledger-sources/mf/balances"
import { describeMoneyForwardHealth, fetchMoneyForwardSnapshotFromAide } from "@/lib/moneyforward-aide"
import { hasMoneyForwardTargets } from "@/lib/zaim-sync"
import { describeZaimFreshness, isStaleForDay, type ZaimFreshness } from "@/lib/zaim-freshness"
import {
    getDataFetchRunDetail,
    getDataFetchRunHistory,
    getLatestDataFetchRuns,
    getLatestValuationFetchedAt,
    loadLedgerAccountNames,
    type DataFetchRunDetail,
    type DataFetchRunView,
} from "@/lib/data-fetch-log"
import { describeDataFetchJob, splitLargeDiffAlert, type LargeDiffAlertItem } from "@/lib/data-fetch-view"
import {
    getRecurringDepositMonthView,
    listRecurringDeposits,
    type RecurringDepositMonthView,
    type RecurringDepositRuleView,
} from "@/lib/recurring-deposit"
import { getCalendarDayKey } from "@/lib/valuation-day"
import type { LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"
import { getImportBatches, getLedgerPageData, getLedgerSyncStatus, getMappingOverview } from "@/app/actions/ledger"
import type { ImportBatchView } from "@/lib/ledger-sources/csv-service"
import type { LedgerAccountView, LedgerCategoryView } from "@/lib/ledger-service"
import type { MappingOverview } from "@/lib/ledger-sources/mapping-service"
import { baseAccountName, dropCoveredBaseRows, MF_PROVIDER, pickBalanceOnlyAccountNames, ZAIM_PROVIDER, markFollowingRows, hasAccountDetail, looseAccountKey } from "@/lib/ledger-sources/mapping"
import { earliestMfSwitchDate } from "@/lib/ledger-sources/routing"
import { loadMfAccountNames, type MfAccountNames } from "@/lib/ledger-sources/import-source-service"
import { aliasField, itemKey } from "@/lib/source-mapping"
import { splitAliases } from "@/lib/zaim-match"
import { buildSourceMappingItems, type SourceMappingItem } from "@/lib/data-fetch-mapping-view"
import type { LedgerSyncStatusView } from "@/lib/ledger-sources/review-service"

/**
 * 「データ取得状況」画面（Issue #269）の読み出し。**表示専用で、書き込みは一切行わない。**
 *
 * 実行結果そのものは定期実行（`scripts/zaim-sync.ts`・`scripts/fetch-index-values.ts`）が
 * 記録している。ここは記録を読むのと、取得元（AIDE）の最新の中身を見せるだけ。
 */

export interface ZaimSourceRow {
    /** `valuationAlias` にそのまま貼れる表記 */
    name: string
    amount: number
    /** Zaim側が金融機関から残高を取得した時刻。連携していない口座は null */
    lastUpdatedAt: string | null
}

export interface ZaimSourceView {
    freshness: ZaimFreshness
    balances: ZaimSourceRow[]
    holdings: ZaimSourceRow[]
}

/** 家計簿側のZaim連携（取り込み・CSV移行・対応付け）の表示に要るデータ（#1109）。Zaim操作の許可に関係なく全ユーザーが使う */
export interface DataFetchLedgerData {
    sync: LedgerSyncStatusView
    batches: ImportBatchView[]
    mapping: MappingOverview
    accounts: LedgerAccountView[]
    categories: LedgerCategoryView[]
    /** 取り込み開始日の初期値に使う、今の期間の開始日 */
    periodStart: string
}

export interface MoneyForwardSourceView {
    label: string
    /** 値が古い・まだ取れていないとき */
    warn: boolean
    warning: string | null
    /** 取得元をMEにした投資資産があるか */
    usedByAssets: boolean
    /** 取り込み元をMEにした家計簿の口座があるか */
    usedByLedger: boolean
}

export interface DataFetchPageData {
    /** 家計簿のZaim連携。家計簿のデータが読めなかった場合は null */
    ledger: DataFetchLedgerData | null
    /** ジョブごとの最新の実行。まだ動いていないジョブは含まれない */
    latestRuns: DataFetchRunDetail[]
    history: DataFetchRunView[]
    /** Zaim連携を見てよいユーザーか。取得元のデータの表示可否に使う */
    canUseZaim: boolean
    /** Zaimから取り込む投資資産・口座があるか。無ければ取り込みボタンを押せない（#2192） */
    zaimUsage: { usedByAssets: boolean; usedByLedger: boolean }
    /** 取得元（AIDE）の最新の中身。取れなかった場合は null と `sourceError` */
    source: ZaimSourceView | null
    sourceError: string | null
    /** MEの取得元の状態と、MEを使っている範囲（#2129・#2130）。Zaim連携を許可されていなければ null */
    moneyForward: MoneyForwardSourceView | null
    /** 投資資産の件数と、いま反映されない件数（#2171）。Zaim連携を許可されていなければ null */
    valuation: { total: number; notReflected: number } | null
    /** 積立の自動登録の設定（#343）。1件も無ければ画面は案内だけを出す */
    sourceMappings: SourceMappingItem[]
    valuationAssets: { id: number; name: string; valuationSource: ValuationSourceKey }[]
    recurringDeposits: RecurringDepositRuleView[]
    /** 今月の積立の状況（#696）。月の切り替えは画面からアクションで読む */
    recurringMonth: RecurringDepositMonthView | null
    /** 家計簿の口座と、対応付けたZaimの口座名。「対応付かなかった」を家計簿で管理中のものと分けるのに使う（#964） */
    ledgerAccounts: LedgerAccountNameRef[]
}

export async function getDataFetchPageData(includeSourceMappings = false): Promise<DataFetchPageData> {
    const user = await getCurrentUser()
    if (!user) {
        return {
            ledger: null,
            latestRuns: [],
            history: [],
            canUseZaim: false,
            zaimUsage: { usedByAssets: false, usedByLedger: false },
            source: null,
            sourceError: null,
            moneyForward: null,
            valuation: null,
            sourceMappings: [],
            valuationAssets: [],
            recurringDeposits: [],
            recurringMonth: null,
            ledgerAccounts: [],
        }
    }

    const canUseZaim = isZaimAllowedEmail(user.email)
    const [latestRuns, history, recurringDeposits, recurringMonth, ledgerAccounts] = await Promise.all([
        getLatestDataFetchRuns(user.id),
        getDataFetchRunHistory(user.id),
        listRecurringDeposits(user.id),
        getRecurringDepositMonthView(user.id, getCalendarDayKey(new Date()).slice(0, 7)),
        loadLedgerAccountNames(user.id),
    ])

    const [page, sync, batches, mapping] = await Promise.all([
        getLedgerPageData(0),
        getLedgerSyncStatus(),
        getImportBatches(),
        getMappingOverview(),
    ])
    const ledger: DataFetchLedgerData | null =
        page && sync && mapping
            ? {
                  sync,
                  batches,
                  mapping,
                  accounts: page.accounts,
                  categories: page.categories,
                  periodStart: page.period.start,
              }
            : null

    let source: ZaimSourceView | null = null
    let sourceError: string | null = null
    let zaimSnapshot: ZaimSnapshot | null = null
    let zaimFreshness: ZaimFreshness | null = null

    // MEの口座名は口座へ対応付けるまで取引にならないため、候補はAIDEの応答から足す（#2130）。読めなければ出さない
    if (canUseZaim && ledger) {
        try {
            const names = await loadMfAccountNames()
            ledger.mapping = withMfPoints(withMfBalances(withMfAccountNames(ledger.mapping, ledger.accounts, names), names.institutions, ledger.accounts), names.pointRows)
        } catch (error) {
            console.error("MEの口座名の読み出しに失敗しました", error)
        }
    }

    // 取得元の中身はAIDEのログイン状態に紐づくため、Zaim操作を許可したユーザーにだけ見せる。
    if (canUseZaim) {
        try {
            const { snapshot, ...freshness } = await fetchZaimSnapshotFromAide()
            zaimSnapshot = snapshot
            zaimFreshness = freshness
            if (ledger) ledger.mapping = withZaimBalances(withBalanceOnlyAccounts(ledger.mapping, ledger.accounts, snapshot.balances), snapshot.balances)
            source = {
                freshness,
                balances: snapshot.balances.map((balance) => ({
                    name: balance.name,
                    amount: balance.amount,
                    lastUpdatedAt: balance.lastUpdatedAt,
                })),
                holdings: snapshot.holdings.map((holding) => ({
                    name: `${holding.account}/${holding.name}`,
                    amount: holding.amount,
                    lastUpdatedAt: holding.lastUpdatedAt,
                })),
            }
        } catch (error) {
            // 取得元が読めなくても、記録済みの実行結果は表示できる。画面全体は落とさない。
            console.error("取得元（AIDE）の読み出しに失敗しました", error)
            sourceError =
                error instanceof ZaimAideError
                    ? `取得元から受け取れません: ${error.message}`
                    : "取得元から受け取れませんでした"
        }
    }

    // まだMEを使っていなくても、設定への案内を出すために状態を読む
    let moneyForward: MoneyForwardSourceView | null = null
    let valuation: DataFetchPageData["valuation"] = null
    const day = getCalendarDayKey(new Date())
    const balanceRecords = includeSourceMappings && canUseZaim ? await prisma.ledgerFetchedBalance.findMany({
        where: { userId: user.id }, select: { accountId: true, provider: true, sourceName: true, amount: true, sourceUpdatedAt: true },
    }) : []
    let sourceMappings = includeSourceMappings && !canUseZaim ? buildSourceMappingItems(ledger?.mapping.accounts ?? [], [], [], [], day) : []
    let valuationAssets: DataFetchPageData["valuationAssets"] = []
    if (canUseZaim) {
        const [{ snapshot, freshness, ...state }, usedByAssets] = await Promise.all([loadMoneyForwardState(), hasMoneyForwardTargets(user.id)])
        moneyForward = { ...state, usedByAssets, usedByLedger: earliestMfSwitchDate(ledger?.accounts ?? []) !== null }
        const summary = await summarizeValuation(user.id, {
            ZAIM: zaimSnapshot && zaimFreshness ? { snapshot: zaimSnapshot, freshness: zaimFreshness } : null,
            MONEYFORWARD: snapshot && freshness ? { snapshot, freshness } : null,
        })
        valuation = { total: summary.total, notReflected: summary.notReflected }
        if (includeSourceMappings) {
            valuationAssets = summary.targets.map(({ id, name, valuationSource }) => ({ id, name, valuationSource }))
            const options = (["ZAIM", "MONEYFORWARD"] as const).flatMap((source) => {
                const fetched = source === "ZAIM" ? zaimSnapshot : snapshot
                if (!fetched) return []
                const timestamps = new Map(fetched.balances.map((balance) => [balance.name, balance.lastUpdatedAt]))
                for (const holding of fetched.holdings) {
                    timestamps.set(holdingRowName(holding), holding.lastUpdatedAt)
                    const name = accountHoldingName(holding)
                    const previous = timestamps.get(name) ?? null
                    timestamps.set(name, !previous || (holding.lastUpdatedAt && holding.lastUpdatedAt < previous) ? holding.lastUpdatedAt : previous)
                }
                const configured = new Set(summary.targets.flatMap((asset) => splitAliases(asset[aliasField(source)]).map((name) => itemKey(source, name))))
                const indexed = fetched.holdings.filter((holding) => holding.occurrenceCount === 1 && configured.has(itemKey(source, holdingRowName(holding))))
                    .map((holding) => ({ name: holdingRowName(holding), holdingName: holding.name }))
                return [...listSourceOptions(fetched), ...indexed].map((option) => {
                    const updated = timestamps.get(option.name) ?? null
                    return {
                        source, name: option.name, holding: option.holdingName !== undefined, updated,
                        stale: isStaleForDay(updated, day),
                    }
                })
            })
            sourceMappings = buildSourceMappingItems(ledger?.mapping.accounts ?? [], options, summary.targets, summary.matches, day, latestRuns, balanceRecords)
        }
    }

    const zaimUsage = canUseZaim
        ? { usedByAssets: await hasZaimValuationTargets(user.id), usedByLedger: await loadUsesZaimForLedger(user.id) }
        : { usedByAssets: false, usedByLedger: false }

    return { valuation, valuationAssets, sourceMappings, moneyForward, ledger, latestRuns, history, canUseZaim, zaimUsage, source, sourceError, recurringDeposits, recurringMonth, ledgerAccounts }
}

/** 投資資産の件数と、いま反映されず対応できる件数（連携トップの「対応が必要」に出す。#2171） */
async function summarizeValuation(
    userId: string,
    sources: Record<ValuationSourceKey, { snapshot: ZaimSnapshot; freshness: { empty: boolean } } | null>
) {
    const categories = await prisma.category.findMany({
        where: { userId },
        select: { id: true, name: true, valuationOrder: true, isValuationTarget: true, valuationSource: true, valuationAlias: true, moneyForwardAlias: true },
        orderBy: [{ valuationOrder: "asc" }, { id: "asc" }],
    })
    const targets = categories.filter((c) => c.isValuationTarget)
    const resolve = (source: ValuationSourceKey) => {
        const fetched = sources[source]
        if (!fetched) return { success: false as const, error: "" }
        return { success: true as const, freshness: fetched.freshness, ...resolveEntriesForSource(targets, fetched.snapshot, source) }
    }
    const results = { ZAIM: resolve("ZAIM"), MONEYFORWARD: resolve("MONEYFORWARD") }
    const rows = buildTestRows(targets, results)
    const matches = [
        ...rows.reflected.map((row) => ({ id: row.id, names: row.entry.sources, reason: null })),
        ...rows.notReflected.map((row) => ({ id: row.id, names: [], reason: row.reason })),
    ]
    return { targets, matches, total: targets.length, notReflected: rows.notReflected.filter((row) => row.actionable).length }
}

/** 口座名の対応に、Zaimの残高一覧の残高を付ける（#2171） */
function withZaimBalances(mapping: MappingOverview, balances: readonly { name: string; amount: number }[]): MappingOverview {
    const byName = new Map(balances.map((b) => [looseAccountKey(b.name), b.amount] as const))
    for (const b of balances) byName.set(b.name.trim(), b.amount)
    return {
        ...mapping,
        accounts: mapping.accounts.map((a) => {
            if (a.provider !== ZAIM_PROVIDER) return a
            const amount = byName.get(a.externalName.trim()) ?? byName.get(looseAccountKey(a.externalName))
            return amount === undefined ? a : { ...a, balances: [{ kind: "any" as const, amount }] }
        }),
    }
}

/**
 * 口座名の対応に、MEの残高を預金と負債を分けて付ける（#2171）。内訳を別の口座へ対応付けた金融機関は、
 * 残高合わせと同じく合計を使わない（`pickMfBalanceSources`）
 */
function withMfBalances(mapping: MappingOverview, institutions: MfInstitutionBalances | null, ledgerAccounts: readonly LedgerAccountView[]): MappingOverview {
    if (!institutions) return mapping
    const mappings = withoutPointMappings(
        mapping.accounts.filter((a) => a.provider === MF_PROVIDER && a.target === "ACCOUNT"),
        new Set(ledgerAccounts.filter((a) => a.kind === "POINT").map((a) => a.id)),
        institutions
    )
    const { deposits, depositRows, liabilities, liabilityRows } = institutions
    const sides = [
        { kind: "deposit" as const, rows: depositRows, totals: pickMfBalanceSources(deposits, depositRows, mappings, { otherRows: liabilityRows }) },
        { kind: "liability" as const, rows: liabilityRows, totals: pickMfBalanceSources(liabilities, liabilityRows, mappings, { otherRows: depositRows }) },
    ]
    return {
        ...mapping,
        accounts: mapping.accounts.map((a) => {
            if (a.provider !== MF_PROVIDER) return a
            const balances = sides.flatMap(({ kind, rows, totals }) => {
                const found = (hasAccountDetail(a.provider, a.externalName) ? rows : totals).find((b) => b.name === a.externalName)
                return found ? [{ kind, amount: found.amount }] : []
            })
            return balances.length > 0 ? { ...a, balances } : a
        }),
    }
}

/**
 * 口座名の対応に、MEのポイント・マイルの行を足す（#2195）。ポイントの口座へ対応付けると、残高の取得元をMEにしたときに使う。
 * 預金・負債の内訳と違い、連携先（カードなど）の対応には従わない（`markFollowingRows` の後に足す）
 */
function withMfPoints(mapping: MappingOverview, pointRows: ReadonlyMap<string, number>): MappingOverview {
    const rest = new Map(pointRows)
    const accounts = mapping.accounts.map((a) => {
        const amount = a.provider === MF_PROVIDER && !a.balances?.length ? rest.get(a.externalName) : undefined
        if (a.provider === MF_PROVIDER) rest.delete(a.externalName)
        if (amount === undefined) return a
        return { ...a, balanceOnly: a.entryCount === 0 && a.sourceCount === undefined, followsBase: undefined, balances: [{ kind: "point" as const, amount }] }
    })
    for (const [externalName, amount] of rest) {
        accounts.push({
            provider: MF_PROVIDER,
            externalName,
            entryCount: 0,
            target: null,
            accountId: null,
            retired: false,
            zaimHidden: false,
            lastEntryDate: null,
            balanceOnly: true,
            balanceAmount: null,
            balances: [{ kind: "point" as const, amount }],
        })
    }
    return { ...mapping, accounts }
}

/** MEの取得元の状態を一行にする。読めなくても画面は開けるようにする */
async function loadMoneyForwardState(): Promise<
    Pick<MoneyForwardSourceView, "label" | "warn" | "warning"> & { snapshot: ZaimSnapshot | null; freshness: { empty: boolean } | null }
> {
    try {
        const snapshot = await fetchMoneyForwardSnapshotFromAide()
        const { label, warn } = describeZaimFreshness(snapshot, "ME")
        return {
            snapshot: snapshot.snapshot,
            freshness: { empty: snapshot.empty },
            label: label.replace(/^ME取得:/, "MEの最新の値:"),
            warn,
            warning: describeMoneyForwardHealth(snapshot),
        }
    } catch (error) {
        console.error("取得元（AIDE・ME）の読み出しに失敗しました", error)
        return {
            snapshot: null,
            freshness: null,
            label: "MEの最新の値: 取得できません",
            warn: true,
            warning:
                error instanceof ZaimAideError
                    ? `取得元から受け取れません: ${error.message}`
                    : "取得元から受け取れませんでした",
        }
    }
}

/** 口座名の対応に、MEの明細・残高に出てくる口座名と明細の件数を足す（#2130）。残高の内訳の行は「残高のみ」にする（#2140） */
function withMfAccountNames(
    mapping: MappingOverview,
    ledgerAccounts: readonly LedgerAccountView[],
    { counts, balanceRows, updatedAt }: MfAccountNames
): MappingOverview {
    const rest = new Map(counts)
    const restBalances = new Map([...balanceRows].filter(([name]) => !counts.has(name)))
    const accounts = mapping.accounts.map((a) => {
        const balance = a.provider === MF_PROVIDER && a.entryCount === 0 ? restBalances.get(a.externalName) : undefined
        if (balance !== undefined) {
            restBalances.delete(a.externalName)
            return { ...a, balanceOnly: true, balanceAmount: balance }
        }
        if (a.provider === MF_PROVIDER) restBalances.delete(a.externalName)
        if (a.provider !== MF_PROVIDER || !rest.has(a.externalName)) return a
        const sourceCount = rest.get(a.externalName)
        rest.delete(a.externalName)
        return { ...a, sourceCount }
    })
    for (const [externalName, sourceCount] of rest) {
        accounts.push({
            provider: MF_PROVIDER,
            externalName,
            sourceCount,
            entryCount: 0,
            target: null,
            accountId: null,
            retired: false,
            zaimHidden: false,
            lastEntryDate: null,
            balanceOnly: false,
            balanceAmount: null,
        })
    }
    for (const [externalName, balanceAmount] of restBalances) {
        accounts.push({
            provider: MF_PROVIDER,
            externalName,
            entryCount: 0,
            target: null,
            accountId: null,
            retired: false,
            zaimHidden: false,
            lastEntryDate: null,
            balanceOnly: true,
            balanceAmount,
        })
    }
    const now = Date.now()
    const withUpdatedAt = dropCoveredBaseRows(accounts).map((a) => {
        const at = a.provider === MF_PROVIDER ? updatedAt.get(baseAccountName(a.externalName)) : undefined
        const elapsed = at ? now - Date.parse(at) : NaN
        return at && !Number.isNaN(elapsed) ? { ...a, sourceUpdatedAt: { at, days: Math.max(0, Math.floor(elapsed / 86_400_000)) } } : a
    })
    return { ...mapping, accounts: markFollowingRows(withUpdatedAt, balanceRows.keys(), new Set(ledgerAccounts.filter((a) => a.kind === "SECURITIES").map((a) => a.id))) }
}

/**
 * 口座名の対応に、Zaimの残高だけがある口座名（確定拠出年金など、取引が無い口座）を「残高のみ」として足す（Issue #1132）。
 * AIDEの残高はZaim操作を許可したユーザーにしか読ませないため、呼び出し側が `canUseZaim` の中で読んだ値だけを渡す。
 */
function withBalanceOnlyAccounts(
    mapping: MappingOverview,
    accounts: readonly LedgerAccountView[],
    balances: readonly { name: string; amount: number }[]
): MappingOverview {
    const known = mapping.accounts.filter((a) => a.provider === ZAIM_PROVIDER).map((a) => a.externalName)
    const extra = pickBalanceOnlyAccountNames(
        known,
        accounts.map((a) => a.name),
        balances
    ).map((b) => ({
        provider: ZAIM_PROVIDER,
        externalName: b.name,
        entryCount: 0,
        target: null,
        accountId: null,
        retired: false,
        zaimHidden: false,
        lastEntryDate: null,
        balanceOnly: true,
        balanceAmount: b.amount,
    }))
    return extra.length === 0 ? mapping : { ...mapping, accounts: [...mapping.accounts, ...extra] }
}

/** 履歴から1件を開いたときの明細。他人の実行は返らない。 */
export async function getDataFetchRunDetailAction(
    runId: number
): Promise<DataFetchRunDetail | null> {
    const user = await getCurrentUser()
    if (!user) return null
    return getDataFetchRunDetail(user.id, runId)
}

export interface DataFetchAlert {
    /** 失敗したジョブの表示名。1件でもあれば赤い「エラー」で出す */
    failedJobs: string[]
    /** 一部だけ反映されなかったジョブの表示名（Issue #1093）。エラーではないので黄色の案内で出す */
    partialJobs: string[]
    /** 直近から大きく乖離して反映せず、まだ判断していない項目（#1767） */
    largeDiffs: LargeDiffAlertItem[]
}

/** ホームの「取得 ○時間前」に出す、評価額を最後に取得できた時刻（ISO8601）。記録が無ければ null（#1283） */
export async function getValuationFetchedAt(): Promise<string | null> {
    const user = await getCurrentUser()
    if (!user) return null
    const at = await getLatestValuationFetchedAt(user.id)
    return at ? at.toISOString() : null
}

/**
 * ホームに出す「データ取得エラー」案内の元（Issue #692）。
 * ジョブごとの最新の実行が失敗・一部未反映のときだけ返し、正常なら null。
 * 画面で片付けた見送りは件数から除かれているため、判断が済めば消える（#1767）。
 * 見送り（SKIPPED）は連携元が更新されていないだけなので異常に数えない。
 */
export async function getDataFetchAlert(): Promise<DataFetchAlert | null> {
    const user = await getCurrentUser()
    if (!user) return null

    const runs = await getLatestDataFetchRuns(user.id)
    const split = runs.map((run) => ({ run, ...splitLargeDiffAlert(run) }))
    const jobsWith = (status: "FAILED" | "PARTIAL") =>
        split
            .filter(({ run, hasOtherIssues }) => run.status === status && hasOtherIssues)
            .map(({ run }) => describeDataFetchJob(run.job))
    const failedJobs = jobsWith("FAILED")
    const partialJobs = jobsWith("PARTIAL")
    const largeDiffs = split.flatMap((entry) => entry.largeDiffs)

    return failedJobs.length + partialJobs.length + largeDiffs.length > 0
        ? { failedJobs, partialJobs, largeDiffs }
        : null
}
