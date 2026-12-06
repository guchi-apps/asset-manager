/**
 * ライフプラン（Issue #1758・#1768）の読み書き。
 *
 * `userId` を受け取る関数は "use server" のファイルに置かない（クライアントから任意の userId で呼べてしまうため）。
 */
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { loadAnalysisEntries, loadAnalysisPeriods, loadHouseholdAnalysis } from "@/lib/ledger-analysis-service"
import { precedingPeriods, summarizeByPeriod } from "@/lib/ledger-trend"
import { normalizePaydaySettings } from "@/lib/pay-period"
import { computeAssetBreakdown, type BreakdownCategory } from "@/lib/asset-breakdown"
import { aggregateLedgerActuals, fiscalYearOfDay, ledgerYearActual, normalizeLifePlan, type LedgerCategoryTotal, type LedgerMonthIncome, type LedgerYearActual, type AutoActualPoint, type LifePlanData } from "@/lib/life-plan"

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
    /** 同じ12期間の収入のうち給与（給与＋賞与）。取引が無ければ null（#1812） */
    annualSalary: number | null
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
    /** 今年度より前の各年度の年度末（3月末）の投資・現金・借入（資産の記録）。古い順（手入力を重ねるのは画面側） */
    pastActuals: AutoActualPoint[]
    /** 家計簿の年度ごとの収入（給与・一時収入）・支出（今年度を除く。古い順）。実績列に使う */
    ledgerYears: LedgerYearActual[]
    /** 家計簿の期間（月）ごとの収入（今年度・去年度ぶん。今の期間を含む）。今年度の給与の見込みに使う（#1830） */
    ledgerMonths: LedgerMonthIncome[]
    /** 今の年度（4月〜翌3月。1〜3月は前の年）。表の列・手入力のキーはこの年度で持つ */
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

/** 家計簿を実績として扱う最初の年度。これより前の年度は家計簿の収入・支出を参考に出さない */
export const LEDGER_FIRST_FISCAL_YEAR = 2026

export const EMPTY_LEDGER_ACTUALS: Omit<LifePlanActuals, "balance"> = { annualIncome: null, annualSalary: null, annualExpense: null, expenseByCategory: [], months: 0 }

/** 家計簿の直近12期間（今の期間は途中なので除く）の収入・支出と、支出の大分類ごとの合計 */
export async function loadLedgerActuals(userId: string): Promise<Omit<LifePlanActuals, "balance">> {
    const analysis = await loadHouseholdAnalysis(userId, -1, false, "month")
    return aggregateLedgerActuals(analysis.series.map((p) => p.summary))
}

/** 家計簿の年度（4月分〜翌3月分）ごとの収入・支出。今の年度は途中なので除く。収入計・支出計は家計簿の収入・支出と一致する（#1812） */
export async function loadLedgerYearActuals(userId: string): Promise<LedgerYearActual[]> {
    const analysis = await loadHouseholdAnalysis(userId, 0, false, "year")
    return analysis.series
        .filter((p) => p.period.start !== analysis.period.start)
        .map((p) => ledgerYearActual(fiscalYearOfDay(p.period.start), p.summary))
        .filter((a) => a.salary !== 0 || a.otherIncome !== 0 || a.expense !== 0)
        // 2024・2025年度は家計簿を使い始める前で、取り込み済みの値は不完全。収入・支出・差額に出さない（#1848）
        .filter((a) => a.year >= LEDGER_FIRST_FISCAL_YEAR)
}

/** 家計簿の期間（月）ごとの給与・その他収入。今年度の見込みに、去年度の残り期間と今年度の実績を使う（#1830） */
export async function loadLedgerMonthIncomes(userId: string): Promise<LedgerMonthIncome[]> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { paydayDay: true, paydayHolidayRule: true } })
    const payday = normalizePaydaySettings(user?.paydayDay, user?.paydayHolidayRule)
    const { mode, period } = await loadAnalysisPeriods(userId, 0, "month")
    // 今年度の期間と去年度の期間がすべて入るよう、24期間さかのぼる
    const periods = precedingPeriods(period, 24, mode, payday)
    const { entries, categories, kindById } = await loadAnalysisEntries(userId, periods[0].start, period.end)
    const series = summarizeByPeriod(
        periods,
        entries.map((e) => ({
            date: e.date,
            kind: e.kind,
            status: e.status,
            amount: e.amount,
            excludeFromTotals: e.excludeFromTotals,
            special: e.special,
            toAccountId: e.toAccountId,
            toAccountKind: e.toAccountId != null ? kindById.get(e.toAccountId) ?? null : null,
            advanceTotal: e.advanceTotal,
            lines: e.lines.map((l) => ({ amount: l.amount, categoryId: l.categoryId })),
        })),
        categories
    )
    return series.map((p) => {
        const a = ledgerYearActual(0, p.summary)
        return { end: p.period.end, salary: a.salary, otherIncome: a.otherIncome }
    })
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
