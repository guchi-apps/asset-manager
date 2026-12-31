/**
 * モローのチャットなど外部から金融情報を読む口（`/api/finance/*`。Issue #1960）の集計。DBに触らない純関数だけを置く。
 *
 * 4本のAPI（口座・投資・定期払い・クレジットカード）は、聞かれた内容に必要なものだけを渡せるよう種類ごとに分けてある。
 * 金額は円の整数、割合は小数1桁の%（合計が0なら0）。画面と食い違わないよう、計算は画面と同じ関数を通す。
 */
import { ACCOUNT_PURPOSE_LABELS, isAccountPurpose, suggestPurposeForKind, type AccountPurpose } from "@/lib/account-purpose"
import { computeAssetBreakdown } from "@/lib/asset-breakdown"
import { pointBalanceOf, splitPointAccounts } from "@/lib/ledger-points"
import { resolveAccountValuation, type AccountHoldings } from "@/lib/ledger-account-holdings"
import {
    OTHERS_ROW_NAME,
    availableProfitPeriods,
    buildCategoryProfitRows,
    computeCategoryProfitChanges,
    computePortfolioPerformanceFromHistory,
} from "@/lib/summary-from-history"
import type { Category, HistoryPoint } from "@/types/asset"

/** 全体に占める割合（%・小数1桁）。全体が0以下なら0 */
export function sharePercent(part: number, total: number): number {
    if (!(total > 0)) return 0
    return Math.round((part / total) * 1000) / 10
}

// --- 口座 ---

export interface FinanceAccountInput {
    id: number
    name: string
    shortName: string | null
    groupName: string | null
    kind: string
    purpose: string | null
    hidden: boolean
    order: number
    /** 家計簿の残高（初期残高＋取引の積み上げ。`computeBalance`） */
    balance: number
    holdings: AccountHoldings | null
    /** 自動計算で付与済みになったポイント。ポイント口座だけが持つ（`loadPointAccruals`） */
    pointAccrual: { granted: number } | null
    /** ポイントの単位。null は pt */
    pointUnit?: string | null
}

export interface FinanceAccount {
    id: number
    name: string
    groupName: string | null
    kind: string
    purpose: AccountPurpose
    purposeLabel: string
    /** 口座に出す金額（円）。証券・投資の口座で中身を結び付けていれば評価額、それ以外は家計簿の残高 */
    amountJpy: number
    /** 家計簿の残高（円） */
    ledgerBalanceJpy: number
    /** 評価額で出している口座だけ。中身の評価額の最新の記録日（JSTの `YYYY-MM-DD`） */
    valuationRecordedOn: string | null
}

export interface FinancePointAccount {
    id: number
    name: string
    groupName: string | null
    /** ポイント残高（pt）。円ではないので、金額の合計には足さない */
    points: number
    /** 数量の単位（#2195） */
    unit: "point" | "mile"
}

export interface FinanceAccountsSummary {
    accounts: FinanceAccount[]
    /** 種類が「ポイント」の口座。用途で絞ったときは空 */
    pointAccounts: FinancePointAccount[]
    byPurpose: { purpose: AccountPurpose; label: string; count: number; totalJpy: number }[]
}

/**
 * 非表示を除く家計簿の口座ごとの金額と、用途ごとの合計。中身の評価額で数える口座の出し方は口座タブと同じ（`resolveAccountValuation`）。
 * Zaimの残高は使わない（AIDEの残高のツールが別に返すため。ここは家計簿の正本の値だけを返す）。そのため、口座タブがZaimの残高を
 * 表示している口座は画面と金額が一致しない。
 * ポイント口座は口座タブと同じく円の合計に入れず、`pointAccounts` にptで返す（`splitPointAccounts`）。
 */
export function buildAccountsSummary(rows: readonly FinanceAccountInput[], filter?: AccountPurpose | null): FinanceAccountsSummary {
    const { yen, point } = splitPointAccounts(rows.filter((r) => !r.hidden).sort((a, b) => a.order - b.order || a.id - b.id))
    const accounts = yen
        .map((r): FinanceAccount => {
            const purpose: AccountPurpose = isAccountPurpose(r.purpose) ? r.purpose : suggestPurposeForKind(r.kind)
            const valuation = resolveAccountValuation({ kind: r.kind, purpose, balance: r.balance, holdings: r.holdings })
            return {
                id: r.id,
                name: r.shortName ?? r.name,
                groupName: r.groupName,
                kind: r.kind,
                purpose,
                purposeLabel: ACCOUNT_PURPOSE_LABELS[purpose],
                amountJpy: Math.round(valuation.shown),
                ledgerBalanceJpy: Math.round(r.balance),
                valuationRecordedOn: valuation.investment?.latestRecordedOn ?? null,
            }
        })
        .filter((a) => !filter || a.purpose === filter)
    const pointAccounts = filter
        ? []
        : point.map((r) => ({ id: r.id, name: r.shortName ?? r.name, groupName: r.groupName, points: pointBalanceOf(r), unit: r.pointUnit === "mile" ? ("mile" as const) : ("point" as const) }))

    const byPurpose = new Map<AccountPurpose, { count: number; totalJpy: number }>()
    for (const a of accounts) {
        const cur = byPurpose.get(a.purpose) ?? { count: 0, totalJpy: 0 }
        byPurpose.set(a.purpose, { count: cur.count + 1, totalJpy: cur.totalJpy + a.amountJpy })
    }
    return {
        accounts,
        pointAccounts,
        byPurpose: [...byPurpose.entries()].map(([purpose, v]) => ({ purpose, label: ACCOUNT_PURPOSE_LABELS[purpose], ...v })),
    }
}

// --- 投資 ---

export interface FinanceProfitChanges {
    /** 直前の記録との損益の差（円）。比べる記録が無ければ null */
    sincePreviousRecordJpy: number | null
    /** 7日前（その日以前で最も新しい記録）との差 */
    sevenDaysJpy: number | null
    /** 30日前（同上）との差 */
    thirtyDaysJpy: number | null
}

export interface FinanceInvestmentsSummary {
    /** 履歴の最新の記録日（JSTの `YYYY-MM-DD`）。記録が無ければ null */
    asOf: string | null
    totalValueJpy: number
    totalCostJpy: number
    /** 評価損益（評価額 − 取得原価） */
    profitJpy: number
    profitRatePercent: number
    /** 損益額の増減。投資資産の画面の「損益 1日前比・7日前比・30日前比」と同じ値 */
    changes: FinanceProfitChanges
    /** トップレベルのアセットごとの評価額・割合・損益の増減 */
    categories: {
        id: number | null
        name: string
        valueJpy: number | null
        sharePercent: number | null
        changes: FinanceProfitChanges
    }[]
}

function lastDate(history: readonly HistoryPoint[]): string | null {
    let latest: string | null = null
    for (const p of history) {
        const d = typeof p.date === "string" ? p.date.slice(0, 10) : null
        if (d && (!latest || d > latest)) latest = d
    }
    return latest
}

const roundOrNull = (v: number | null) => (v == null ? null : Math.round(v))

/**
 * 投資資産の評価額・損益と、損益額の増減。母集団と計算は投資資産 ＞ サマリー（`components/assets/investment-summary.tsx`）と同じ。
 * 評価額の記録は日次で揃わないため（CLAUDE.md「評価額の記録は日次で揃わない」）、増減は画面と同じ「その日以前で最も新しい記録」との差。
 */
export function buildInvestmentsSummary(categories: readonly Category[], history: HistoryPoint[]): FinanceInvestmentsSummary {
    const topLevel = categories.filter((c) => (c.purpose ?? "INVESTMENT") === "INVESTMENT" && !c.parentId)
    const breakdown = computeAssetBreakdown(topLevel)
    const performance = computePortfolioPerformanceFromHistory(history)
    const periods = availableProfitPeriods(history)
    const changes = computeCategoryProfitChanges(history, topLevel.map((c) => c.id))
    const rows = buildCategoryProfitRows(topLevel, changes)
    const valueOf = new Map(topLevel.map((c) => [c.id, Math.round(Number(c.currentValue) || 0)]))
    const total = Math.round(breakdown.totalAssets)

    // 非表示・現金扱いは画面と同じく「その他」の1行。評価額はここで足し、増減が無くて行が出ないときも評価額があれば足す
    const others = topLevel.filter((c) => !c.isLiability && (c.hidden || c.isCash))
    const othersValue = others.reduce((sum, c) => sum + (valueOf.get(c.id) ?? 0), 0)
    if (othersValue !== 0 && !rows.some((r) => r.id == null)) {
        const noChange = (available: boolean) => (available ? 0 : null)
        rows.push({
            id: null,
            name: OTHERS_ROW_NAME,
            dailyChange: noChange(periods.daily),
            weeklyChange: noChange(periods.weekly),
            monthlyChange: noChange(periods.monthly),
        })
    }

    return {
        asOf: lastDate(history),
        totalValueJpy: total,
        totalCostJpy: Math.round(breakdown.totalCost),
        profitJpy: Math.round(breakdown.totalProfit),
        profitRatePercent: Math.round(breakdown.totalProfitRate * 10) / 10,
        changes: {
            sincePreviousRecordJpy: periods.daily ? Math.round(performance.dailyChange) : null,
            sevenDaysJpy: periods.weekly ? Math.round(performance.weeklyChange) : null,
            thirtyDaysJpy: periods.monthly ? Math.round(performance.monthlyChange) : null,
        },
        categories: rows.map((r) => {
            const value = r.id != null ? (valueOf.get(r.id) ?? null) : othersValue
            return {
                id: r.id,
                name: r.name,
                valueJpy: value,
                sharePercent: value != null ? sharePercent(value, total) : null,
                changes: {
                    sincePreviousRecordJpy: roundOrNull(r.dailyChange),
                    sevenDaysJpy: roundOrNull(r.weeklyChange),
                    thirtyDaysJpy: roundOrNull(r.monthlyChange),
                },
            }
        }),
    }
}

// --- 定期払い ---

export interface FinanceSubscriptionInput {
    name: string
    status: string
    paymentMethodName: string
    monthlyAmountJpy: number | null
    labels: readonly { name: string }[]
}

export interface FinanceShareRow {
    name: string
    count: number
    monthlyJpy: number
    sharePercent: number
}

export interface FinanceSubscriptionBreakdown {
    /** 解約済みを除き、円換算できた契約の月あたりの合計 */
    monthlyTotalJpy: number
    activeCount: number
    /** 支払い方法ごと。月額の大きい順 */
    byPaymentMethod: FinanceShareRow[]
    /** ラベルごと。複数のラベルが付いた契約はそれぞれに数えるため、割合を足すと100%を超えることがある。ラベルが無い契約は「ラベルなし」 */
    byLabel: FinanceShareRow[]
    /** 契約ごと。月額の大きい順に `limit` 件 */
    top: { name: string; paymentMethodName: string; monthlyJpy: number; sharePercent: number }[]
    /** ドル建てでレートが取れず、合計に入れられなかった契約 */
    unconvertedNames: string[]
}

export const NO_LABEL = "ラベルなし"

function groupShares(entries: { key: string; monthly: number }[], total: number): FinanceShareRow[] {
    const map = new Map<string, { count: number; monthly: number }>()
    for (const e of entries) {
        const cur = map.get(e.key) ?? { count: 0, monthly: 0 }
        map.set(e.key, { count: cur.count + 1, monthly: cur.monthly + e.monthly })
    }
    return [...map.entries()]
        .map(([name, v]) => ({ name, count: v.count, monthlyJpy: Math.round(v.monthly), sharePercent: sharePercent(v.monthly, total) }))
        .sort((a, b) => b.monthlyJpy - a.monthlyJpy || a.name.localeCompare(b.name, "ja"))
}

/** 定期払い（解約済みを除く）の月額が、支払い方法・ラベル・契約ごとにどう割れているか */
export function buildSubscriptionBreakdown(subscriptions: readonly FinanceSubscriptionInput[], limit = 10): FinanceSubscriptionBreakdown {
    const active = subscriptions.filter((s) => s.status !== "ENDED")
    const converted = active.filter((s): s is FinanceSubscriptionInput & { monthlyAmountJpy: number } => s.monthlyAmountJpy != null)
    const total = converted.reduce((sum, s) => sum + s.monthlyAmountJpy, 0)
    return {
        monthlyTotalJpy: Math.round(total),
        activeCount: active.length,
        byPaymentMethod: groupShares(converted.map((s) => ({ key: s.paymentMethodName, monthly: s.monthlyAmountJpy })), total),
        byLabel: groupShares(
            converted.flatMap((s) =>
                s.labels.length > 0 ? s.labels.map((l) => ({ key: l.name, monthly: s.monthlyAmountJpy })) : [{ key: NO_LABEL, monthly: s.monthlyAmountJpy }]
            ),
            total
        ),
        top: [...converted]
            .sort((a, b) => b.monthlyAmountJpy - a.monthlyAmountJpy)
            .slice(0, limit)
            .map((s) => ({
                name: s.name,
                paymentMethodName: s.paymentMethodName,
                monthlyJpy: Math.round(s.monthlyAmountJpy),
                sharePercent: sharePercent(s.monthlyAmountJpy, total),
            })),
        unconvertedNames: active.filter((s) => s.monthlyAmountJpy == null).map((s) => s.name),
    }
}

// --- クレジットカード ---

export interface FinanceCardInput {
    id: number
    name: string
    numberTail4: string
    rewardRateBp: number | null
    accountId: number | null
}

export interface FinanceCreditCardsSummary {
    /** 利用額を数えた期間（JSTの `YYYY-MM-DD`。両端を含む） */
    period: { from: string; to: string }
    /** 期間中にカードの口座から支払った額の合計（円） */
    totalSpendingJpy: number
    cards: {
        id: number
        name: string
        /** カード番号の下4桁（上4桁は出さない） */
        numberTail4: string
        /** 基本還元率（%）。未設定は null */
        rewardRatePercent: number | null
        accountName: string | null
        /**
         * 紐付けた口座から期間中に支払った額（円）。同じ口座に複数のカードを紐付けていると、口座の利用額をカードごとに分けられないため
         * それぞれに同じ額が入る（`sharedAccount` が true）。口座が無いカードは null
         */
        spendingJpy: number | null
        sharePercent: number | null
        sharedAccount: boolean
        /** 利用額 × 基本還元率の目安（円・切り捨て）。どちらかが無ければ null */
        estimatedRewardJpy: number | null
    }[]
    /** 利用額で重み付けした平均の還元率（%）。還元率が入ったカードの口座だけで出す。対象が無ければ null */
    weightedRewardRatePercent: number | null
}

/**
 * 持っているカードと基本還元率、期間中の利用額の割合。利用額は口座単位で数える（`spendingByAccount`）。
 * 口座を共有するカードの額は二重に数えないよう、合計・割合・平均は口座ごとに1回だけ足す。
 */
export function buildCreditCardsSummary(
    cards: readonly FinanceCardInput[],
    accountNames: ReadonlyMap<number, string>,
    spendingByAccount: ReadonlyMap<number, number>,
    period: { from: string; to: string }
): FinanceCreditCardsSummary {
    const cardCountByAccount = new Map<number, number>()
    for (const c of cards) if (c.accountId != null) cardCountByAccount.set(c.accountId, (cardCountByAccount.get(c.accountId) ?? 0) + 1)
    const accountIds = [...cardCountByAccount.keys()]
    const total = accountIds.reduce((sum, id) => sum + (spendingByAccount.get(id) ?? 0), 0)

    // 平均の還元率: 口座ごとに1回だけ、その口座のカードの還元率（複数あれば平均）で重み付けする
    let weighted = 0
    let weightBase = 0
    for (const id of accountIds) {
        const rates = cards.filter((c) => c.accountId === id && c.rewardRateBp != null).map((c) => c.rewardRateBp!)
        const spending = spendingByAccount.get(id) ?? 0
        if (rates.length === 0 || spending <= 0) continue
        weighted += spending * (rates.reduce((a, b) => a + b, 0) / rates.length)
        weightBase += spending
    }

    return {
        period,
        totalSpendingJpy: Math.round(total),
        cards: cards.map((c) => {
            const spending = c.accountId != null ? Math.round(spendingByAccount.get(c.accountId) ?? 0) : null
            return {
                id: c.id,
                name: c.name,
                numberTail4: c.numberTail4,
                rewardRatePercent: c.rewardRateBp != null ? c.rewardRateBp / 100 : null,
                accountName: c.accountId != null ? (accountNames.get(c.accountId) ?? null) : null,
                spendingJpy: spending,
                sharePercent: spending != null ? sharePercent(spending, total) : null,
                sharedAccount: c.accountId != null && (cardCountByAccount.get(c.accountId) ?? 0) > 1,
                estimatedRewardJpy: spending != null && c.rewardRateBp != null ? Math.floor((spending * c.rewardRateBp) / 10000) : null,
            }
        }),
        weightedRewardRatePercent: weightBase > 0 ? Math.round(weighted / weightBase) / 100 : null,
    }
}
