/**
 * ライフプラン（Issue #1758・#1768）の読み書き。
 *
 * `userId` を受け取る関数は "use server" のファイルに置かない（クライアントから任意の userId で呼べてしまうため）。
 */
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { loadHouseholdAnalysis } from "@/lib/ledger-analysis-service"
import { computeAssetBreakdown, type BreakdownCategory } from "@/lib/asset-breakdown"
import { aggregateLedgerActuals, normalizeLifePlan, type LedgerCategoryTotal, type AutoActualPoint, type LifePlanData } from "@/lib/life-plan"

/** いまの資産・負債（ホームの内訳と同じ数え方。`computeAssetBreakdown`） */
export interface LifePlanBalanceSheet {
    /** 投資資産 */
    investment: number
    /** 現金・預金（生活資金・貯蓄・生活防衛費の合計） */
    cash: number
    living: number
    savings: number
    emergency: number
    /** 負債。**正の値** */
    liabilities: number
    creditCard: number
    debt: number
    /** 投資＋現金・預金−負債 */
    netWorth: number
}

export interface LifePlanActuals {
    /** 資産・口座の記録が1件も無ければ null */
    balance: LifePlanBalanceSheet | null
    /** 家計簿の直近12期間（今の期間を除く）の収入の合計。取引が無ければ null */
    annualIncome: number | null
    /** 同じ12期間の支出の合計（特別な支出を除く）。取引が無ければ null */
    annualExpense: number | null
    /** 同じ12期間の支出の大分類ごとの合計（年額）。住居費の実績を出すのに使う */
    expenseByCategory: LedgerCategoryTotal[]
    /** 集計した期間の数（家計簿を使い始めて12期間たっていなければ、それより少ない） */
    months: number
}

export interface LifePlanPageData {
    birthYear: number | null
    retirementAge: number | null
    plan: LifePlanData
    actuals: LifePlanActuals
    /** 今年より前の各年の年末の投資・現金・借入（資産の記録）。古い順（手入力を重ねるのは画面側） */
    pastActuals: AutoActualPoint[]
    currentYear: number
}

export async function loadLifePlan(userId: string): Promise<{ birthYear: number | null; retirementAge: number | null; plan: LifePlanData }> {
    const [user, row] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { birthYear: true, retirementAge: true } }),
        prisma.lifePlan.findUnique({ where: { userId }, select: { data: true } }),
    ])
    return {
        birthYear: user?.birthYear ?? null,
        retirementAge: user?.retirementAge ?? null,
        plan: normalizeLifePlan(row?.data),
    }
}

/** 資産カテゴリ（トップレベル）と、中身の無い口座の残高から、いまの資産・負債を出す */
export function balanceSheet(items: BreakdownCategory[]): LifePlanBalanceSheet | null {
    if (items.length === 0) return null
    const b = computeAssetBreakdown(items)
    const round = Math.round
    return {
        investment: round(b.investment),
        cash: round(b.cash),
        living: round(b.living),
        savings: round(b.savings),
        emergency: round(b.emergency),
        liabilities: round(b.totalLiabilities),
        creditCard: round(b.creditCard),
        debt: round(b.debt),
        netWorth: round(b.netWorth),
    }
}

export const EMPTY_LEDGER_ACTUALS: Omit<LifePlanActuals, "balance"> = { annualIncome: null, annualExpense: null, expenseByCategory: [], months: 0 }

/** 家計簿の直近12期間（今の期間は途中なので除く）の収入・支出と、支出の大分類ごとの合計 */
export async function loadLedgerActuals(userId: string): Promise<Omit<LifePlanActuals, "balance">> {
    const analysis = await loadHouseholdAnalysis(userId, -1, false, "month")
    return aggregateLedgerActuals(analysis.series.map((p) => p.summary))
}

export async function saveLifePlanRows(
    userId: string,
    profile: { birthYear: number | null; retirementAge: number | null },
    plan: LifePlanData
): Promise<void> {
    const data = plan as unknown as Prisma.InputJsonValue
    await prisma.$transaction([
        prisma.user.update({ where: { id: userId }, data: profile }),
        prisma.lifePlan.upsert({ where: { userId }, create: { userId, data }, update: { data } }),
    ])
}
