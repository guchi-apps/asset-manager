/**
 * 家計簿の読み書き（Issue #815。親 #814）。
 *
 * 画面のサーバーアクション（`app/actions/ledger.ts`）から呼ぶ。認証はアクション側で済ませ、ここでは
 * 受け取った `userId` に属する行だけを触る（すべての where に userId を入れる）。
 */
import { isHouseholdProfileKey, isStatGroupKey } from "@/lib/household-stats"
import { STAT_GROUP_NONE } from "@/lib/spending-review"
import { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { invalidateLedgerSourceEtag, LEDGER_ETAG_CLEARED } from "@/lib/ledger-sources/etag"
import { confirmPendingEntries } from "@/lib/ledger-pending-confirm"
import { defaultImportProvider, NO_PROVIDER } from "@/lib/ledger-sources/mapping"
import type { CreditCardView } from "@/lib/credit-card"
import { toCreditCardView } from "@/lib/credit-card-service"
import { investmentPurposeError, type AccountPurpose } from "@/lib/account-purpose"
import { getCalendarDayKey, getJstDayBounds } from "@/lib/valuation-day"
import { normalizePaydaySettings, type PaydaySettings } from "@/lib/pay-period"
import { computeBalance, computeBalanceSeries, planBalanceAdjustment, type BalanceSeries } from "@/lib/ledger-balance"
import {
    latestRecordView,
    saveBalanceRecords,
    loadBalanceRows,
    upsertBalanceRecordInTx,
    withBalanceRecords,
    type BalanceRecordView,
    type BalanceRow,
    type WithBalanceRecords,
} from "@/lib/ledger-balance-record-service"
import { adjustsByRecord, canRecordBalance, externalSourceLabel, type LatestBalanceRecord, type ReconcileMode } from "@/lib/ledger-external-balance"
import {
    collectAccountHoldings,
    expandToLeaves,
    isExcludedFromReconcile,
    resolveCategoryAccounts,
    type AccountHoldings,
} from "@/lib/ledger-account-holdings"
import { normalizeHistoryLimit } from "@/lib/ledger-account-entries"
import { buildSearchWhere, countedSearchWhere, searchExpenseTotal, type LedgerSearchFilters } from "@/lib/ledger-search"
import {
    normalizePeriodMode,
    periodContaining,
    shiftPeriod,
    type LedgerPeriod,
    type LedgerPeriodMode,
} from "@/lib/ledger-period"
import { summarizeLedger, type LedgerSummary } from "@/lib/ledger-summary"
import { expandSpread, spreadLookbackWhere } from "@/lib/ledger-spread"
import { summarizeDebts, type DebtSourceItem, type DebtSummary, type SettlementItem } from "@/lib/ledger-advances"
import { detectEditedFields, readEditedFields } from "@/lib/ledger-sources/sync-plan"
import { loadSubscriptionNames } from "@/lib/ledger-subscription-service"
import {
    assertRefundSource,
    clearRefundLinks,
    loadRefundLinks,
    resolveRefundOfEntryIdOnUpdate,
    type RefundLinks,
    type RefundSourceView,
    type RefundView,
} from "@/lib/ledger-refund-service"
import { lockAccountForDelete, lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { MERGE_MAX_DAY_GAP, pickMergeCandidates, planMerge, type MergeEntry } from "@/lib/ledger-merge"
import { isLaterSplit, primaryPaymentAccount } from "@/lib/ledger-payments"
import { rewardAutoExclusionReason, type RewardProgress } from "@/lib/card-reward"
import { loadRewardProgress } from "@/lib/ledger-reward-service"
import { assertPointEarningAccounts, entryPointTotal, isRemovedPointEarning,loadPointAccruals, loadFeedSyncedAccountIds, keepPointBaseOnUnsync, reassignPointEarningAccount, writeRemovedPointBaseAdjustments } from "@/lib/ledger-point-service"
import type { PointAccrual } from "@/lib/point-accrual"
import { loadMileageProgress } from "@/lib/ledger-mileage-service"
import type { MileageProgress } from "@/lib/etc-mileage"
import { planAccountMerge, planEntryMerge, type MergePlan } from "@/lib/ledger-account-merge"
import { remapSplitRestoreAccount } from "@/lib/receipt-split-restore"
import { mergeSubscriptionPaymentMethods } from "@/lib/subscription-payment-method-merge"
import { acquireLedgerSyncLock, releaseLedgerSyncLock } from "@/lib/ledger-sources/sync-service"
import { releaseDuplicates, repointDuplicates } from "@/lib/ledger-sources/duplicate-service"
import {
    validateCategoryMerge,
    validateCategoryParent,
    type LedgerAccountKindValue,
    type ParsedAccount,
    type ParsedCategory,
    type ParsedEntry,
    type ParsedPointEarning,
    type ParsedSettlement,
} from "@/lib/ledger-input"

/* ───────────── 画面に渡す形 ───────────── */

export interface LedgerAccountView {
    id: number
    name: string
    /** 一覧に出す短縮名（#855） */
    shortName: string | null
    /** 一覧の印の色（#863）。null なら自動 */
    color: string | null
    kind: LedgerAccountKindValue
    purpose: AccountPurpose | null
    hasStatementFeed: boolean
    /** 明細の取り込み元（"mf"。null は Zaim）と切り替え日（#2130） */
    importProvider: string | null
    /** 残高の取得元。null は明細の取得元に合わせる（#2193） */
    balanceProvider: string | null
    importSwitchDate: string | null
    /** 口座タブのグループ名（#1035）。null は未分類 */
    groupName: string | null
    openingBalance: number
    openingDate: string | null
    /** 中身として直接結び付けた資産カテゴリ（`Category.ledgerAccountId`。#970） */
    assetCategoryIds: number[]
    /** 中身（葉のカテゴリ）と最新の評価額の合計。結び付けたカテゴリが無ければ null（#970） */
    holdings: AccountHoldings | null
    hidden: boolean
    balance: number
    /** 最も新しい残高の記録（#2077）。無ければ null */
    latestRecord: LatestBalanceRecord | null
    entryCount: number
    /** この口座の反映待ちの取引の件数（明細を取らなくする前の確認に使う。#2208） */
    pendingCount: number
    /** カードの締め日・引き落とし日・引き落とし先（#1141）。未設定は null */
    closingDay: number | null
    paymentDay: number | null
    paymentMonthOffset: number
    withdrawalAccountId: number | null
    /** カード特典の集計の設定（#1532）。カード以外は常に false */
    rewardEnabled: boolean
    rewardStartMonth: number | null
    rewardStartDay: number
    rewardTarget: number
    /** 達成でもらえる特典の内容（#1783）。未入力は null */
    rewardBenefit: string | null
    /** 集計している口座の、今の年度の進捗。集計しない口座は null */
    reward: RewardProgress | null
    /** ポイントの自動計算の設定（種類がポイントの口座だけ）。貯まる元の口座・開始日・還元率（bp）・付与までの日数 */
    pointSourceAccountId: number | null
    pointStartDate: string | null
    pointRateBp: number
    pointBaseLagDays: number
    pointBonusLagDays: number
    /** 自動計算・取引の入力画面で入れたポイントの、付与済み（利用可能）・付与予定。どちらも無ければ null。`balance` には含めない */
    pointAccrual: PointAccrual | null
    /** ポイントの単位（"mile"）。null は pt（#2195） */
    pointUnit: string | null
    /** 明細が同期で入る口座か。「ポイント還元」欄で入れたポイントを残高に足さない（同期で動くため。#1583・#1971・#2195） */
    feedSynced: boolean
    /** ETCマイレージを出す口座か（種類が「その他」の口座だけ） */
    mileageEnabled: boolean
    /** ETCマイレージの使用分・還元残高。出さない口座は null */
    mileage: MileageProgress | null
    /** この口座に紐付けたクレジットカード（#1586）。口座の選択画面に下4桁を出すのに使う */
    creditCards: CreditCardView[]
}

export interface LedgerCategoryView {
    id: number
    name: string
    kind: "EXPENSE" | "INCOME"
    parentId: number | null
    order: number
    hidden: boolean
    /** 会社関係（#835） */
    workRelated: boolean
    /** 支出の見直しで比べる費目（#2028）。null は名前から推定 */
    statGroup: string | null
    lineCount: number
}

export interface LedgerLineView {
    id: number
    name: string
    amount: number
    categoryId: number | null
    categoryLabel: string | null
    /** AI（Jev）の候補（確信度が低く確定しなかったもの。#841） */
    suggestedCategoryId: number | null
    suggestedLabel: string | null
    /** アプリ外のポイント・クーポンで払った分の行（#1692）。入力画面では支払いの行として見せる */
    pointPayment: boolean
}

export interface LedgerAdvanceView {
    counterparty: string
    amount: number
}

export interface LedgerEntryView {
    id: number
    kind: "EXPENSE" | "INCOME" | "TRANSFER" | "ADJUSTMENT" | "SETTLEMENT"
    status: "CONFIRMED" | "PENDING_STATEMENT" | "MATCH_PENDING"
    date: string
    /** `HH` か `HH:mm`。null は時刻なし（#1369） */
    time: string | null
    amount: number
    fromAccountId: number | null
    toAccountId: number | null
    fromAccountName: string | null
    toAccountName: string | null
    /** 入金先の口座の役割。証券なら振替は「投資へ」に数える */
    toAccountKind: LedgerAccountKindValue | null
    place: string | null
    memo: string | null
    excludeFromTotals: boolean
    /** 特別な支出（#835） */
    special: boolean
    /** 按分する月数（#1252）。null なら按分しない */
    spreadMonths: number | null
    spreadInterval: number | null
    /** この返金の元の支払い（#1259）。紐づけが無い・元の取引が無いときは null */
    refundOf: RefundSourceView | null
    /** この支払いに紐づいた返金（#1259）。新しい順。無ければ空 */
    refunds: RefundView[]
    origin: string
    lines: LedgerLineView[]
    /** 後払いの支出・精算の相手（#880） */
    counterparty: string | null
    /** 立て替えた分（#880） */
    advances: LedgerAdvanceView[]
    /** 立て替えた分のうち、まだ回収していない額（古い順に充てた結果。#880） */
    advanceRemaining: number
    /** 後払いのうち、まだ払っていない額（#880） */
    payLaterRemaining: number
    /** 紐付けたサブスク（#946）。紐付けが無い・サブスクが消えているときは null */
    subscriptionId: number | null
    subscriptionName: string | null
    /** 支払いを分けた支出の口座ごとの支払い（#944）。分けていなければ空 */
    payments: LedgerPaymentView[]
    /** カード特典の手動の上書き（#1532）。true=対象・false=対象外・null=自動判定 */
    rewardOverride: boolean | null
    /** 手動で対象外にした理由（#1544） */
    rewardOverrideNote: string | null
    /** この取引だけのポイント還元率（bp）。null は口座の基本還元率。ポイント数（`pointEarnings`）を入れた取引は null */
    pointRateBp: number | null
    /** この支払いで付いたポイント（#1583）。入力画面の「ポイント還元」欄で入れたもの。無ければ空 */
    pointEarnings: LedgerPointEarningView[]
    /** この取引で付くポイントの合計（入れたポイント数＋自動計算の見込み。#1583）。一覧の「+19pt」に出す。付かなければ 0 */
    pointTotal: number
    /** 自動判定で特典の対象外になる理由（店名・品目・カテゴリのキーワード）。当たらなければ null */
    rewardAutoReason: string | null
}

/** 支払いで付いたポイント（#1583） */
export interface LedgerPointEarningView {
    accountId: number
    points: number
}

/** 支払いを分けた支出の、口座ごとの支払い（#944） */
export interface LedgerPaymentView {
    accountId: number
    accountName: string | null
    amount: number
}

/** 明細タブの帯に出す貸し借りの合計（#880） */
export interface LedgerDebtOverview {
    lentTotal: number
    lentPeople: number
    borrowedTotal: number
    borrowedPeople: number
}

export interface AssetCategoryChoice {
    id: number
    name: string
    parentId: number | null
    /** いま結び付いている口座（直接の結び付けだけ。#970） */
    ledgerAccountId: number | null
}

export interface LedgerPageData {
    period: LedgerPeriod
    mode: LedgerPeriodMode
    /** 今日を含む期間からいくつずれているか（0なら今の期間） */
    offset: number
    today: string
    entries: LedgerEntryView[]
    summary: LedgerSummary
    accounts: LedgerAccountView[]
    categories: LedgerCategoryView[]
    assetCategories: AssetCategoryChoice[]
    debts: LedgerDebtOverview
    /** 立て替え・後払いで使ったことのある相手の名前（入力の候補。#880） */
    counterpartyNames: string[]
    /** 「ポイント」区画の保存済みの並び（項目キー。`lib/ledger-points.ts`。#1579） */
    pointOrder: string[]
}

/* ───────────── 期間 ───────────── */

async function loadPeriodSettings(userId: string): Promise<{ mode: LedgerPeriodMode; payday: PaydaySettings }> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { paydayDay: true, paydayHolidayRule: true, ledgerPeriodMode: true },
    })
    return {
        mode: normalizePeriodMode(user?.ledgerPeriodMode),
        payday: normalizePaydaySettings(user?.paydayDay, user?.paydayHolidayRule),
    }
}

export async function getPeriodMode(userId: string): Promise<LedgerPeriodMode> {
    return (await loadPeriodSettings(userId)).mode
}

export async function setPeriodMode(userId: string, mode: LedgerPeriodMode): Promise<void> {
    await prisma.user.update({ where: { id: userId }, data: { ledgerPeriodMode: mode } })
}

/** 品目のカテゴリ表示名（「食費 / 食料品」） */
function categoryLabel(categories: Map<number, { name: string; parentId: number | null }>, id: number | null): string | null {
    if (id == null) return null
    const category = categories.get(id)
    if (!category) return null
    const parent = category.parentId != null ? categories.get(category.parentId) : undefined
    return parent ? `${parent.name} / ${category.name}` : category.name
}

type AccountRow = Prisma.LedgerAccountGetPayload<object>

/** 全口座（表示順）に、残高の記録（#2077）を付けて読む */
async function loadAccountRows(userId: string): Promise<WithBalanceRecords<AccountRow>[]> {
    return withBalanceRecords(userId, await prisma.ledgerAccount.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }))
}
type CategoryRow = Prisma.LedgerCategoryGetPayload<object>
type EntryRow = Prisma.LedgerEntryGetPayload<{ include: { lines: true; advances: true; payments: true; pointEarnings: true } }>

/**
 * 全口座の現在残高と日末残高の系列（内訳の推移 #1708）。残高と中身の資産カテゴリの数え方は
 * 口座一覧（`toAccountView`）と同じで、ホームの内訳と一致させる。
 */
export async function loadAccountBalanceSeries(userId: string, today: string) {
    const [accounts, balanceRows, categories] = await Promise.all([
        loadAccountRows(userId),
        loadBalanceRows(userId),
        prisma.category.findMany({ where: { userId, ledgerAccountId: { not: null } }, select: { id: true, ledgerAccountId: true } }),
    ])
    return accounts.map((a) => ({
        purpose: a.purpose,
        hidden: a.hidden,
        balance: computeBalance(a, balanceRows),
        assetCategoryIds: categories.filter((c) => c.ledgerAccountId === a.id).map((c) => c.id),
        series: computeBalanceSeries(a, balanceRows, today),
    }))
}

/**
 * 全口座の現在残高（ライフプランの純資産 #1768）。残高と中身の資産カテゴリの数え方は
 * `loadAccountBalanceSeries` と同じで、ホームの内訳と一致させる（系列は作らない）。
 */
export async function loadAccountBalances(userId: string) {
    const [accounts, balanceRows, categories] = await Promise.all([
        loadAccountRows(userId),
        loadBalanceRows(userId),
        prisma.category.findMany({ where: { userId, ledgerAccountId: { not: null } }, select: { id: true, ledgerAccountId: true } }),
    ])
    return accounts.map((a) => ({
        name: a.name,
        purpose: a.purpose,
        hidden: a.hidden,
        balance: computeBalance(a, balanceRows),
        assetCategoryIds: categories.filter((c) => c.ledgerAccountId === a.id).map((c) => c.id),
    }))
}

/** その口座を出金元・入金先・分けた支払いの口座のどれかに持つ取引（#944） */
function touchesAccount(e: BalanceRow, accountId: number): boolean {
    return e.fromAccountId === accountId || e.toAccountId === accountId || e.payments.some((p) => p.accountId === accountId)
}

/** 取引を読み出すときの品目・立て替え・支払いの並び */
const ENTRY_INCLUDE = {
    lines: { orderBy: [{ order: "asc" }, { id: "asc" }] },
    advances: { orderBy: [{ order: "asc" }, { id: "asc" }] },
    payments: { orderBy: [{ order: "asc" }, { id: "asc" }] },
    pointEarnings: { orderBy: [{ order: "asc" }, { id: "asc" }] },
} satisfies Prisma.LedgerEntryInclude

interface AccountLinks {
    choices: AssetCategoryChoice[]
    holdings: Map<number, AccountHoldings>
    /** 口座ごとに紐付けたクレジットカード（#1586） */
    cards: Map<number, CreditCardView[]>
}

/**
 * 資産カテゴリの一覧（口座の中身を選ぶ候補）と、口座ごとの中身・評価額の合計（#970）。
 * 評価額は中身にあたる葉のカテゴリだけ、カテゴリごとに最新の1件を読む。
 */
async function loadAccountLinks(userId: string): Promise<AccountLinks> {
    const choices = await prisma.category.findMany({
        where: { userId },
        select: { id: true, name: true, parentId: true, ledgerAccountId: true },
        orderBy: [{ order: "asc" }, { id: "asc" }],
    })
    const accountOf = resolveCategoryAccounts(choices)
    const linkedIds = [...accountOf.keys()]
    const latestRows =
        linkedIds.length === 0
            ? []
            : await prisma.asset.findMany({
                  where: { userId, categoryId: { in: linkedIds } },
                  orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
                  distinct: ["categoryId"],
                  select: { categoryId: true, currentValue: true, recordedAt: true },
              })
    const latest = new Map(
        latestRows.map((r) => [r.categoryId, { value: r.currentValue, recordedOn: getCalendarDayKey(r.recordedAt) }])
    )
    const cardRows = await prisma.creditCard.findMany({
        where: { userId, accountId: { not: null } },
        orderBy: [{ id: "asc" }],
    })
    const cards = new Map<number, CreditCardView[]>()
    for (const c of cardRows) {
        if (c.accountId === null) continue
        cards.set(c.accountId, [...(cards.get(c.accountId) ?? []), toCreditCardView(c)])
    }
    return { choices, holdings: collectAccountHoldings(choices, latest), cards }
}

function toAccountView(
    a: WithBalanceRecords<AccountRow>,
    balanceRows: BalanceRow[],
    links: AccountLinks,
    rewards: Map<number, RewardProgress>,
    points: Map<number, PointAccrual>,
    mileages: Map<number, MileageProgress>,
    feedSynced: ReadonlySet<number>
): LedgerAccountView {
    return {
        id: a.id,
        name: a.name,
        shortName: a.shortName,
        color: a.color,
        kind: a.kind,
        purpose: a.purpose,
        hasStatementFeed: a.hasStatementFeed,
        importProvider: a.importProvider,
        balanceProvider: a.balanceProvider,
        importSwitchDate: a.importSwitchDate,
        groupName: a.groupName,
        openingBalance: a.openingBalance,
        openingDate: a.openingDate,
        assetCategoryIds: links.choices.filter((c) => c.ledgerAccountId === a.id).map((c) => c.id),
        holdings: links.holdings.get(a.id) ?? null,
        hidden: a.hidden,
        balance: computeBalance(a, balanceRows),
        latestRecord: latestRecordView(a),
        entryCount: balanceRows.filter((e) => touchesAccount(e, a.id)).length,
        pendingCount: balanceRows.filter((e) => e.status === "PENDING_STATEMENT" && (e.fromAccountId === a.id || e.toAccountId === a.id)).length,
        closingDay: a.closingDay,
        paymentDay: a.paymentDay,
        paymentMonthOffset: a.paymentMonthOffset,
        withdrawalAccountId: a.withdrawalAccountId,
        rewardEnabled: a.rewardEnabled,
        rewardStartMonth: a.rewardStartMonth,
        rewardStartDay: a.rewardStartDay,
        rewardTarget: a.rewardTarget,
        rewardBenefit: a.rewardBenefit,
        reward: rewards.get(a.id) ?? null,
        pointSourceAccountId: a.pointSourceAccountId,
        pointStartDate: a.pointStartDate,
        pointRateBp: a.pointRateBp,
        pointBaseLagDays: a.pointBaseLagDays,
        pointBonusLagDays: a.pointBonusLagDays,
        pointAccrual: points.get(a.id) ?? null,
        pointUnit: a.pointUnit,
        feedSynced: feedSynced.has(a.id),
        mileageEnabled: a.mileageEnabled,
        mileage: mileages.get(a.id) ?? null,
        creditCards: links.cards.get(a.id) ?? [],
    }
}

function toCategoryView(c: CategoryRow, lineCountById: Map<number, number>): LedgerCategoryView {
    return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        parentId: c.parentId,
        order: c.order,
        hidden: c.hidden,
        workRelated: c.workRelated,
        statGroup: c.statGroup,
        lineCount: lineCountById.get(c.id) ?? 0,
    }
}

function toEntryView(
    e: EntryRow,
    accountsById: Map<number, AccountRow>,
    categoriesById: Map<number, { name: string; parentId: number | null }>,
    debts: DebtSummary,
    subscriptionNames: Map<number, string>,
    refundLinks: RefundLinks
): LedgerEntryView {
    return {
        id: e.id,
        kind: e.kind,
        status: e.status,
        date: e.date,
        time: e.time,
        amount: e.amount,
        fromAccountId: e.fromAccountId,
        toAccountId: e.toAccountId,
        fromAccountName: e.fromAccountId != null ? accountsById.get(e.fromAccountId)?.name ?? null : null,
        toAccountName: e.toAccountId != null ? accountsById.get(e.toAccountId)?.name ?? null : null,
        toAccountKind: e.toAccountId != null ? accountsById.get(e.toAccountId)?.kind ?? null : null,
        place: e.place,
        memo: e.memo,
        excludeFromTotals: e.excludeFromTotals,
        special: e.special,
        spreadMonths: e.spreadMonths,
        spreadInterval: e.spreadInterval,
        refundOf: refundLinks.sources.get(e.id) ?? null,
        refunds: refundLinks.refunds.get(e.id) ?? [],
        origin: e.origin,
        lines: e.lines
            .slice()
            .sort((x, y) => x.order - y.order || x.id - y.id)
            .map((l) => ({
                id: l.id,
                name: l.name,
                amount: l.amount,
                categoryId: l.categoryId,
                categoryLabel: categoryLabel(categoriesById, l.categoryId),
                suggestedCategoryId: l.categoryId == null ? l.suggestedCategoryId : null,
                suggestedLabel: l.categoryId == null && l.suggestedCategoryId != null ? categoryLabel(categoriesById, l.suggestedCategoryId) : null,
                pointPayment: l.pointPayment,
            })),
        counterparty: e.counterparty,
        advances: e.advances
            .slice()
            .sort((x, y) => x.order - y.order || x.id - y.id)
            .map((a) => ({ counterparty: a.counterparty, amount: a.amount })),
        advanceRemaining: debts.remainingByEntry.get(e.id)?.lent ?? 0,
        payLaterRemaining: debts.remainingByEntry.get(e.id)?.borrowed ?? 0,
        subscriptionId: e.subscriptionId != null && subscriptionNames.has(e.subscriptionId) ? e.subscriptionId : null,
        subscriptionName: e.subscriptionId != null ? subscriptionNames.get(e.subscriptionId) ?? null : null,
        payments: e.payments
            .slice()
            .sort((x, y) => x.order - y.order || x.id - y.id)
            .map((p) => ({ accountId: p.accountId, accountName: accountsById.get(p.accountId)?.name ?? null, amount: p.amount })),
        rewardOverride: e.rewardOverride,
        rewardOverrideNote: e.rewardOverrideNote,
        pointRateBp: e.pointRateBp,
        pointEarnings: e.pointEarnings
            .filter((p) => !isRemovedPointEarning(p, accountsById.get(p.accountId)))
            .sort((x, y) => x.order - y.order || x.id - y.id)
            .map((p) => ({ accountId: p.accountId, points: p.points })),
        pointTotal: entryPointTotal(e, [...accountsById.values()]),
        rewardAutoReason: rewardAutoExclusionReason({
            kind: e.kind,
            place: e.place,
            memo: e.memo,
            toAccount: e.toAccountId != null ? accountsById.get(e.toAccountId) ?? null : null,
            lines: e.lines.map((l) => ({ name: l.name, categoryLabel: categoryLabel(categoriesById, l.categoryId) })),
        }),
    }
}

/** 口座の履歴ページ（#900）。その口座が出金元・入金先・分けた支払いの口座（#944）の取引を全期間、新しい順に `limit` 件まで */
export interface LedgerAccountHistoryData {
    account: LedgerAccountView
    accounts: LedgerAccountView[]
    categories: LedgerCategoryView[]
    /** 口座の編集ダイアログ（#1051）で、口座に紐づける資産カテゴリの選択肢 */
    assetCategories: AssetCategoryChoice[]
    entries: LedgerEntryView[]
    /** `limit` を超えて続きがあるか */
    hasMore: boolean
    limit: number
    today: string
    counterpartyNames: string[]
    /** 残高の推移グラフ用の日末残高（#962） */
    balanceSeries: BalanceSeries
    /** この口座の残高の記録（#2077）。新しい順 */
    balanceRecords: BalanceRecordView[]
}

export async function loadAccountHistory(userId: string, accountId: number, rawLimit: number): Promise<LedgerAccountHistoryData | null> {
    const limit = normalizeHistoryLimit(rawLimit)
    const accountRows = await loadAccountRows(userId)
    const selected = accountRows.find((a) => a.id === accountId)
    if (!selected) return null
    const [categoryRows, lineCounts, balanceRows, entryRows, links] = await Promise.all([
        prisma.ledgerCategory.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }),
        prisma.ledgerLine.groupBy({
            by: ["categoryId"],
            where: { entry: { userId }, categoryId: { not: null } },
            _count: { _all: true },
        }),
        loadBalanceRows(userId),
        prisma.ledgerEntry.findMany({
            where: accountEntryWhere(userId, accountId),
            include: ENTRY_INCLUDE,
            orderBy: [{ date: "desc" }, { time: "desc" }, { id: "desc" }],
            take: limit + 1,
        }),
        loadAccountLinks(userId),
        loadPointOrder(userId),
    ])
    const debts = await loadDebtSummary(userId)
    const rewards = await loadRewardProgress(userId, accountRows, getCalendarDayKey(new Date()))
    const points = await loadPointAccruals(userId, accountRows, getCalendarDayKey(new Date()))
    const feedSynced = await loadFeedSyncedAccountIds(userId)
    const mileages = await loadMileageProgress(userId, accountRows, getCalendarDayKey(new Date()))
    const subscriptionNames = await loadSubscriptionNames(userId, entryRows.map((e) => e.subscriptionId))
    const refundLinks = await loadRefundLinks(userId, entryRows)
    const accountsById = new Map(accountRows.map((a) => [a.id, a]))
    const categoriesById = new Map(categoryRows.map((c) => [c.id, c]))
    const lineCountById = new Map(lineCounts.map((row) => [row.categoryId as number, row._count._all]))
    const accounts = accountRows.map((a) => toAccountView(a, balanceRows, links, rewards, points, mileages, feedSynced))
    const today = getCalendarDayKey(new Date())
    return {
        account: accounts.find((a) => a.id === accountId) as LedgerAccountView,
        accounts,
        categories: categoryRows.map((c) => toCategoryView(c, lineCountById)),
        assetCategories: links.choices,
        balanceSeries: computeBalanceSeries(selected, balanceRows, today),
        balanceRecords: [...selected.balanceRecords].reverse(),
        entries: entryRows.slice(0, limit).map((e) => toEntryView(e, accountsById, categoriesById, debts, subscriptionNames, refundLinks)),
        hasMore: entryRows.length > limit,
        limit,
        today,
        counterpartyNames: debts.people.map((p) => p.name),
    }
}

/** サマリーの日別明細から開く取引1件（#1254）。サマリーの期間は取引明細タブの期間と独立なので、id で引く */
export async function loadLedgerEntryView(userId: string, entryId: number): Promise<LedgerEntryView | null> {
    const row = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId }, include: ENTRY_INCLUDE })
    if (!row) return null
    const [accountRows, categoryRows, debts, subscriptionNames, refundLinks] = await Promise.all([
        prisma.ledgerAccount.findMany({ where: { userId } }),
        prisma.ledgerCategory.findMany({ where: { userId } }),
        loadDebtSummary(userId),
        loadSubscriptionNames(userId, [row.subscriptionId]),
        loadRefundLinks(userId, [row]),
    ])
    return toEntryView(
        row,
        new Map(accountRows.map((a) => [a.id, a])),
        new Map(categoryRows.map((c) => [c.id, c])),
        debts,
        subscriptionNames,
        refundLinks
    )
}

/** 取引の編集ダイアログ（`EntryFormDialog`）が要る選択肢。Zaim新着の確認画面（#1385）が使う */
export interface EntryFormOptions {
    accounts: LedgerAccountView[]
    categories: LedgerCategoryView[]
    counterpartyNames: string[]
    today: string
}

export async function loadEntryFormOptions(userId: string): Promise<EntryFormOptions> {
    const [accountRows, categoryRows, lineCounts, balanceRows, links, debts, feedSynced] = await Promise.all([
        loadAccountRows(userId),
        prisma.ledgerCategory.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }),
        prisma.ledgerLine.groupBy({
            by: ["categoryId"],
            where: { entry: { userId }, categoryId: { not: null } },
            _count: { _all: true },
        }),
        loadBalanceRows(userId),
        loadAccountLinks(userId),
        loadDebtSummary(userId),
        loadFeedSyncedAccountIds(userId),
    ])
    const lineCountById = new Map(lineCounts.map((row) => [row.categoryId as number, row._count._all]))
    return {
        // 取引の編集ダイアログの選択肢には特典の進捗は要らない
        accounts: accountRows.map((a) => toAccountView(a, balanceRows, links, new Map(), new Map(), new Map(), feedSynced)),
        categories: categoryRows.map((c) => toCategoryView(c, lineCountById)),
        counterpartyNames: debts.people.map((p) => p.name),
        today: getCalendarDayKey(new Date()),
    }
}

/** 取引明細の検索（#1755）。全期間から条件に合う取引を新しい順に `limit` 件まで。件数と合計は全件ぶん */
export interface LedgerSearchData extends EntryFormOptions {
    entries: LedgerEntryView[]
    count: number
    expense: number
    income: number
    hasMore: boolean
    limit: number
    /** 期間の早見ボタン。家計簿の期間の区切り（給料日など）に合わせる */
    periods: { current: LedgerPeriod; previous: LedgerPeriod }
}

export async function loadLedgerSearch(userId: string, filters: LedgerSearchFilters, rawLimit: number): Promise<LedgerSearchData> {
    const limit = normalizeHistoryLimit(rawLimit)
    const options = await loadEntryFormOptions(userId)
    const where = buildSearchWhere(userId, filters, options.categories)
    const expenseWhere = countedSearchWhere(where, "EXPENSE")
    // 件数と合計は全件ぶんなので、行を読み込まずにDBで数える（#1763）
    const [entryRows, count, expenseSum, advancedRows, incomeSum, accountRows, { mode, payday }] = await Promise.all([
        prisma.ledgerEntry.findMany({
            where,
            include: ENTRY_INCLUDE,
            orderBy: [{ date: "desc" }, { time: "desc" }, { id: "desc" }],
            take: limit,
        }),
        prisma.ledgerEntry.count({ where }),
        prisma.ledgerEntry.aggregate({ where: expenseWhere, _sum: { amount: true } }),
        prisma.ledgerEntry.findMany({
            where: { AND: [expenseWhere, { advances: { some: {} } }] },
            select: { amount: true, advances: { select: { amount: true } } },
        }),
        prisma.ledgerEntry.aggregate({ where: countedSearchWhere(where, "INCOME"), _sum: { amount: true } }),
        prisma.ledgerAccount.findMany({ where: { userId } }),
        loadPeriodSettings(userId),
    ])
    const [debts, subscriptionNames, refundLinks] = await Promise.all([
        loadDebtSummary(userId),
        loadSubscriptionNames(userId, entryRows.map((e) => e.subscriptionId)),
        loadRefundLinks(userId, entryRows),
    ])
    const accountsById = new Map(accountRows.map((a) => [a.id, a]))
    const categoriesById = new Map(options.categories.map((c) => [c.id, c]))
    const current = periodContaining(options.today, mode, payday)
    return {
        ...options,
        entries: entryRows.map((e) => toEntryView(e, accountsById, categoriesById, debts, subscriptionNames, refundLinks)),
        count,
        expense: searchExpenseTotal(expenseSum._sum.amount ?? 0, advancedRows),
        income: incomeSum._sum.amount ?? 0,
        hasMore: count > limit,
        limit,
        periods: { current, previous: shiftPeriod(current, -1, mode, payday) },
    }
}

export async function loadLedgerPage(userId: string, offset: number): Promise<LedgerPageData> {
    const { mode, payday } = await loadPeriodSettings(userId)
    const today = getCalendarDayKey(new Date())
    const safeOffset = Number.isInteger(offset) ? Math.max(-240, Math.min(240, offset)) : 0
    const period = shiftPeriod(periodContaining(today, mode, payday), safeOffset, mode, payday)

    const [accountRows, categoryRows, lineCounts, balanceRows, entryRows, links, pointOrder] = await Promise.all([
        loadAccountRows(userId),
        prisma.ledgerCategory.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }),
        prisma.ledgerLine.groupBy({
            by: ["categoryId"],
            where: { entry: { userId }, categoryId: { not: null } },
            _count: { _all: true },
        }),
        // 残高は全期間の取引から出す
        loadBalanceRows(userId),
        prisma.ledgerEntry.findMany({
            where: { userId, date: { gte: period.start, lte: period.end } },
            include: ENTRY_INCLUDE,
            orderBy: [{ date: "desc" }, { time: "desc" }, { id: "desc" }],
        }),
        loadAccountLinks(userId),
        loadPointOrder(userId),
    ])
    const debts = await loadDebtSummary(userId)
    const rewards = await loadRewardProgress(userId, accountRows, getCalendarDayKey(new Date()))
    const points = await loadPointAccruals(userId, accountRows, getCalendarDayKey(new Date()))
    const feedSynced = await loadFeedSyncedAccountIds(userId)
    const mileages = await loadMileageProgress(userId, accountRows, getCalendarDayKey(new Date()))
    const subscriptionNames = await loadSubscriptionNames(userId, entryRows.map((e) => e.subscriptionId))
    const refundLinks = await loadRefundLinks(userId, entryRows)

    const accountsById = new Map(accountRows.map((a) => [a.id, a]))
    const categoriesById = new Map(categoryRows.map((c) => [c.id, c]))
    const lineCountById = new Map(lineCounts.map((row) => [row.categoryId as number, row._count._all]))

    const accounts = accountRows.map((a) => toAccountView(a, balanceRows, links, rewards, points, mileages, feedSynced))

    const categories = categoryRows.map((c) => toCategoryView(c, lineCountById))

    const entries = entryRows.map((e) => toEntryView(e, accountsById, categoriesById, debts, subscriptionNames, refundLinks))

    // 按分した支出（#1252）は、期間より前に払ったものも月ごとに展開して数える
    const spreadRows = await prisma.ledgerEntry.findMany({
        where: { userId, ...spreadLookbackWhere(period.start) },
        include: ENTRY_INCLUDE,
    })
    const summary = summarizeLedger(
        expandSpread(
            [...entryRows, ...spreadRows].map((e) => ({
                date: e.date,
                spreadMonths: e.spreadMonths,
                spreadInterval: e.spreadInterval,
                kind: e.kind,
                status: e.status,
                amount: e.amount,
                excludeFromTotals: e.excludeFromTotals,
                special: e.special,
                toAccountId: e.toAccountId,
                toAccountKind: e.toAccountId != null ? accountsById.get(e.toAccountId)?.kind ?? null : null,
                advanceTotal: e.advances.reduce((acc, a) => acc + a.amount, 0),
                lines: e.lines.map((l) => ({ amount: l.amount, categoryId: l.categoryId })),
            })),
            period
        ),
        categoryRows.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, order: c.order, workRelated: c.workRelated }))
    )

    return {
        period,
        mode,
        offset: safeOffset,
        today,
        entries,
        summary,
        accounts,
        categories,
        assetCategories: links.choices,
        debts: {
            lentTotal: debts.lentTotal,
            lentPeople: debts.lentPeople,
            borrowedTotal: debts.borrowedTotal,
            borrowedPeople: debts.borrowedPeople,
        },
        counterpartyNames: debts.people.map((p) => p.name),
        pointOrder,
    }
}

/** 「ポイント」区画の並びを読む（#1579） */
async function loadPointOrder(userId: string): Promise<string[]> {
    const rows = await prisma.ledgerPointOrder.findMany({ where: { userId }, orderBy: { position: "asc" }, select: { itemKey: true } })
    return rows.map((r) => r.itemKey)
}

/** 「ポイント」区画の並びを保存する。区画の全項目のキーを新しい順に渡し、前の並びは全部置き換える（#1579） */
export async function saveLedgerPointOrder(userId: string, itemKeys: string[]): Promise<void> {
    const keys = [...new Set(itemKeys.filter((k) => typeof k === "string" && k.length > 0 && k.length <= 191))]
    await prisma.$transaction([
        prisma.ledgerPointOrder.deleteMany({ where: { userId } }),
        prisma.ledgerPointOrder.createMany({ data: keys.map((itemKey, position) => ({ userId, itemKey, position })) }),
    ])
}

/** Zaim由来のポイントの表示名・色・非表示を保存する（#1603）。最後に見た残高（`lastSeenAmount`）には触れない */
export async function saveLedgerPointSetting(
    userId: string,
    input: { itemKey: string; displayName: string | null; color: string | null; hidden: boolean }
): Promise<void> {
    const itemKey = input.itemKey
    if (!itemKey.startsWith("zaim:") || itemKey.length <= "zaim:".length || itemKey.length > 191) throw new Error("ポイントを特定できません")
    const displayName = input.displayName?.trim() || null
    if (displayName && displayName.length > 32) throw new Error("表示名は32文字以内で入力してください")
    const color = input.color?.trim() || null
    if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("色の指定が正しくありません")
    await prisma.ledgerPointSetting.upsert({
        where: { userId_itemKey: { userId, itemKey } },
        create: { userId, itemKey, displayName, color, hidden: input.hidden },
        update: { displayName, color, hidden: input.hidden },
    })
}

/* ───────────── 立て替え・後払い（#880） ───────────── */

/**
 * 全期間の立て替え・後払い・精算から、人ごとの貸し借りを出す。
 * 照合待ち（同じ支払いか決まっていないカード明細。#818）の立て替えも数える（統合すると残る側の取引へ移る）。
 */
export async function loadDebtSummary(userId: string): Promise<DebtSummary> {
    const [advanceRows, payLaterRows, settlementRows, accounts] = await Promise.all([
        prisma.ledgerAdvance.findMany({
            where: { userId, entry: { userId, kind: "EXPENSE" } },
            select: {
                counterparty: true,
                amount: true,
                entry: { select: { id: true, date: true, place: true, lines: { select: { name: true }, take: 1, orderBy: { order: "asc" } } } },
            },
        }),
        prisma.ledgerEntry.findMany({
            where: { userId, kind: "EXPENSE", counterparty: { not: null } },
            select: { id: true, date: true, place: true, amount: true, counterparty: true, lines: { select: { name: true }, take: 1, orderBy: { order: "asc" } } },
        }),
        prisma.ledgerEntry.findMany({
            where: { userId, kind: "SETTLEMENT", counterparty: { not: null } },
            select: { id: true, date: true, amount: true, counterparty: true, fromAccountId: true, toAccountId: true, memo: true },
        }),
        prisma.ledgerAccount.findMany({ where: { userId }, select: { id: true, name: true, shortName: true } }),
    ])
    const accountName = (id: number | null) => {
        const account = id != null ? accounts.find((a) => a.id === id) : undefined
        return account ? account.shortName || account.name : null
    }
    const titleOf = (place: string | null, lines: { name: string }[]) => place || lines[0]?.name || "支出"
    const advances: DebtSourceItem[] = advanceRows.map((a) => ({
        entryId: a.entry.id,
        date: a.entry.date,
        title: titleOf(a.entry.place, a.entry.lines),
        counterparty: a.counterparty,
        amount: a.amount,
    }))
    const payLater: DebtSourceItem[] = payLaterRows.map((e) => ({
        entryId: e.id,
        date: e.date,
        title: titleOf(e.place, e.lines),
        counterparty: e.counterparty as string,
        amount: e.amount,
    }))
    const settlements: SettlementItem[] = settlementRows.map((e) => ({
        entryId: e.id,
        date: e.date,
        counterparty: e.counterparty as string,
        amount: e.amount,
        direction: e.toAccountId != null ? "collect" : "pay",
        accountId: e.toAccountId ?? e.fromAccountId,
        accountName: accountName(e.toAccountId ?? e.fromAccountId),
        memo: e.memo,
    }))
    return summarizeDebts(advances, payLater, settlements)
}

export interface DebtAccountChoice {
    id: number
    name: string
    shortName: string | null
    kind: LedgerAccountKindValue
    hidden: boolean
}

export interface LedgerDebtPageData {
    people: DebtSummary["people"]
    overview: LedgerDebtOverview
    /** 回収・支払いの口座の選択肢 */
    accounts: DebtAccountChoice[]
    today: string
}

/** 立て替え・後払いの画面（`/ledger/advances`）のデータ */
export async function loadDebtPage(userId: string): Promise<LedgerDebtPageData> {
    const [debts, accounts] = await Promise.all([
        loadDebtSummary(userId),
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, name: true, shortName: true, kind: true, hidden: true },
            orderBy: [{ order: "asc" }, { id: "asc" }],
        }),
    ])
    return {
        people: debts.people,
        overview: {
            lentTotal: debts.lentTotal,
            lentPeople: debts.lentPeople,
            borrowedTotal: debts.borrowedTotal,
            borrowedPeople: debts.borrowedPeople,
        },
        accounts,
        today: getCalendarDayKey(new Date()),
    }
}

/** 回収・支払いを記録する（精算の取引を作る）。収支には入らず、口座の残高だけが動く */
export async function createSettlement(userId: string, input: ParsedSettlement): Promise<number> {
    return prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [input.accountId])
        const entry = await tx.ledgerEntry.create({
            data: {
                userId,
                kind: "SETTLEMENT",
                status: "CONFIRMED",
                date: input.date,
                amount: input.amount,
                fromAccountId: input.direction === "pay" ? input.accountId : null,
                toAccountId: input.direction === "collect" ? input.accountId : null,
                counterparty: input.counterparty,
                memo: input.memo,
                origin: "MANUAL",
            },
        })
        return entry.id
    })
}

export async function updateSettlement(userId: string, entryId: number, input: ParsedSettlement): Promise<void> {
    const existing = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId, kind: "SETTLEMENT" }, select: { id: true } })
    if (!existing) throw new Error("精算の取引が見つかりません")
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [input.accountId])
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                date: input.date,
                amount: input.amount,
                fromAccountId: input.direction === "pay" ? input.accountId : null,
                toAccountId: input.direction === "collect" ? input.accountId : null,
                counterparty: input.counterparty,
                memo: input.memo,
            },
        })
    })
}

function advanceRows(userId: string, advances: ParsedEntry["advances"]) {
    return advances.map((a, index) => ({ userId, counterparty: a.counterparty, amount: a.amount, order: index }))
}

function paymentRows(userId: string, payments: ParsedEntry["payments"]) {
    return payments.map((p, index) => ({ userId, accountId: p.accountId, amount: p.amount, order: index }))
}

/**
 * 分けた支払いの代表の口座（`fromAccountId`）を決める（#944）。反映待ちなら明細が届く口座がちょうど1つでなければ断る。
 * 分けていない取引はそのまま返す。口座がその利用者のものかは、続く `lockAccountsForWrite` で確かめる。
 */
async function resolvePaymentAccounts(userId: string, input: ParsedEntry): Promise<ParsedEntry> {
    if (input.payments.length === 0) return input
    // 「あとで決める」の行を持つ支払い（#1239）。出金元は未定のまま、反映待ちとして残す
    if (isLaterSplit(input)) {
        if (input.status !== "PENDING_STATEMENT") throw new Error("支払いを「あとで決める」にできるのは、反映待ちの取引だけです")
        return { ...input, fromAccountId: null, counterparty: null }
    }
    const feeds = await prisma.ledgerAccount.findMany({
        where: { userId, id: { in: input.payments.map((p) => p.accountId) } },
        select: { id: true, hasStatementFeed: true },
    })
    const feedIds = new Set(feeds.filter((a) => a.hasStatementFeed).map((a) => a.id))
    const primary = primaryPaymentAccount(input.payments, input.status === "PENDING_STATEMENT", (id) => feedIds.has(id))
    if (!primary.ok) throw new Error(primary.error)
    return { ...input, fromAccountId: primary.accountId, counterparty: null }
}

/* ───────────── 取引 ───────────── */

export async function assertCategoriesUsable(userId: string, kind: ParsedEntry["kind"], lines: ParsedEntry["lines"]): Promise<void> {
    const wanted = [...new Set(lines.map((l) => l.categoryId).filter((id): id is number => id != null))]
    if (wanted.length === 0) return
    const rows = await prisma.ledgerCategory.findMany({
        where: { userId, id: { in: wanted } },
        select: { id: true, kind: true },
    })
    if (rows.length !== wanted.length) throw new Error("カテゴリが見つかりません")
    const expected = kind === "INCOME" ? "INCOME" : "EXPENSE"
    if (rows.some((r) => r.kind !== expected)) {
        throw new Error(kind === "INCOME" ? "収入には収入のカテゴリを選んでください" : "支出には支出のカテゴリを選んでください")
    }
}

function lineRows(lines: ParsedEntry["lines"]) {
    return lines.map((line, index) => ({
        order: index,
        name: line.name,
        amount: line.amount,
        categoryId: line.categoryId,
        classifiedBy: line.categoryId != null ? ("MANUAL" as const) : null,
        pointPayment: line.pointPayment === true,
    }))
}

export async function createEntry(userId: string, parsed: ParsedEntry): Promise<number> {
    await assertCategoriesUsable(userId, parsed.kind, parsed.lines)
    const input = await resolvePaymentAccounts(userId, parsed)
    return prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [input.fromAccountId, input.toAccountId, ...input.payments.map((p) => p.accountId)])
        return createEntryInTx(tx, userId, input)
    })
}

/** 取引1件を作る本体。カテゴリの確認と口座のロックは呼び出し側で済ませる */
export async function createEntryInTx(tx: Prisma.TransactionClient, userId: string, input: ParsedEntry): Promise<number> {
    await assertRefundSource(tx, userId, input.refundOfEntryId, null)
    await assertPointEarningAccounts(tx, userId, input.pointEarnings)
    const entry = await tx.ledgerEntry.create({
        data: {
            userId,
            kind: input.kind,
            status: input.status,
            date: input.date,
            time: input.time,
            amount: input.amount,
            fromAccountId: input.fromAccountId,
            toAccountId: input.toAccountId,
            place: input.place,
            memo: input.memo,
            excludeFromTotals: input.excludeFromTotals,
            special: input.special,
            spreadMonths: input.spreadMonths,
            spreadInterval: input.spreadInterval,
            refundOfEntryId: input.refundOfEntryId,
            counterparty: input.counterparty,
            ...rewardOverrideData(input),
            ...pointRateData(input),
            origin: "MANUAL",
            lines: { create: lineRows(input.lines) },
            advances: { create: advanceRows(userId, input.advances) },
            payments: { create: paymentRows(userId, input.payments) },
            ...(input.pointEarnings ? { pointEarnings: { create: pointEarningRows(userId, input.pointEarnings) } } : {}),
        },
    })
    return entry.id
}

/**
 * 編集で品目を作り直すときに、元の品目から取り込み元の分類名と分類の由来を引き継ぐ。
 * カテゴリを変えた品目は人が決めたもの（MANUAL）にする。
 * AIの記録（試した時刻・候補・確信度）も引き継ぐ。落とすと、メモを直しただけで候補と確信度が消え、AIをもう一度呼ぶことになる（#848）。
 */
function lineRowsForUpdate(
    lines: ParsedEntry["lines"],
    previous: {
        id: number
        categoryId: number | null
        sourceCategoryName: string | null
        sourceGenreName: string | null
        classifiedBy: "MANUAL" | "HISTORY" | "AI" | "SOURCE" | "RULE" | null
        aiCheckedAt: Date | null
        suggestedCategoryId: number | null
        aiConfidence: number | null
    }[]
) {
    const byId = new Map(previous.map((p) => [p.id, p]))
    return lines.map((line, index) => {
        const before = line.id != null ? byId.get(line.id) : undefined
        const unchanged = before !== undefined && before.categoryId === line.categoryId
        return {
            order: index,
            name: line.name,
            amount: line.amount,
            categoryId: line.categoryId,
            sourceCategoryName: before?.sourceCategoryName ?? null,
            sourceGenreName: before?.sourceGenreName ?? null,
            classifiedBy: unchanged ? before.classifiedBy : line.categoryId != null ? ("MANUAL" as const) : null,
            aiCheckedAt: before?.aiCheckedAt ?? null,
            suggestedCategoryId: before?.suggestedCategoryId ?? null,
            aiConfidence: before?.aiConfidence ?? null,
            pointPayment: line.pointPayment === true,
        }
    })
}

/** 取引の更新で読む既存の項目（手直しの記録と品目の引き継ぎに使う） */
const ENTRY_UPDATE_SELECT = {
    kind: true,
    status: true,
    date: true,
    amount: true,
    fromAccountId: true,
    toAccountId: true,
    place: true,
    memo: true,
    excludeFromTotals: true,
    sourceProvider: true,
    editedFields: true,
    payments: { orderBy: [{ order: "asc" }, { id: "asc" }], select: { accountId: true, amount: true } },
    lines: {
        orderBy: [{ order: "asc" }, { id: "asc" }],
        select: {
            id: true,
            name: true,
            amount: true,
            categoryId: true,
            sourceCategoryName: true,
            sourceGenreName: true,
            classifiedBy: true,
            aiCheckedAt: true,
            suggestedCategoryId: true,
            aiConfidence: true,
        },
    },
} satisfies Prisma.LedgerEntrySelect

type EntryForUpdate = Prisma.LedgerEntryGetPayload<{ select: typeof ENTRY_UPDATE_SELECT }>

async function loadEntryForUpdate(db: Prisma.TransactionClient, userId: string, entryId: number): Promise<EntryForUpdate> {
    const existing = await db.ledgerEntry.findFirst({ where: { id: entryId, userId }, select: ENTRY_UPDATE_SELECT })
    if (!existing) throw new Error("取引が見つかりません")
    if (existing.kind === "ADJUSTMENT") throw new Error("残高調整は編集できません。削除して残高を直し直してください")
    if (existing.kind === "SETTLEMENT") throw new Error("精算は回収・支払いの記録から直してください")
    return existing
}

/**
 * 呼び出し側のトランザクションの中で取引を書き換える。取り込んだ取引なら手直しした項目を `editedFields` に足す。
 * 口座のロックと返金元の検証もここで行う。`input` は `resolvePaymentAccounts` を通したもの
 */
async function writeEntryUpdateInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    entryId: number,
    existing: EntryForUpdate,
    input: ParsedEntry
): Promise<void> {
    // 分けた支払いを足した・変えた・外したときは、口座を手直ししたものとして覚える（取り込み元の口座で上書きしない。#944）
    const paymentsKey = (rows: readonly { accountId: number; amount: number }[]) => JSON.stringify(rows.map((p) => [p.accountId, p.amount]))
    const paymentsEdited = paymentsKey(existing.payments) !== paymentsKey(input.payments)
    // 取り込んだ取引は、手直しした項目を覚えておく。取り込み元が変わってもその項目は自動で上書きしない（Issue #817）
    const editedFieldsUpdate =
        existing.sourceProvider != null
            ? {
                  editedFields: [
                      ...new Set([
                          ...readEditedFields(existing.editedFields),
                          ...detectEditedFields(existing, {
                              ...input,
                              lines: input.lines.map((l) => ({ name: l.name, amount: l.amount, categoryId: l.categoryId })),
                          }),
                          ...(paymentsEdited ? (["accounts"] as const) : []),
                      ]),
                  ],
              }
            : {}
    await lockAccountsForWrite(tx, userId, [input.fromAccountId, input.toAccountId, ...input.payments.map((p) => p.accountId)])
    // 品目より先に取引の行をロックする（#1673）。支払い側からの紐づけ（`linkReceiptToPayment`）は取引 → 品目の順にロックするので、
    // ここで品目を先に消すと順序が逆になりデッドロックし得る。ロックしてから読むので、開いたあとの紐づけの変更も見える
    const [locked] = await tx.$queryRaw<{ refundOfEntryId: number | null }[]>`SELECT refundOfEntryId FROM LedgerEntry WHERE id = ${entryId} AND userId = ${userId} FOR UPDATE`
    if (!locked) throw new Error("取引が見つかりません")
    const refundOfEntryId = await resolveRefundOfEntryIdOnUpdate(tx, userId, entryId, input, locked.refundOfEntryId)
    await assertPointEarningAccounts(tx, userId, input.pointEarnings)
    await tx.ledgerLine.deleteMany({ where: { entryId } })
    await tx.ledgerAdvance.deleteMany({ where: { entryId, userId } })
    await tx.ledgerPayment.deleteMany({ where: { entryId, userId } })
    // ポイント還元（#1583）は送られたときだけ作り直す（送らない経路では既存の行を残す）
    // 作り直す行には、Zaimの残高に含まれているぶん（#1977）を口座ごとに引き継ぐ
    const previousEarnings = input.pointEarnings
        ? await tx.ledgerPointEarning.findMany({ where: { entryId, userId }, select: { accountId: true, zaimCountedPoints: true } })
        : []
    // 消した手入力の行に基準値があれば 0pt の行として残し、残高の差分と追加し直しに使う（`isRemovedPointEarning`）
    const removedIds = previousEarnings
        .filter((p) => p.zaimCountedPoints > 0 && !input.pointEarnings?.some((e) => e.accountId === p.accountId))
        .map((p) => p.accountId)
    const keptAsZero = removedIds.length === 0
        ? []
        : await tx.ledgerAccount.findMany({ where: { userId, id: { in: removedIds }, pointSourceAccountId: null }, select: { id: true } })
    if (input.pointEarnings) await tx.ledgerPointEarning.deleteMany({ where: { entryId, userId } })
    await tx.ledgerEntry.update({
        where: { id: entryId },
        data: {
            kind: input.kind,
            status: input.status,
            date: input.date,
            time: input.time,
            amount: input.amount,
            fromAccountId: input.fromAccountId,
            toAccountId: input.toAccountId,
            place: input.place,
            memo: input.memo,
            excludeFromTotals: input.excludeFromTotals,
            special: input.special,
            spreadMonths: input.spreadMonths,
            spreadInterval: input.spreadInterval,
            refundOfEntryId,
            counterparty: input.counterparty,
            ...rewardOverrideData(input),
            ...pointRateData(input),
            ...editedFieldsUpdate,
            // 金額・口座・支払いを人が変えたら、レシートの紐付けで変えた記録は捨てる（外しても人の編集を戻さない。#1699）
            ...(paymentsEdited || existing.amount !== input.amount || existing.fromAccountId !== input.fromAccountId
                ? { receiptSplitRestore: Prisma.DbNull }
                : {}),
            lines: { create: lineRowsForUpdate(input.lines, existing.lines) },
            advances: { create: advanceRows(userId, input.advances) },
            payments: { create: paymentRows(userId, input.payments) },
            ...(input.pointEarnings
                ? { pointEarnings: { create: pointEarningRows(userId, [...input.pointEarnings, ...keptAsZero.map((a) => ({ accountId: a.id, points: 0 }))], previousEarnings) } }
                : {}),
        },
    })
}

export async function updateEntry(userId: string, entryId: number, parsed: ParsedEntry): Promise<void> {
    const existing = await loadEntryForUpdate(prisma, userId, entryId)
    if (existing.status === "MATCH_PENDING" && parsed.payments.length > 0) {
        throw new Error("紐付け待ちのカード明細は支払いを分けられません。先に紐付けを確認してください")
    }
    await assertCategoriesUsable(userId, parsed.kind, parsed.lines)
    const input = await resolvePaymentAccounts(userId, parsed)
    await prisma.$transaction((tx) => writeEntryUpdateInTx(tx, userId, entryId, existing, input))
}

/* ───────────── 収入と支出を振替にまとめる（#1368） ───────────── */

const TRANSFER_MERGE_SELECT = {
    id: true,
    kind: true,
    status: true,
    date: true,
    time: true,
    amount: true,
    fromAccountId: true,
    toAccountId: true,
    origin: true,
    place: true,
    memo: true,
    counterparty: true,
    spreadMonths: true,
    refundOfEntryId: true,
    excludeFromTotals: true,
    fromAccount: { select: { name: true } },
    toAccount: { select: { name: true } },
    _count: {
        select: {
            lines: true,
            advances: true,
            payments: true,
            // 消した手入力のポイントの基準値を残す 0pt の行（画面に出ない。#1977）は数えない
            pointEarnings: { where: { OR: [{ points: { not: 0 } }, { zaimCountedPoints: 0 }] } },
        },
    },
} satisfies Prisma.LedgerEntrySelect

type TransferMergeRow = Prisma.LedgerEntryGetPayload<{ select: typeof TRANSFER_MERGE_SELECT }>

/** まとめる候補の表示 */
export interface MergeCandidateView {
    id: number
    kind: "EXPENSE" | "INCOME" | "TRANSFER"
    date: string
    amount: number
    fromAccountName: string | null
    toAccountName: string | null
    place: string | null
    /** 取り込んだ取引か */
    imported: boolean
    excludeFromTotals: boolean
}

/** 返金の紐づけ（返金元になっている）を持つ取引の id */
async function refundSourceIds(db: Prisma.TransactionClient, userId: string, ids: number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set()
    const rows = await db.ledgerEntry.findMany({ where: { userId, refundOfEntryId: { in: ids } }, select: { refundOfEntryId: true } })
    return new Set(rows.map((r) => r.refundOfEntryId).filter((id): id is number => id != null))
}

function toMergeEntry(row: TransferMergeRow, refundSources: Set<number>): MergeEntry {
    return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        date: row.date,
        time: row.time,
        amount: row.amount,
        fromAccountId: row.fromAccountId,
        toAccountId: row.toAccountId,
        origin: row.origin,
        place: row.place,
        memo: row.memo,
        lineCount: row._count.lines,
        hasExtras:
            row._count.advances > 0 ||
            row._count.payments > 0 ||
            // ポイント付与は支出にだけ数えられる。振替へまとめると孤立・消失するので、まとめられない取引とする
            row._count.pointEarnings > 0 ||
            row.counterparty != null ||
            row.spreadMonths != null ||
            row.refundOfEntryId != null ||
            refundSources.has(row.id),
    }
}

function shiftDate(date: string, days: number): string {
    const [y, m, d] = date.split("-").map(Number)
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** 編集中の取引とまとめられる取引（同額・日付の差が7日以内）。編集中の取引がまとめられない形なら空 */
export async function loadMergeCandidates(userId: string, entryId: number): Promise<MergeCandidateView[]> {
    const base = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId }, select: TRANSFER_MERGE_SELECT })
    if (!base || (base.kind !== "INCOME" && base.kind !== "EXPENSE")) return []
    const rows = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            id: { not: entryId },
            amount: base.amount,
            status: "CONFIRMED",
            kind: { in: base.kind === "INCOME" ? ["EXPENSE", "TRANSFER"] : ["INCOME"] },
            date: { gte: shiftDate(base.date, -MERGE_MAX_DAY_GAP), lte: shiftDate(base.date, MERGE_MAX_DAY_GAP) },
        },
        select: TRANSFER_MERGE_SELECT,
        take: 50,
    })
    const refundSources = await refundSourceIds(prisma, userId, [base.id, ...rows.map((r) => r.id)])
    const byId = new Map(rows.map((r) => [r.id, r]))
    const picked = pickMergeCandidates(
        toMergeEntry(base, refundSources),
        rows.map((r) => toMergeEntry(r, refundSources))
    )
    return picked.map((c) => {
        const row = byId.get(c.id)!
        return {
            id: row.id,
            kind: row.kind as MergeCandidateView["kind"],
            date: row.date,
            amount: row.amount,
            fromAccountName: row.fromAccount?.name ?? null,
            toAccountName: row.toAccount?.name ?? null,
            place: row.place,
            imported: row.origin !== "MANUAL",
            excludeFromTotals: row.excludeFromTotals,
        }
    })
}

/**
 * 2件の取引を1件の振替にまとめる。片方を振替へ書き換え（取り込んだ取引なら手直しの記録を残す）、もう片方を消す。
 * 書き換えと削除は1つのトランザクションで行い、片方だけ成功する経路を作らない
 */
export async function mergeEntriesToTransfer(userId: string, entryId: number, partnerId: number): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const rows = await tx.ledgerEntry.findMany({ where: { userId, id: { in: [entryId, partnerId] } }, select: TRANSFER_MERGE_SELECT })
        const a = rows.find((r) => r.id === entryId)
        const b = rows.find((r) => r.id === partnerId)
        if (!a || !b) throw new Error("取引が見つかりません。画面を開き直してください")
        const refundSources = await refundSourceIds(tx, userId, [a.id, b.id])
        const result = planMerge(toMergeEntry(a, refundSources), toMergeEntry(b, refundSources))
        if (!result.ok) throw new Error(result.error)
        const { plan } = result
        await lockAccountsForWrite(tx, userId, [a.fromAccountId, a.toAccountId, b.fromAccountId, b.toAccountId])
        const existing = await loadEntryForUpdate(tx, userId, plan.keepId)
        await writeEntryUpdateInTx(tx, userId, plan.keepId, existing, {
            kind: "TRANSFER",
            status: "CONFIRMED",
            date: plan.transfer.date,
            time: plan.transfer.time,
            amount: plan.transfer.amount,
            fromAccountId: plan.transfer.fromAccountId,
            toAccountId: plan.transfer.toAccountId,
            place: plan.transfer.place,
            memo: plan.transfer.memo,
            // 振替は収支に入らない。「集計に含めない」は外す（#1343 の相殺・#822 の振替ルールと揃える）
            excludeFromTotals: false,
            special: false,
            spreadMonths: null,
            spreadInterval: null,
            refundOfEntryId: null,
            lines: [],
            advances: [],
            counterparty: null,
            payments: [],
        })
        await repointDuplicates(tx, userId, plan.removeId, plan.keepId)
        await deleteEntryInTx(tx, userId, plan.removeId)
        // 振替は支出でなくなるので、カード特典の上書き（#1532）は持ち越さない
        await tx.ledgerEntry.updateMany({ where: { id: plan.keepId, userId }, data: { rewardOverride: null, rewardOverrideNote: null } })
    })
}

export async function deleteEntry(userId: string, entryId: number): Promise<void> {
    await prisma.$transaction((tx) => deleteEntryInTx(tx, userId, entryId))
}

/** 呼び出し側のトランザクションの中で取引を消す。複数の取引をまとめて1つのトランザクションで消すときに使う */
export async function deleteEntryInTx(tx: Prisma.TransactionClient, userId: string, entryId: number): Promise<void> {
    // 品目より先に取引の行をロックする（#1673）。支払い側からの紐づけ（`linkReceiptToPayment`）と同じ順にそろえ、
    // 紐づけがこの取引をロックしてから書くので、下の `clearRefundLinks` のあとに紐づけが残らない
    const existing = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM LedgerEntry WHERE id = ${entryId} AND userId = ${userId} FOR UPDATE`
    if (existing.length === 0) throw new Error("取引が見つかりません")
    // relationMode = "prisma" のためDBの外部キーでは消えない。品目は明示的に消す。
    // 取り込んだ取引なら、次の取り込みで作り直さないよう取り込み元の明細に印を付ける（Issue #817）
    await tx.ledgerLine.deleteMany({ where: { entryId } })
    await tx.ledgerAdvance.deleteMany({ where: { entryId, userId } })
    await tx.ledgerPayment.deleteMany({ where: { entryId, userId } })
    await writeRemovedPointBaseAdjustments(tx, userId, [entryId])
    await tx.ledgerPointEarning.deleteMany({ where: { entryId, userId } })
    // この取引を返金元にしていた返金の紐づけを外す（#1259）
    await clearRefundLinks(tx, userId, [entryId])
    await tx.ledgerEntry.delete({ where: { id: entryId } })
    // もう一方の取り込み元で確認待ちの明細は取り込み直す。まとめ済みの明細は作り直さない（#2130）
    await releaseDuplicates(tx, userId, entryId, { pendingOnly: true })
    await tx.ledgerSourceRecord.updateMany({
        where: { userId, entryId },
        data: { entryId: null, ignoredAt: new Date(), state: "DISMISSED", pendingFields: Prisma.DbNull },
    })
}

/* ───────────── 口座 ───────────── */

/** 引き落とし設定を外す更新（#1141） */
export const CLEAR_WITHDRAWAL = { withdrawalAccountId: null, closingDay: null, paymentDay: null } as const

/** 引き落とし先に選べるのは、自分以外の、このユーザーの銀行口座（#1141） */
export async function assertWithdrawalAccount(userId: string, accountId: number | null, selfId: number | null): Promise<void> {
    if (accountId == null) return
    if (accountId === selfId) throw new Error("引き落とし口座にそのカード自身は選べません")
    const bank = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { kind: true } })
    if (!bank) throw new Error("引き落とし口座が見つかりません")
    if (bank.kind !== "BANK") throw new Error("引き落とし口座には銀行口座を選んでください")
}

export async function createAccount(userId: string, input: ParsedAccount): Promise<void> {
    const { assetCategoryIds, ...data } = input
    const purposeError = investmentPurposeError(data.purpose, assetCategoryIds.length)
    if (purposeError) throw new Error(purposeError)
    const duplicate = await prisma.ledgerAccount.findFirst({ where: { userId, name: data.name } })
    if (duplicate) throw new Error("同じ名前の口座があります")
    const last = await prisma.ledgerAccount.findFirst({ where: { userId }, orderBy: { order: "desc" }, select: { order: true } })
    await prisma.$transaction(async (tx) => {
        // 取得元の指定が無ければ、現金・ポイント・借金は明細を取らない（#2193）
        const importProvider = data.importProvider === undefined ? defaultImportProvider(data.kind, data.purpose) : data.importProvider
        const hasStatementFeed = importProvider === NO_PROVIDER ? false : data.hasStatementFeed
        const created = await tx.ledgerAccount.create({ data: { userId, ...data, importProvider, hasStatementFeed, order: (last?.order ?? -1) + 1 } })
        await linkAssetCategories(tx, userId, created.id, assetCategoryIds)
    })
}

export async function updateAccount(userId: string, accountId: number, input: ParsedAccount): Promise<void> {
    const { assetCategoryIds, ...data } = input
    const current = await prisma.ledgerAccount.findFirst({
        where: { id: accountId, userId },
        select: { purpose: true, importProvider: true, importSwitchDate: true },
    })
    if (!current) throw new Error("口座が見つかりません")
    // 投資として数えるのは投資資産と連携した口座だけ（#1030）。既に投資の口座は用途を変えるまでそのまま
    const purposeError = investmentPurposeError(data.purpose, assetCategoryIds.length, current.purpose)
    if (purposeError) throw new Error(purposeError)
    const duplicate = await prisma.ledgerAccount.findFirst({ where: { userId, name: data.name, id: { not: accountId } } })
    if (duplicate) throw new Error("同じ名前の口座があります")
    await prisma.$transaction(async (tx) => {
        // 引き落とし設定はクレジットカードの画面で保存する（#1605）。ここでは触れないが、カードでなくなった口座には残さない
        const isCard = data.kind === "CARD" || data.purpose === "CREDIT_CARD"
        const updated = await keepPointBaseOnUnsync(tx, userId, accountId, () =>
            tx.ledgerAccount.updateMany({ where: { id: accountId, userId }, data: isCard ? data : { ...data, ...CLEAR_WITHDRAWAL } })
        )
        if (updated.count === 0) throw new Error("口座が見つかりません")
        await linkAssetCategories(tx, userId, accountId, assetCategoryIds)
        if (data.importProvider === NO_PROVIDER && current.importProvider !== NO_PROVIDER) await confirmPendingEntries(tx, userId, accountId)
        // 取り込む明細が変わるので、次の定期実行が304で見送らないようにする
        const sourceChanged =
            data.importProvider !== undefined &&
            (data.importProvider !== current.importProvider || data.importSwitchDate !== current.importSwitchDate)
        if (sourceChanged) await invalidateLedgerSourceEtag(userId, tx)
    })
}

/**
 * 口座の中身として結び付ける資産カテゴリを、`categoryIds` ちょうどにする（#970）。
 * 外したカテゴリは結び付けなしに戻し、ほかの口座に結び付いていたカテゴリはこの口座へ移す（1つのカテゴリは1つの口座の中身）。
 */
async function linkAssetCategories(tx: Prisma.TransactionClient, userId: string, accountId: number, categoryIds: number[]): Promise<void> {
    await tx.category.updateMany({
        where: { userId, ledgerAccountId: accountId, id: { notIn: categoryIds } },
        data: { ledgerAccountId: null },
    })
    if (categoryIds.length > 0) {
        await tx.category.updateMany({ where: { userId, id: { in: categoryIds } }, data: { ledgerAccountId: accountId } })
    }
}

/**
 * 口座グループを作る・直す（#1066）。`from` が null なら新規作成。`accountIds` がグループの口座ちょうどになり、
 * 外れた口座は未分類へ戻る。ほかのグループの口座を選ぶと、そのグループから移る
 */
export async function saveAccountGroup(userId: string, from: string | null, name: string, accountIds: number[]): Promise<void> {
    if (accountIds.length === 0) throw new Error("口座を1つ以上選んでください")
    const owned = await prisma.ledgerAccount.count({ where: { userId, id: { in: accountIds } } })
    if (owned !== new Set(accountIds).size) throw new Error("口座が見つかりません。画面を開き直してください")
    if (name !== from) {
        const duplicate = await prisma.ledgerAccount.findFirst({ where: { userId, groupName: name }, select: { id: true } })
        if (duplicate) throw new Error("同じ名前のグループがあります")
    }
    await prisma.$transaction(async (tx) => {
        if (from !== null) {
            await tx.ledgerAccount.updateMany({ where: { userId, groupName: from, id: { notIn: accountIds } }, data: { groupName: null } })
        }
        await tx.ledgerAccount.updateMany({ where: { userId, id: { in: accountIds } }, data: { groupName: name } })
    })
}

/** 同じグループ名の口座をまとめて別のグループ名へ変える（#1035）。`to` が空なら未分類へ戻す */
export async function renameAccountGroup(userId: string, from: string, to: string | null): Promise<void> {
    const result = await prisma.ledgerAccount.updateMany({ where: { userId, groupName: from }, data: { groupName: to } })
    if (result.count === 0) throw new Error("グループが見つかりません")
}

/** 口座の表示順を保存する。`orderedIds` はユーザーの全口座（非表示も含む）のIDを新しい順に並べたもの */
export async function reorderLedgerAccounts(userId: string, orderedIds: number[]): Promise<void> {
    const rows = await prisma.ledgerAccount.findMany({ where: { userId }, select: { id: true } })
    const ownIds = new Set(rows.map((r) => r.id))
    const requested = new Set(orderedIds)
    const matches = requested.size === orderedIds.length && ownIds.size === requested.size && orderedIds.every((id) => ownIds.has(id))
    if (!matches) throw new Error("並び順を保存できませんでした。画面を開き直してください")
    await prisma.$transaction(orderedIds.map((id, order) => prisma.ledgerAccount.update({ where: { id }, data: { order } })))
}

export async function setAccountHidden(userId: string, accountId: number, hidden: boolean): Promise<void> {
    const updated = await prisma.ledgerAccount.updateMany({ where: { id: accountId, userId }, data: { hidden } })
    if (updated.count === 0) throw new Error("口座が見つかりません")
}

/** 口座を削除したときに消える取引の件数（確認欄に出す）。振替は相手側の口座の残高も変わるので分けて数える */
export interface AccountDeletionImpact {
    name: string
    entryCount: number
    /** うち、もう片方も口座に紐づく振替（相手側の口座の残高が変わる） */
    transferCount: number
}

/** その口座を出金元・入金先・分けた支払いの口座（#944）のどれかに持つ取引 */
function accountEntryWhere(userId: string, accountId: number): Prisma.LedgerEntryWhereInput {
    return { userId, OR: [{ fromAccountId: accountId }, { toAccountId: accountId }, { payments: { some: { accountId } } }] }
}

export async function getAccountDeletionImpact(userId: string, accountId: number): Promise<AccountDeletionImpact> {
    const account = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { name: true } })
    if (!account) throw new Error("口座が見つかりません")
    const [entryCount, transferCount] = await Promise.all([
        prisma.ledgerEntry.count({ where: accountEntryWhere(userId, accountId) }),
        prisma.ledgerEntry.count({
            where: {
                userId,
                OR: [
                    { fromAccountId: accountId, toAccountId: { not: null } },
                    { toAccountId: accountId, fromAccountId: { not: null } },
                ],
            },
        }),
    ])
    return { name: account.name, entryCount, transferCount }
}

const DELETE_CHUNK = 500

/**
 * 口座と、その口座が出金元・入金先の取引をすべて消す（間違えて作った口座の後始末。#899）。
 * 取引が残っている口座を消すと残高と履歴が壊れるので、口座名の入力（`confirmName`）で本人の意思を確かめる。
 * 取り込んだ取引は `deleteEntry` と同じく取り込み元の明細に印を付け、次の取り込みで作り直さない。
 */
export async function deleteAccount(userId: string, accountId: number, confirmName: string): Promise<void> {
    const account = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { name: true } })
    if (!account) throw new Error("口座が見つかりません")
    if (confirmName.trim() !== account.name) throw new Error("口座名が一致しません")
    // 取り込み（定期・手動）と同じ「取り込み中の印」を取ってから消す。取引の特定から口座の削除までの間に取り込みが
    // この口座を指す取引を足すと、存在しない口座を指す取引が残る（外部キーが無いので削除は止まらない。#917）。
    // 取り込み側は印が取れなければ見送るので、削除中は取り込みが始まらない。取り込み中なら削除の側が待たずに断る。
    const lockedAt = await acquireLedgerSyncLock(userId)
    if (!lockedAt) throw new Error("取り込みの実行中のため口座を削除できません。終わってからもう一度お試しください")
    try {
        await deleteAccountLocked(userId, accountId)
    } finally {
        await releaseLedgerSyncLock(userId, lockedAt).catch((error) =>
            console.error("[ledger] 取り込み中の印を外せませんでした（15分後に無視されます）", error)
        )
    }
}

/**
 * 口座の削除・結合で取引をまとめて消す（500件ずつ）。`relationMode = "prisma"` のためDBの外部キーでは消えないので、
 * 品目・立て替え・分けた支払いも明示的に消し、レシート・メールの登録を外し、取り込み元の明細は `deleteEntry` と同じく
 * `DISMISSED` にして次の取り込みで作り直さない。
 */
async function deleteEntriesInTx(tx: Prisma.TransactionClient, userId: string, ids: readonly number[], deletingAccountId?: number): Promise<void> {
    for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
        const chunk = ids.slice(i, i + DELETE_CHUNK)
        await writeRemovedPointBaseAdjustments(tx, userId, chunk, deletingAccountId)
        await tx.ledgerLine.deleteMany({ where: { entryId: { in: chunk } } })
        await tx.ledgerAdvance.deleteMany({ where: { entryId: { in: chunk }, userId } })
        await tx.ledgerPointEarning.deleteMany({ where: { entryId: { in: chunk }, userId } })
        await tx.ledgerPayment.deleteMany({ where: { entryId: { in: chunk }, userId } })
        await clearRefundLinks(tx, userId, chunk)
        // レシート・メールの家計簿への登録は、消える取引から外す（取引が無いのに紐づいたままにしない）
        await tx.receiptImport.updateMany({
            where: { userId, ledgerEntryId: { in: chunk } },
            data: { ledgerEntryId: null, ledgerAccountId: null },
        })
        await tx.ledgerSourceRecord.updateMany({
            where: { userId, entryId: { in: chunk } },
            data: { entryId: null, ignoredAt: new Date(), state: "DISMISSED", pendingFields: Prisma.DbNull },
        })
        await tx.ledgerEntry.deleteMany({ where: { id: { in: chunk }, userId } })
    }
}

async function deleteAccountLocked(userId: string, accountId: number): Promise<void> {
    await prisma.$transaction(
        async (tx) => {
            // 口座の行に排他ロックを取る。取引を書く側（手入力・精算・レシート登録・CSV・対応表の適用など）は同じ行に共有ロックを
            // 取ってから書くので、書き込み中なら終わるまで待ち、削除が先なら書き込み側は口座が見つからず断られる（#917）
            if (!(await lockAccountForDelete(tx, userId, accountId))) throw new Error("口座が見つかりません")
            // 印を取らない書き込み（手入力・レシート登録など）のうち、コミット済みのものも拾えるよう最新を読む（FOR UPDATE）
            const entries = await tx.$queryRaw<{ id: number }[]>`
                SELECT id FROM LedgerEntry WHERE userId = ${userId} AND (fromAccountId = ${accountId} OR toAccountId = ${accountId}
                    OR EXISTS (SELECT 1 FROM LedgerPayment p WHERE p.entryId = LedgerEntry.id AND p.accountId = ${accountId})) FOR UPDATE`
            await deleteEntriesInTx(tx, userId, entries.map((e) => Number(e.id)), accountId)
            // 取り込み元の口座名の対応も外す（次の取り込みで「未対応」として出る）
            await tx.ledgerSourceAccountMapping.deleteMany({ where: { userId, accountId } })
            await invalidateLedgerSourceEtag(userId, tx)
            // その口座への振替にするルールも消す（#822）
            await tx.ledgerClassificationRule.deleteMany({ where: { userId, accountId } })
            // レシート取り込みで支払い口座として選んでいた記録は外す
            await tx.receiptImport.updateMany({ where: { userId, ledgerAccountId: accountId }, data: { ledgerAccountId: null } })
            // サブスクの支払い方法は口座そのもの（#985）。履歴で使われていれば消せない（全体を取り消す）。使われていなければ行ごと消す
            const usedBySubscription = await tx.subscriptionPaymentMethodHistory.count({
                where: { paymentMethod: { userId, ledgerAccountId: accountId } },
            })
            if (usedBySubscription > 0) {
                throw new Error("この口座はサブスクの支払い方法として使われているため削除できません。サブスク側で支払い方法を変更してください")
            }
            await tx.subscriptionPaymentMethod.deleteMany({ where: { userId, ledgerAccountId: accountId } })
            // 資産カテゴリの結び付けを外す（評価額の記録はそのまま残る。#970）
            await tx.category.updateMany({ where: { userId, ledgerAccountId: accountId }, data: { ledgerAccountId: null } })
            // この口座を引き落とし先にしていたカードは、引き落とし設定ごと外す（#1141。FKのSetNullだけだと日付が残る）
            await tx.ledgerAccount.updateMany({ where: { userId, withdrawalAccountId: accountId }, data: CLEAR_WITHDRAWAL })
            // ポイントの自動計算で、この口座を貯まる元にしていたポイント口座は、自動計算を外す（外部キーを張っていないため）
            await tx.ledgerAccount.updateMany({ where: { userId, pointSourceAccountId: accountId }, data: { pointSourceAccountId: null } })
            // このポイント口座に付けた支払いのポイント（#1583）も消す（外部キーを張っていないため）
            await tx.ledgerPointEarning.deleteMany({ where: { userId, accountId } })
            // 残高の記録（#2077）も消す
            await tx.ledgerBalanceRecord.deleteMany({ where: { userId, accountId } })
            await tx.ledgerFetchedBalance.deleteMany({ where: { userId, accountId } })
            // Zaimから移したポイント（#2195）は未移行へ戻す（Zaimにまだあれば、また移せる）
            await tx.ledgerPointSetting.updateMany({ where: { userId, accountId }, data: { accountId: null } })
            // クレジットカードの紐付けは外す（カード自体は残る。外部キーを張っていないため。#1586）
            await tx.creditCard.updateMany({ where: { userId, accountId }, data: { accountId: null } })
            // 口座を消す前に、この口座を指す取引が1件も残っていないことを確かめる（残っていたら全体を取り消す）
            const [{ remaining }] = await tx.$queryRaw<{ remaining: bigint | number }[]>`
                SELECT COUNT(*) AS remaining FROM LedgerEntry WHERE userId = ${userId} AND (fromAccountId = ${accountId} OR toAccountId = ${accountId}
                    OR EXISTS (SELECT 1 FROM LedgerPayment p WHERE p.entryId = LedgerEntry.id AND p.accountId = ${accountId})) FOR UPDATE`
            if (Number(remaining) > 0) throw new Error("口座を指す取引が残っているため削除を取り消しました。もう一度お試しください")
            await tx.ledgerAccount.deleteMany({ where: { id: accountId, userId } })
        },
        { timeout: 60_000 }
    )
}

/* ───────────── 口座の結合（#973） ───────────── */

/** 口座を結合したときの影響（確認欄に出す） */
export interface AccountMergeImpact {
    sourceName: string
    targetName: string
    /** 結合先へ付け替える取引の件数 */
    movedCount: number
    /** 消える取引（2口座のあいだの振替）の件数 */
    deletedCount: number
    /** 結合後の結合先の残高（全期間。2口座の残高の合計） */
    mergedBalance: number
    /** 結合後の結合先の初期残高 */
    newOpeningBalance: number
}

function toMergeImpact(source: { name: string }, target: { name: string }, plan: MergePlan): AccountMergeImpact {
    const { movedCount, deletedCount, mergedBalance, newOpeningBalance } = plan
    return { sourceName: source.name, targetName: target.name, movedCount, deletedCount, mergedBalance, newOpeningBalance }
}

const MERGE_ACCOUNT_SELECT = { id: true, name: true, kind: true, purpose: true, openingBalance: true, openingDate: true, pointZaimUnlinkedAt: true } satisfies Prisma.LedgerAccountSelect

async function loadMergeAccounts(db: Prisma.TransactionClient, userId: string, sourceId: number, targetId: number) {
    if (sourceId === targetId) throw new Error("同じ口座には結合できません")
    const accounts = await withBalanceRecords(
        userId,
        await db.ledgerAccount.findMany({ where: { userId, id: { in: [sourceId, targetId] } }, select: MERGE_ACCOUNT_SELECT }),
        db
    )
    const source = accounts.find((a) => a.id === sourceId)
    const target = accounts.find((a) => a.id === targetId)
    if (!source || !target) throw new Error("口座が見つかりません")
    // ポイントの付与は種類が POINT の口座だけが集計する。付与を持つポイント口座を別の種類の口座へ結合すると、付け替えた付与が残高から消える
    if (source.kind === "POINT" && target.kind !== "POINT") {
        const earnings = await db.ledgerPointEarning.count({ where: { userId, accountId: sourceId } })
        if (earnings > 0) throw new Error("ポイントの付与を持つ口座は、ポイント口座にしか結合できません")
    }
    return { source, target }
}

/** 結合元・結合先のどちらかを出金元・入金先・分けた支払いの口座に持つ取引 */
function mergeEntriesWhere(userId: string, sourceId: number, targetId: number): Prisma.LedgerEntryWhereInput {
    const ids = [sourceId, targetId]
    return {
        userId,
        OR: [{ fromAccountId: { in: ids } }, { toAccountId: { in: ids } }, { payments: { some: { accountId: { in: ids } } } }],
    }
}

export async function getAccountMergeImpact(userId: string, sourceId: number, targetId: number): Promise<AccountMergeImpact> {
    const { source, target } = await loadMergeAccounts(prisma, userId, sourceId, targetId)
    const entries = await loadBalanceRows(userId, mergeEntriesWhere(userId, sourceId, targetId))
    const plan = planAccountMerge(source, target, entries, canRecordBalance(target))
    return toMergeImpact(source, target, plan)
}

/**
 * 口座（結合元）を別の口座（結合先）へ結合する（#973）。結合元の取引・分けた支払い・取り込み元の口座の対応・振替ルール・
 * レシートとサブスクの支払い口座・結び付けた資産カテゴリ（#970）を結合先へ付け替え、結合元を消す。2口座のあいだの振替は取引ごと消す。
 * 結合先の初期残高は、結合の前後で2口座の残高の合計が変わらないように決め直す（`lib/ledger-account-merge.ts`）。
 * 取り返せない操作なので、結合元の口座名の入力（`confirmName`）で本人の意思を確かめる。
 */
export async function mergeAccount(userId: string, sourceId: number, targetId: number, confirmName: string): Promise<AccountMergeImpact> {
    const { source } = await loadMergeAccounts(prisma, userId, sourceId, targetId)
    if (confirmName.trim() !== source.name) throw new Error("口座名が一致しません")
    // 削除と同じく、取り込み中の印を取ってから付け替える（取り込みが結合元を指す取引を足すと、消えた口座を指す取引が残る。#917）
    const lockedAt = await acquireLedgerSyncLock(userId)
    if (!lockedAt) throw new Error("取り込みの実行中のため口座を結合できません。終わってからもう一度お試しください")
    try {
        return await mergeAccountLocked(userId, sourceId, targetId)
    } finally {
        await releaseLedgerSyncLock(userId, lockedAt).catch((error) =>
            console.error("[ledger] 取り込み中の印を外せませんでした（15分後に無視されます）", error)
        )
    }
}

async function mergeAccountLocked(userId: string, sourceId: number, targetId: number): Promise<AccountMergeImpact> {
    return prisma.$transaction(
        async (tx) => {
            // 両方の口座の行に排他ロックを取る（取引を書く側の共有ロックが外れるまで待つ。#917）。デッドロックを避けて id の順に取る
            for (const id of [sourceId, targetId].sort((a, b) => a - b)) {
                if (!(await lockAccountForDelete(tx, userId, id))) throw new Error("口座が見つかりません")
            }
            // 書き換える取引と、紐付けで分けた記録（#1699）を持つ取引を、先にロックしておく（FOR UPDATE）。
            // REPEATABLE READ の読み取りの基準（スナップショット）は、ロックを取らない最初の読み取りで決まる。ロックを待つ前に
            // 読むと、待つ間にコミットされたレシート解除の復元などが見えず、古い内容で支払い・記録を書き戻してしまう（#1711）。
            // そのため、ロックを取らない読み取り（`loadMergeAccounts` 以降）は、ロックをすべて取り終えてから行う
            await tx.$queryRaw`
                SELECT id FROM LedgerEntry WHERE userId = ${userId} AND (fromAccountId IN (${sourceId}, ${targetId}) OR toAccountId IN (${sourceId}, ${targetId})
                    OR EXISTS (SELECT 1 FROM LedgerPayment p WHERE p.entryId = LedgerEntry.id AND p.accountId IN (${sourceId}, ${targetId}))) FOR UPDATE`
            await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND receiptSplitRestore IS NOT NULL FOR UPDATE`
            const { source, target } = await loadMergeAccounts(tx, userId, sourceId, targetId)
            const entries = await loadBalanceRows(userId, mergeEntriesWhere(userId, sourceId, targetId), tx)
            const plan = planAccountMerge(source, target, entries, canRecordBalance(target))

            const deleteIds: number[] = []
            for (const entry of entries) {
                const touchesSource =
                    entry.fromAccountId === sourceId || entry.toAccountId === sourceId || entry.payments.some((p) => p.accountId === sourceId)
                if (!touchesSource) continue
                const next = planEntryMerge(entry, sourceId, targetId)
                if (next.action === "delete") {
                    deleteIds.push(entry.id)
                    continue
                }
                // 分けた支払いは作り直す（合算して1行になったら分けるのをやめ、出金元だけで持つ）。出金元・入金先は下でまとめて付け替える
                if (entry.payments.some((p) => p.accountId === sourceId)) {
                    await tx.ledgerPayment.deleteMany({ where: { userId, entryId: entry.id } })
                    if (next.payments.length > 0) {
                        await tx.ledgerPayment.createMany({
                            data: next.payments.map((p, order) => ({ userId, entryId: entry.id, accountId: p.accountId, amount: p.amount, order })),
                        })
                    } else {
                        await tx.ledgerEntry.update({ where: { id: entry.id }, data: { fromAccountId: next.fromAccountId } })
                    }
                }
            }
            await deleteEntriesInTx(tx, userId, deleteIds)
            // レシート・メールの紐付けで分けた記録（#1699）の口座も付け替える。しないと内容が合わず、外しても戻らない（#1700）
            await remapSplitRestoreRecords(tx, userId, sourceId, targetId)
            await tx.ledgerEntry.updateMany({ where: { userId, fromAccountId: sourceId }, data: { fromAccountId: targetId } })
            await tx.ledgerEntry.updateMany({ where: { userId, toAccountId: sourceId }, data: { toAccountId: targetId } })
            // 取り込み元の口座名の対応は結合先へ移す（以後の取り込みは結合先に入る）
            await tx.ledgerSourceAccountMapping.updateMany({ where: { userId, accountId: sourceId }, data: { accountId: targetId } })
            await invalidateLedgerSourceEtag(userId, tx)
            await tx.ledgerClassificationRule.updateMany({ where: { userId, accountId: sourceId }, data: { accountId: targetId } })
            await tx.receiptImport.updateMany({ where: { userId, ledgerAccountId: sourceId }, data: { ledgerAccountId: targetId } })
            // 支払い方法は口座ごとに1行なので、両方に行があれば履歴を結合先の行へ寄せて結合元の行を消す（#1011）
            await mergeSubscriptionPaymentMethods(tx, userId, sourceId, targetId)
            // 中身として結び付けた資産カテゴリ（#970）も結合先へ移す（1つの口座に複数のカテゴリがぶら下がれる）
            await tx.category.updateMany({ where: { userId, ledgerAccountId: sourceId }, data: { ledgerAccountId: targetId } })
            // 結合元を引き落とし先にしていたカードは結合先へ付け替える。結合先のカード自身が結合元から引き落とす設定なら、
            // 自分自身を指してしまうので外す（#1141）
            await tx.ledgerAccount.updateMany({ where: { userId, withdrawalAccountId: sourceId }, data: { withdrawalAccountId: targetId } })
            await tx.ledgerAccount.updateMany({ where: { id: targetId, userId, withdrawalAccountId: targetId }, data: CLEAR_WITHDRAWAL })
            await tx.ledgerAccount.updateMany({ where: { userId, pointSourceAccountId: sourceId }, data: { pointSourceAccountId: targetId } })
            // 結合元のポイント口座に付けた支払いのポイント（#1583）は結合先へ付け替える
            await reassignPointEarningAccount(tx, userId, sourceId, targetId)
            // 付け替えた行の基準値（`zaimCountedPoints`）は、結合先に外した時刻が無いと引かれない。結合元の時刻を引き継ぐ（#1987）
            if (source.pointZaimUnlinkedAt && !target.pointZaimUnlinkedAt) {
                await tx.ledgerAccount.updateMany({ where: { id: targetId, userId }, data: { pointZaimUnlinkedAt: source.pointZaimUnlinkedAt } })
            }
            // 結合元に紐付いていたクレジットカードは結合先へ付け替える（消すと黙ってカード情報が失われる。#1586）
            await tx.creditCard.updateMany({ where: { userId, accountId: sourceId }, data: { accountId: targetId } })
            await tx.ledgerAccount.updateMany({ where: { id: targetId, userId }, data: { openingBalance: plan.newOpeningBalance } })
            // 残高の記録（#2077）は、2口座の残高を足した記録に作り直す。入力方法・控えたZaimの残高・保存時刻は結合先の記録を優先して引き継ぐ
            const previous = new Map([...source.balanceRecords, ...target.balanceRecords].map((r) => [r.date, r]))
            await tx.ledgerBalanceRecord.deleteMany({ where: { userId, accountId: { in: [sourceId, targetId] } } })
            await tx.ledgerBalanceRecord.createMany({
                data: plan.records.map((r) => {
                    const prev = previous.get(r.date)
                    return { userId, accountId: targetId, date: r.date, balance: r.balance, source: prev?.source, zaimAmount: prev?.zaimAmount, updatedAt: prev?.updatedAt }
                }),
            })
            // 結合元を消す前に、結合元を指す取引が1件も残っていないことを確かめる（残っていたら全体を取り消す）
            const [{ remaining }] = await tx.$queryRaw<{ remaining: bigint | number }[]>`
                SELECT COUNT(*) AS remaining FROM LedgerEntry WHERE userId = ${userId} AND (fromAccountId = ${sourceId} OR toAccountId = ${sourceId}
                    OR EXISTS (SELECT 1 FROM LedgerPayment p WHERE p.entryId = LedgerEntry.id AND p.accountId = ${sourceId}))`
            if (Number(remaining) > 0) throw new Error("結合元を指す取引が残っているため結合を取り消しました。もう一度お試しください")
            // 結合元の取得した残高（#2194）は消す。結合先のぶんは次の取得で置き換わる
            await tx.ledgerFetchedBalance.deleteMany({ where: { userId, accountId: sourceId } })
            await tx.ledgerPointSetting.updateMany({ where: { userId, accountId: sourceId }, data: { accountId: targetId } })
            await tx.ledgerAccount.deleteMany({ where: { id: sourceId, userId } })
            return toMergeImpact(source, target, plan)
        },
        { timeout: 60_000 }
    )
}

/** 口座の結合で、紐付けで分けた記録（`LedgerEntry.receiptSplitRestore`）の中の結合元を結合先へ付け替える */
async function remapSplitRestoreRecords(tx: Prisma.TransactionClient, userId: string, sourceId: number, targetId: number): Promise<void> {
    const rows = await tx.ledgerEntry.findMany({
        where: { userId, receiptSplitRestore: { not: Prisma.AnyNull } },
        select: { id: true, receiptSplitRestore: true },
    })
    for (const row of rows) {
        const next = remapSplitRestoreAccount(row.receiptSplitRestore, sourceId, targetId)
        if (next) await tx.ledgerEntry.update({ where: { id: row.id }, data: { receiptSplitRestore: next as Prisma.InputJsonValue } })
    }
}

/**
 * 残高を `target` に合わせる。差額を残高調整の取引として `date` に作る（収支には含めない）。
 * 差が無ければ何もせず false を返す。
 * 明細が届く口座・残高の記録のある口座（`adjustsByRecord`。#2077）では、取引を作らず `date` の残高の記録にする。
 */
export async function setAccountBalance(
    userId: string,
    accountId: number,
    target: number,
    date: string,
    zaimAmount: number | null = null
): Promise<boolean> {
    const row = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId } })
    if (!row) throw new Error("口座が見つかりません")
    const [account] = await withBalanceRecords(userId, [row])
    if (adjustsByRecord(account, account.balanceRecords.length > 0)) {
        if (date > getCalendarDayKey(new Date())) throw new Error("先の日付の残高は記録できません")
        await saveBalanceRecords(userId, [{ accountId, date, balance: target, source: "MANUAL", zaimAmount }])
        return true
    }
    if (account.openingDate && date < account.openingDate) {
        throw new Error("初期残高の基準日より前の日付では直せません。初期残高を直してください")
    }
    const entries = await loadBalanceRows(userId, accountEntryWhere(userId, accountId))
    // ポイントの自動計算をしている口座は、表示する残高が「家計簿の計算 + 付与済みのポイント」。付与済み分は取引にならないので、
    // 目標からその分を引いて差額を作る（引かないと、アプリの残高に合わせるたびに付与済み分が二重に数えられる）
    const accrued = (await loadPointAccruals(userId, [account], date)).get(accountId)?.granted ?? 0
    const plan = planBalanceAdjustment(computeBalance(account, entries, date), target - accrued)
    if (!plan) return false
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [accountId])
        await tx.ledgerEntry.create({
            data: {
                userId,
                kind: "ADJUSTMENT",
                status: "CONFIRMED",
                date,
                amount: plan.amount,
                fromAccountId: plan.direction === "decrease" ? accountId : null,
                toAccountId: plan.direction === "increase" ? accountId : null,
                memo: `残高を ${target.toLocaleString("ja-JP")} 円に修正`,
                origin: "BALANCE_EDIT",
            },
        })
    })
    return true
}

/**
 * 口座の残高（家計簿の計算）をZaimの残高に合わせる。
 * `opening`（既定）は差を初期残高へ足す（取り込みを始めた日より前の残高が入っていなかった、として扱う。取引は作らない）。
 * `adjustment` は差額を `date` の残高調整の取引として1件ずつ残す。
 * 残高の記録（#2077）のある口座は、どちらを選んでも `date` の記録を追加・置き換える（記録の日までの調整は残高に効かないため）。
 *
 * 画面の「家計簿の計算」と同じく全期間の取引を積んだ残高と比べる（`setAccountBalance` はその日時点で比べる）ので、
 * 調整後は画面の差がちょうど0になる。口座ごとにロックを取り、ロックの中で残高を読み直して差を出す。
 * 差が無かった口座、`adjustment` で基準日が `date` より後の口座は飛ばし、直した口座のidを返す。
 */
export async function reconcileAccountBalances(
    userId: string,
    targets: readonly { accountId: number; target: number; zaimName: string; provider?: string }[],
    date: string,
    mode: ReconcileMode = "opening"
): Promise<{ adjusted: number[]; skipped: { accountId: number; reason: string }[] }> {
    const adjusted: number[] = []
    const skipped: { accountId: number; reason: string }[] = []
    const pointAccounts = await prisma.ledgerAccount.findMany({ where: { userId, kind: "POINT", id: { in: targets.map((t) => t.accountId) } } })
    const granted = await loadPointAccruals(userId, pointAccounts, getCalendarDayKey(new Date()))
    for (const { accountId, target, zaimName, provider } of targets) {
        const done = await prisma.$transaction(async (tx) => {
            await lockAccountsForWrite(tx, userId, [accountId])
            const row = await tx.ledgerAccount.findFirst({ where: { id: accountId, userId } })
            if (!row) return "口座が見つかりません"
            const [account] = await withBalanceRecords(userId, [row], tx)
            if (isExcludedFromReconcile(account)) return "証券・投資の口座は残高を合わせる対象外です"
            const entries = await loadBalanceRows(userId, accountEntryWhere(userId, accountId), tx)
            // ポイントの口座は、付与済みのポイントを足した残高が取得元の残高に合うようにする（足さないと付与済みのぶんを二重に数える。#2195）
            const current = computeBalance(account, entries) + (granted.get(accountId)?.granted ?? 0)
            if (current === target) return "差がありません"
            if (account.balanceRecords.length > 0) {
                if (account.openingDate && date < account.openingDate) return "初期残高の基準日が今日より後です"
                // 記録より後（`date` より先）の日付の取引は記録の上に積まれるので、その分を引いて全期間の残高を target にする（#2082）
                const later = current - computeBalance(account, entries, date)
                await upsertBalanceRecordInTx(tx, userId, { accountId, date, balance: target - later, source: "MANUAL", zaimAmount: null })
                return null
            }
            if (mode === "opening") {
                await tx.ledgerAccount.update({ where: { id: accountId }, data: { openingBalance: account.openingBalance + (target - current) } })
                return null
            }
            if (account.openingDate && date < account.openingDate) return "初期残高の基準日が今日より後です"
            const plan = planBalanceAdjustment(current, target)
            if (!plan) return "差がありません"
            await tx.ledgerEntry.create({
                data: {
                    userId,
                    kind: "ADJUSTMENT",
                    status: "CONFIRMED",
                    date,
                    amount: plan.amount,
                    fromAccountId: plan.direction === "decrease" ? accountId : null,
                    toAccountId: plan.direction === "increase" ? accountId : null,
                    memo: `${externalSourceLabel(provider)}の残高（${zaimName}） ${target.toLocaleString("ja-JP")} 円に合わせて調整`,
                    origin: "BALANCE_EDIT",
                },
            })
            return null
        })
        if (done === null) adjusted.push(accountId)
        else skipped.push({ accountId, reason: done })
    }
    return { adjusted, skipped }
}

export interface OpeningBalanceSuggestion {
    amount: number
    /** 使った評価額のうち、最も新しい記録日（JSTの `YYYY-MM-DD`） */
    recordedOn: string
    /** 使った評価額のうち、最も古い記録日。カテゴリごとに記録日が揃わないことがある */
    oldestRecordedOn: string
    /** 評価額を使ったカテゴリの数と、1件だけのときの名前 */
    categoryCount: number
    categoryName: string
}

/**
 * 初期残高の候補。中身として選んだ資産カテゴリ（子を持つカテゴリは葉に広げる）ごとに、基準日の前日以前で
 * 最後に記録された評価額（Zaimの自動取得など）を足す（#970で複数のカテゴリに対応）。
 * 評価額の記録は日次で揃わない（CLAUDE.md）ので、「前日ちょうど」ではなく「前日以前で最新」を採り、記録日も返す。
 */
export async function suggestOpeningBalance(
    userId: string,
    assetCategoryIds: number[],
    openingDate: string
): Promise<OpeningBalanceSuggestion | null> {
    if (assetCategoryIds.length === 0) return null
    const before = getJstDayBounds(openingDate).start
    const categories = await prisma.category.findMany({ where: { userId }, select: { id: true, name: true, parentId: true } })
    const leafIds = expandToLeaves(categories, assetCategoryIds)
    if (leafIds.length === 0) return null
    const rows = await prisma.asset.findMany({
        where: { userId, categoryId: { in: leafIds }, recordedAt: { lt: before } },
        orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
        distinct: ["categoryId"],
        select: { categoryId: true, currentValue: true, recordedAt: true },
    })
    if (rows.length === 0) return null
    const days = rows.map((r) => getCalendarDayKey(r.recordedAt)).sort()
    const names = new Map(categories.map((c) => [c.id, c.name]))
    return {
        amount: Math.round(rows.reduce((sum, r) => sum + r.currentValue, 0)),
        recordedOn: days[days.length - 1],
        oldestRecordedOn: days[0],
        categoryCount: rows.length,
        categoryName: names.get(rows[0].categoryId) ?? "",
    }
}

/* ───────────── カテゴリ ───────────── */

async function findCategory(userId: string, id: number) {
    const category = await prisma.ledgerCategory.findFirst({ where: { id, userId } })
    if (!category) throw new Error("カテゴリが見つかりません")
    return category
}

async function hasChildren(userId: string, id: number): Promise<boolean> {
    return (await prisma.ledgerCategory.count({ where: { userId, parentId: id } })) > 0
}

export async function createCategory(userId: string, input: ParsedCategory): Promise<void> {
    if (input.parentId != null) {
        const parent = await findCategory(userId, input.parentId)
        const error = validateCategoryParent(null, parent, false)
        if (error) throw new Error(error)
        if (parent.kind !== input.kind) throw new Error("支出と収入のカテゴリはまたげません")
    }
    const last = await prisma.ledgerCategory.findFirst({
        where: { userId, parentId: input.parentId },
        orderBy: { order: "desc" },
        select: { order: true },
    })
    await prisma.ledgerCategory.create({
        data: { userId, name: input.name, kind: input.kind, parentId: input.parentId, order: (last?.order ?? -1) + 1 },
    })
}

/** 名前と親を変える。種別（支出・収入）は品目との整合が崩れるので変えない */
export async function updateCategory(userId: string, id: number, input: ParsedCategory): Promise<void> {
    const category = await findCategory(userId, id)
    if (input.parentId != null && input.parentId !== category.parentId) {
        const parent = await findCategory(userId, input.parentId)
        const error = validateCategoryParent(category, parent, await hasChildren(userId, id))
        if (error) throw new Error(error)
    }
    await prisma.ledgerCategory.update({ where: { id }, data: { name: input.name, parentId: input.parentId } })
}

/** 会社関係の属性を切り替える（#835） */
export async function setCategoryWorkRelated(userId: string, id: number, workRelated: boolean): Promise<void> {
    const updated = await prisma.ledgerCategory.updateMany({ where: { id, userId }, data: { workRelated } })
    if (updated.count === 0) throw new Error("カテゴリが見つかりません")
}

/** 支出の見直しで比べる費目を指定する（#2028）。null は名前からの推定へ戻す */
export async function setCategoryStatGroup(userId: string, id: number, statGroup: string | null): Promise<void> {
    if (statGroup !== null && statGroup !== STAT_GROUP_NONE && !isStatGroupKey(statGroup)) throw new Error("比べる費目が正しくありません")
    const updated = await prisma.ledgerCategory.updateMany({ where: { id, userId }, data: { statGroup } })
    if (updated.count === 0) throw new Error("カテゴリが見つかりません")
}

export async function setHouseholdProfile(userId: string, profile: string): Promise<void> {
    if (!isHouseholdProfileKey(profile)) throw new Error("比べる世帯が正しくありません")
    await prisma.user.update({ where: { id: userId }, data: { householdProfile: profile } })
}

export async function setCategoryHidden(userId: string, id: number, hidden: boolean): Promise<void> {
    const updated = await prisma.ledgerCategory.updateMany({ where: { id, userId }, data: { hidden } })
    if (updated.count === 0) throw new Error("カテゴリが見つかりません")
}

/**
 * 同じ親・同じ種別の兄弟を、渡された id の順に並べ直す（#896）。
 * 非表示のカテゴリも兄弟に含まれるため、一部だけ渡すと order が重複・飛びになる。
 * 兄弟全件と一致しない指定はエラーにする。
 */
export async function reorderLedgerCategories(
    userId: string,
    kind: "EXPENSE" | "INCOME",
    parentId: number | null,
    orderedIds: number[]
): Promise<void> {
    const siblings = await prisma.ledgerCategory.findMany({
        where: { userId, parentId, kind },
        select: { id: true },
    })
    const siblingIds = new Set(siblings.map((s) => s.id))
    const requested = new Set(orderedIds)
    const matches =
        requested.size === orderedIds.length &&
        siblingIds.size === requested.size &&
        orderedIds.every((id) => siblingIds.has(id))
    if (!matches) throw new Error("並び順を保存できませんでした。画面を開き直してください")
    await prisma.$transaction(
        orderedIds.map((id, order) => prisma.ledgerCategory.update({ where: { id }, data: { order } }))
    )
}

/** 品目にも中分類にも使われていないカテゴリだけ消せる。使われているものは統合か非表示にする */
export async function deleteCategory(userId: string, id: number): Promise<void> {
    await findCategory(userId, id)
    if (await hasChildren(userId, id)) throw new Error("中分類があるカテゴリは削除できません")
    const used = await prisma.ledgerLine.count({ where: { categoryId: id, entry: { userId } } })
    if (used > 0) throw new Error("品目に使われているカテゴリは削除できません。統合するか非表示にしてください")
    await prisma.$transaction([
        prisma.ledgerSourceCategoryMapping.deleteMany({ where: { userId, categoryId: id } }),
        prisma.user.updateMany({ where: { id: userId }, data: LEDGER_ETAG_CLEARED }),
        prisma.ledgerClassificationRule.deleteMany({ where: { userId, categoryId: id } }),
        // レシートの商品・分類履歴はカテゴリを外す（未分類に戻る。Issue #843）
        prisma.receiptItem.updateMany({ where: { ledgerCategoryId: id, receipt: { userId } }, data: { ledgerCategoryId: null } }),
        prisma.productClassificationRule.updateMany({ where: { userId, ledgerCategoryId: id }, data: { ledgerCategoryId: null } }),
        prisma.ledgerCategory.delete({ where: { id } }),
    ])
}

/**
 * `sourceId` を `targetId` へ統合する。品目と中分類を target へ付け替え、source を消す。
 * 過去の品目も一緒に付け替わる（カテゴリ体系を作り直すときに使う。#814）。
 */
export async function mergeCategory(userId: string, sourceId: number, targetId: number): Promise<number> {
    const [source, target] = await Promise.all([findCategory(userId, sourceId), findCategory(userId, targetId)])
    const error = validateCategoryMerge(source, target, await hasChildren(userId, sourceId))
    if (error) throw new Error(error)
    const [moved] = await prisma.$transaction([
        prisma.ledgerLine.updateMany({ where: { categoryId: sourceId, entry: { userId } }, data: { categoryId: targetId } }),
        prisma.ledgerCategory.updateMany({ where: { userId, parentId: sourceId }, data: { parentId: targetId } }),
        // 取り込み元の分類名の対応も統合先へ向け直す
        prisma.ledgerSourceCategoryMapping.updateMany({ where: { userId, categoryId: sourceId }, data: { categoryId: targetId } }),
        prisma.user.updateMany({ where: { id: userId }, data: LEDGER_ETAG_CLEARED }),
        prisma.ledgerClassificationRule.updateMany({ where: { userId, categoryId: sourceId }, data: { categoryId: targetId } }),
        // レシートの商品・分類履歴も統合先へ（Issue #843。表示用の分類名は次に保存・分類したときに今の名前になる）
        prisma.receiptItem.updateMany({ where: { ledgerCategoryId: sourceId, receipt: { userId } }, data: { ledgerCategoryId: targetId } }),
        prisma.productClassificationRule.updateMany({ where: { userId, ledgerCategoryId: sourceId }, data: { ledgerCategoryId: targetId } }),
        prisma.ledgerCategory.delete({ where: { id: sourceId } }),
    ])
    return moved.count
}


/**
 * 利用者の家計簿をすべて消す。アカウント削除の画面は #1003 で無くしたため、いまは呼び出し元が無い。
 * 利用者を手で消すときは `user.delete` の前に呼ぶ。
 * 家計簿の参照は NoAction なので、品目 → 取引 → カテゴリ（親子を外してから）→ 口座 の順に消す。
 */
export async function deleteAllLedgerData(userId: string): Promise<void> {
    await prisma.$transaction([
        prisma.ledgerLine.deleteMany({ where: { entry: { userId } } }),
        prisma.ledgerAdvance.deleteMany({ where: { userId } }),
        prisma.ledgerPointEarning.deleteMany({ where: { userId } }),
        prisma.ledgerPayment.deleteMany({ where: { userId } }),
        prisma.ledgerEntry.deleteMany({ where: { userId } }),
        prisma.ledgerCategory.updateMany({ where: { userId }, data: { parentId: null } }),
        prisma.ledgerCategory.deleteMany({ where: { userId } }),
        prisma.category.updateMany({ where: { userId, ledgerAccountId: { not: null } }, data: { ledgerAccountId: null } }),
        // 自己参照（引き落とし先）を先に外してから、口座を1文で全部消す（#1141）
        prisma.ledgerAccount.updateMany({ where: { userId, withdrawalAccountId: { not: null } }, data: CLEAR_WITHDRAWAL }),
        prisma.ledgerBalanceRecord.deleteMany({ where: { userId } }),
        prisma.ledgerFetchedBalance.deleteMany({ where: { userId } }),
        prisma.ledgerPointSetting.updateMany({ where: { userId }, data: { accountId: null } }),
        prisma.ledgerAccount.deleteMany({ where: { userId } }),
        prisma.ledgerSourceAccountMapping.deleteMany({ where: { userId } }),
        prisma.ledgerSourceCategoryMapping.deleteMany({ where: { userId } }),
        prisma.user.updateMany({ where: { id: userId }, data: LEDGER_ETAG_CLEARED }),
        prisma.ledgerClassificationRule.deleteMany({ where: { userId } }),
        prisma.ledgerSourceRecord.deleteMany({ where: { userId } }),
        prisma.ledgerImportBatch.deleteMany({ where: { userId } }),
    ])
}

/** 取引の保存に付ける特典の上書き（#1544）。入力に無ければ何も書かず既存の値を残す */
function rewardOverrideData(input: { rewardOverride?: boolean | null; rewardOverrideNote?: string | null }): { rewardOverride?: boolean | null; rewardOverrideNote?: string | null } {
    return input.rewardOverride === undefined ? {} : { rewardOverride: input.rewardOverride, rewardOverrideNote: input.rewardOverrideNote ?? null }
}

/** 取引の保存に付けるポイント還元率の上書き。入力に無ければ何も書かず既存の値を残す */
function pointEarningRows(
    userId: string,
    earnings: readonly ParsedPointEarning[],
    previous: readonly { accountId: number; zaimCountedPoints: number }[] = []
) {
    const counted = new Map(previous.map((p) => [p.accountId, p.zaimCountedPoints]))
    return earnings.map((e, index) => ({
        userId,
        accountId: e.accountId,
        points: e.points,
        order: index,
        zaimCountedPoints: counted.get(e.accountId) ?? 0,
    }))
}

function pointRateData(input: { pointRateBp?: number | null }): { pointRateBp?: number | null } {
    return input.pointRateBp === undefined ? {} : { pointRateBp: input.pointRateBp }
}
