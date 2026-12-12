/**
 * `/api/finance/*`（Issue #1960）のDB読み出し。集計は `lib/finance-summary.ts`。
 * セッションに依存しない（対象ユーザーは呼び出し側が `findZaimSyncUser` で決めて渡す）。
 */
import { prisma } from "@/lib/prisma"
import type { AccountPurpose } from "@/lib/account-purpose"
import { computeBalance } from "@/lib/ledger-balance"
import { collectAccountHoldings, resolveCategoryAccounts } from "@/lib/ledger-account-holdings"
import { paidByAccount } from "@/lib/ledger-payments"
import { loadPointAccruals } from "@/lib/ledger-point-service"
import { listSubscriptions } from "@/lib/subscription-service"
import { todayDayKey } from "@/lib/subscription-billing"
import { loadFinancialSnapshot } from "@/lib/user-financial-snapshot"
import { addCalendarDays, getCalendarDayKey } from "@/lib/valuation-day"
import {
    buildAccountsSummary,
    buildCreditCardsSummary,
    buildInvestmentsSummary,
    buildSubscriptionBreakdown,
    type FinanceAccountsSummary,
    type FinanceCreditCardsSummary,
    type FinanceInvestmentsSummary,
    type FinanceSubscriptionBreakdown,
} from "@/lib/finance-summary"

/** 口座の残高を出すのに要る列（`lib/ledger-service.ts` の `BALANCE_SELECT` と同じ） */
const BALANCE_SELECT = {
    date: true,
    amount: true,
    fromAccountId: true,
    toAccountId: true,
    payments: { select: { accountId: true, amount: true } },
} as const

/** 口座ごとの現在の金額。残高・中身の評価額の数え方は口座タブ（`loadAccountLinks`・`toAccountView`）と同じ */
export async function loadFinanceAccounts(userId: string, purpose?: AccountPurpose | null): Promise<FinanceAccountsSummary> {
    const [accounts, balanceRows, categories] = await Promise.all([
        prisma.ledgerAccount.findMany({ where: { userId } }),
        prisma.ledgerEntry.findMany({ where: { userId }, select: BALANCE_SELECT }),
        prisma.category.findMany({
            where: { userId },
            select: { id: true, name: true, parentId: true, ledgerAccountId: true },
            orderBy: [{ order: "asc" }, { id: "asc" }],
        }),
    ])
    const linkedIds = [...resolveCategoryAccounts(categories).keys()]
    const latestRows =
        linkedIds.length === 0
            ? []
            : await prisma.asset.findMany({
                  where: { userId, categoryId: { in: linkedIds } },
                  orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
                  distinct: ["categoryId"],
                  select: { categoryId: true, currentValue: true, recordedAt: true },
              })
    const latest = new Map(latestRows.map((r) => [r.categoryId, { value: r.currentValue, recordedOn: getCalendarDayKey(r.recordedAt) }]))
    const holdings = collectAccountHoldings(categories, latest)
    const points = await loadPointAccruals(userId, accounts, todayDayKey())

    return buildAccountsSummary(
        accounts.map((a) => ({
            id: a.id,
            name: a.name,
            shortName: a.shortName,
            groupName: a.groupName,
            kind: a.kind,
            purpose: a.purpose,
            hidden: a.hidden,
            order: a.order,
            balance: computeBalance(a, balanceRows),
            holdings: holdings.get(a.id) ?? null,
            pointAccrual: points.get(a.id) ?? null,
        })),
        purpose
    )
}

/** 投資資産の評価額・損益の増減。ホーム・投資資産画面と同じスナップショット（5分キャッシュは通さず毎回読む） */
export async function loadFinanceInvestments(userId: string): Promise<FinanceInvestmentsSummary> {
    const { categories, investmentHistoryPoints } = await loadFinancialSnapshot(userId)
    return buildInvestmentsSummary(categories, investmentHistoryPoints)
}

export async function loadFinanceSubscriptionBreakdown(userId: string, limit?: number): Promise<FinanceSubscriptionBreakdown & { asOf: string }> {
    const { subscriptions, today } = await listSubscriptions(userId)
    return { asOf: today, ...buildSubscriptionBreakdown(subscriptions, limit) }
}

/** 利用額を数える既定の日数 */
export const CARD_SPENDING_DEFAULT_DAYS = 30
export const CARD_SPENDING_MAX_DAYS = 366

/**
 * カードと基本還元率、直近 `days` 日（今日を含む）の利用額。利用額はカードの口座から支払った支出の合計で、
 * 家計簿の集計から外した取引（`excludeFromTotals`）と、同じ支払いか確認待ちの取引（`MATCH_PENDING`）は数えない。
 */
export async function loadFinanceCreditCards(userId: string, days = CARD_SPENDING_DEFAULT_DAYS): Promise<FinanceCreditCardsSummary> {
    const to = todayDayKey()
    const from = addCalendarDays(to, -(days - 1))
    const cards = await prisma.creditCard.findMany({
        where: { userId },
        select: { id: true, name: true, numberTail4: true, rewardRateBp: true, accountId: true },
        orderBy: [{ id: "asc" }],
    })
    const accountIds = [...new Set(cards.map((c) => c.accountId).filter((id): id is number => id != null))]
    const [accounts, entries] =
        accountIds.length === 0
            ? [[], []]
            : await Promise.all([
                  prisma.ledgerAccount.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true, name: true, shortName: true } }),
                  prisma.ledgerEntry.findMany({
                      where: {
                          userId,
                          kind: "EXPENSE",
                          excludeFromTotals: false,
                          status: { not: "MATCH_PENDING" },
                          date: { gte: from, lte: to },
                          OR: [{ fromAccountId: { in: accountIds } }, { payments: { some: { accountId: { in: accountIds } } } }],
                      },
                      select: { amount: true, fromAccountId: true, payments: { select: { accountId: true, amount: true } } },
                  }),
              ])
    const spending = new Map<number, number>()
    for (const id of accountIds) spending.set(id, entries.reduce((sum, e) => sum + paidByAccount(id, e), 0))
    const names = new Map(accounts.map((a) => [a.id, a.shortName ?? a.name]))
    return buildCreditCardsSummary(cards, names, spending, { from, to })
}
