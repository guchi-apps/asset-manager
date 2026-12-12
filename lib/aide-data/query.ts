/**
 * 取得の本文の検証と、情報ごとの組み立て（Issue #1968）。DBに触らず、読み出しは `AideData` で受け取る。
 * **行の列をそのまま返さない。** 返すキーは目録の `fields` に並べたものだけを、ここで1つずつ書き出す。
 */

import { ACCOUNT_PURPOSE_LABELS, type AccountPurpose } from "@/lib/account-purpose"
import { ASSET_AXIS_NAME, OVERALL_ROW_NAME, SOURCES, type CatalogParam, type SourceName } from "@/lib/aide-data/catalog"
import { categoryKind } from "@/lib/asset-breakdown"
import { buildInvestmentsSummary, type FinanceAccountsSummary } from "@/lib/finance-summary"
import type { FixedTagGroupKey } from "@/lib/fixed-tag-groups"
import { buildAllocationRows, findEffectiveTagOptionId, type AllocationTargetRecord, type RebalanceAxis } from "@/lib/rebalance"
import { getCalendarDayKey } from "@/lib/valuation-day"
import type { Category, HistoryPoint } from "@/types/asset"

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 50

type SnapshotCategory = Category & { costBasis: number; lastUpdated?: Date | string }

/** 読み出し口。情報ごとに必要なものだけを読む（`repository.ts`） */
export type AideData = {
    snapshot: () => Promise<{ categories: SnapshotCategory[]; investmentHistoryPoints: HistoryPoint[] }>
    accounts: () => Promise<FinanceAccountsSummary>
    tagGroups: () => Promise<{ id: number; key: FixedTagGroupKey; name: string; options: { id: number; name: string }[] }[]>
    targets: () => Promise<AllocationTargetRecord[]>
    deposits: () => Promise<{
        rules: { categoryId: number; amount: number; expectedDay: number; enabled: boolean }[]
        /** 対象月の新しい順 */
        months: { categoryId: number; month: string; status: string }[]
    }>
    /** 非表示を除く指数。`values` は新しい順 */
    indices: () => Promise<{ name: string; symbol: string; values: { value: number; recordedAt: Date }[] }[]>
}

type Params = {
    name?: string
    purpose?: string
    enabled?: boolean
    axis?: string
    from?: string
    to?: string
}

export type QueryRequest = { source: SourceName; params: Params; limit: number }

export type ParsedQuery = { ok: true; request: QueryRequest } | { ok: false; status: 400 | 404; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function matchesType(value: unknown, type: CatalogParam["type"]): boolean {
    if (type === "boolean") return typeof value === "boolean"
    if (type === "number") return typeof value === "number" && Number.isFinite(value)
    if (typeof value !== "string") return false
    return type === "date" ? /^\d{4}-\d{2}-\d{2}$/.test(value) : true
}

/** 取得の本文を目録と照らす。AIDE 側でも確かめているが、こちらでも受け付けない。 */
export function parseQuery(body: unknown): ParsedQuery {
    const bad = (error: string): ParsedQuery => ({ ok: false, status: 400, error })

    if (!isRecord(body) || typeof body.source !== "string") return bad("source を指定してください")

    const source = SOURCES.find((candidate) => candidate.name === body.source)
    if (!source) return { ok: false, status: 404, error: "目録に無い情報です" }

    const params = body.params ?? {}
    if (!isRecord(params)) return bad("params はオブジェクトで指定してください")

    const known: readonly CatalogParam[] = source.params
    for (const [key, value] of Object.entries(params)) {
        const param = known.find((candidate) => candidate.name === key)
        if (!param) return bad("目録に無い条件があります")
        if (!matchesType(value, param.type)) return bad(`条件 ${key} の型が違います`)
        if (param.enum && !param.enum.includes(value as string)) return bad(`条件 ${key} の値が違います`)
    }

    const limit = body.limit ?? DEFAULT_LIMIT
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        return bad(`limit は1〜${MAX_LIMIT}で指定してください`)
    }

    return { ok: true, request: { source: source.name, params: params as Params, limit } }
}

type Item = Record<string, unknown>

function includesText(value: string, part: string | undefined): boolean {
    return part === undefined || value.toLowerCase().includes(part.trim().toLowerCase())
}

function round1(value: number): number {
    return Math.round(value * 10) / 10
}

function roundOrNull(value: number | null): number | null {
    return value == null ? null : Math.round(value)
}

async function investmentPerformanceItems(data: AideData): Promise<Item[]> {
    const { categories, investmentHistoryPoints } = await data.snapshot()
    const summary = buildInvestmentsSummary(categories, investmentHistoryPoints)
    if (summary.asOf === null && summary.categories.length === 0) return []

    const overall: Item = {
        name: OVERALL_ROW_NAME,
        asOf: summary.asOf,
        valueJpy: summary.totalValueJpy,
        sharePercent: null,
        costJpy: summary.totalCostJpy,
        profitJpy: summary.profitJpy,
        profitRatePercent: summary.profitRatePercent,
        changeSincePreviousJpy: summary.changes.sincePreviousRecordJpy,
        change7DaysJpy: summary.changes.sevenDaysJpy,
        change30DaysJpy: summary.changes.thirtyDaysJpy,
    }
    return [
        overall,
        ...summary.categories.map((c) => ({
            name: c.name,
            asOf: summary.asOf,
            valueJpy: c.valueJpy,
            sharePercent: c.sharePercent,
            costJpy: null,
            profitJpy: null,
            profitRatePercent: null,
            changeSincePreviousJpy: c.changes.sincePreviousRecordJpy,
            change7DaysJpy: c.changes.sevenDaysJpy,
            change30DaysJpy: c.changes.thirtyDaysJpy,
        })),
    ]
}

async function assetItems(data: AideData, params: Params): Promise<Item[]> {
    const [{ categories }, tagGroups] = await Promise.all([data.snapshot(), data.tagGroups()])
    const byId = new Map(categories.map((c) => [c.id, c]))

    const tagName = (category: SnapshotCategory, key: FixedTagGroupKey): string | null => {
        const group = tagGroups.find((g) => g.key === key)
        if (!group) return null
        const optionId = findEffectiveTagOptionId(category, byId, group.id)
        return group.options.find((o) => o.id === optionId)?.name ?? null
    }

    return categories
        .map((c) => {
            const purpose: AccountPurpose = c.purpose ?? "INVESTMENT"
            const liability = categoryKind(c) === "liability"
            const value = Math.round(Number(c.currentValue) || 0)
            // 取得原価の数え方は内訳の合計（`computeAssetBreakdown`）と同じ。現金は評価額を原価にする
            const cost = liability ? null : c.isCash || categoryKind(c) === "cash" ? value : Math.round(Number(c.costBasis) || 0)
            const profit = cost === null ? null : value - cost
            return {
                name: c.name,
                parentName: c.parentId != null ? (byId.get(c.parentId)?.name ?? null) : null,
                purpose: ACCOUNT_PURPOSE_LABELS[purpose],
                valueJpy: value,
                costJpy: cost,
                profitJpy: profit,
                profitRatePercent: profit !== null && cost !== null && cost > 0 ? round1((profit / cost) * 100) : null,
                recordedOn: c.lastUpdated ? getCalendarDayKey(new Date(c.lastUpdated)) : null,
                assetClass: tagName(c, "ASSET_CLASS"),
                investmentAccount: tagName(c, "ACCOUNT"),
                nisa: tagName(c, "NISA"),
                dc: tagName(c, "DC"),
                hidden: c.hidden === true,
            }
        })
        .filter((item) => includesText(item.name, params.name) && (params.purpose === undefined || item.purpose === params.purpose))
}

async function accountItems(data: AideData, params: Params): Promise<Item[]> {
    const summary = await data.accounts()
    const yen = summary.accounts.map((a) => ({
        name: a.name,
        groupName: a.groupName,
        purpose: a.purposeLabel,
        amountJpy: a.amountJpy,
        points: null,
        valuationRecordedOn: a.valuationRecordedOn,
    }))
    const points = summary.pointAccounts.map((a) => ({
        name: a.name,
        groupName: a.groupName,
        purpose: null,
        amountJpy: null,
        points: a.points,
        valuationRecordedOn: null,
    }))
    return [...yen, ...points].filter(
        (item) => includesText(item.name, params.name) && (params.purpose === undefined || item.purpose === params.purpose)
    )
}

const DEPOSIT_STATUS_LABELS: Record<string, string> = {
    REGISTERED: "入金あり",
    UNDETECTED: "入金なし",
    FAILED: "登録失敗",
}

async function recurringDepositItems(data: AideData, params: Params): Promise<Item[]> {
    const [{ categories }, { rules, months }] = await Promise.all([data.snapshot(), data.deposits()])
    const names = new Map(categories.map((c) => [c.id, c.name]))

    return rules
        .filter((r) => params.enabled === undefined || r.enabled === params.enabled)
        .map((r) => {
            const latest = months.find((m) => m.categoryId === r.categoryId)
            return {
                asset: names.get(r.categoryId) ?? null,
                monthlyAmountJpy: Math.round(r.amount),
                expectedDay: r.expectedDay,
                enabled: r.enabled,
                latestMonth: latest?.month ?? null,
                latestStatus: latest ? (DEPOSIT_STATUS_LABELS[latest.status] ?? null) : null,
            }
        })
}

async function allocationItems(data: AideData, params: Params): Promise<Item[]> {
    const [{ categories }, tagGroups, targets, { rules }] = await Promise.all([
        data.snapshot(),
        data.tagGroups(),
        data.targets(),
        data.deposits(),
    ])
    const depositByCategory = new Map(rules.filter((r) => r.enabled).map((r) => [r.categoryId, r.amount]))
    const axes: { name: string; axis: RebalanceAxis }[] = [
        { name: ASSET_AXIS_NAME, axis: { kind: "category" } },
        ...tagGroups.map((g) => ({ name: g.name, axis: { kind: "tagGroup", tagGroupId: g.id } as const })),
    ]

    return axes
        .filter((a) => params.axis === undefined || a.name === params.axis)
        .flatMap(({ name: axisName, axis }) =>
            // リバランス画面と同じ母集団と計算
            buildAllocationRows({ categories, tagGroups, targets, axis, depositByCategory }).rows.map((row) => ({
                axis: axisName,
                name: row.name,
                valueJpy: Math.round(row.currentValue),
                currentPercent: round1(row.currentRatio),
                targetPercent: row.targetRatio === null ? null : round1(row.targetRatio),
                driftPoint: row.driftPt === null ? null : round1(row.driftPt),
                diffJpy: roundOrNull(row.diffValue),
                excluded: row.isExcluded,
                monthlyDepositJpy: roundOrNull(row.monthlyDeposit),
            }))
        )
}

async function assetHistoryItems(data: AideData, params: Params): Promise<Item[]> {
    const { investmentHistoryPoints } = await data.snapshot()
    const lastOfMonth = new Map<string, HistoryPoint>()
    for (const point of [...investmentHistoryPoints].sort((a, b) => a.date.localeCompare(b.date))) {
        if (point.totalAssets === null) continue
        const day = point.date.slice(0, 10)
        if ((params.from !== undefined && day < params.from) || (params.to !== undefined && day > params.to)) continue
        lastOfMonth.set(day.slice(0, 7), point)
    }

    return [...lastOfMonth.values()].reverse().map((point) => {
        const value = Math.round(Number(point.totalAssets))
        const cost = point.totalCost === null ? null : Math.round(Number(point.totalCost))
        return {
            date: point.date.slice(0, 10),
            valueJpy: value,
            costJpy: cost,
            profitJpy: cost === null ? null : value - cost,
        }
    })
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

function changePercent(current: number, base: number | undefined): number | null {
    return base === undefined || base === 0 ? null : Math.round(((current - base) / base) * 10000) / 100
}

async function indexItems(data: AideData, params: Params): Promise<Item[]> {
    const indices = await data.indices()
    return indices
        .filter((i) => includesText(i.name, params.name) || includesText(i.symbol, params.name))
        .map((i) => {
            const latest = i.values[0]
            const monthAgo = latest
                ? i.values.find((v) => v.recordedAt.getTime() <= latest.recordedAt.getTime() - THIRTY_DAYS_MS)
                : undefined
            return {
                name: i.name,
                symbol: i.symbol,
                value: latest?.value ?? null,
                recordedOn: latest ? getCalendarDayKey(latest.recordedAt) : null,
                changeSincePreviousPercent: latest ? changePercent(latest.value, i.values[1]?.value) : null,
                change30DaysPercent: latest ? changePercent(latest.value, monthAgo?.value) : null,
            }
        })
}

const BUILDERS: Record<SourceName, (data: AideData, params: Params) => Promise<Item[]>> = {
    investment_performance: investmentPerformanceItems,
    assets: assetItems,
    accounts: accountItems,
    recurring_deposits: recurringDepositItems,
    allocation_targets: allocationItems,
    asset_history: assetHistoryItems,
    indices: indexItems,
}

export async function runQuery(data: AideData, { source, params, limit }: QueryRequest): Promise<{ items: Item[]; hasMore: boolean }> {
    const items = await BUILDERS[source](data, params)
    return { items: items.slice(0, limit), hasMore: items.length > limit }
}
