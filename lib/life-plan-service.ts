/**
 * ライフプラン（Issue #1758）の読み書き。
 *
 * `userId` を受け取る関数は "use server" のファイルに置かない（クライアントから任意の userId で呼べてしまうため）。
 */
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { loadHouseholdAnalysis } from "@/lib/ledger-analysis-service"
import { regularExpense } from "@/lib/ledger-summary"
import { normalizeLifePlan, type LifePlanData } from "@/lib/life-plan"
import type { HistoryPoint } from "@/lib/history-compute"

export interface LifePlanActuals {
    /** 投資資産・口座の最新の合計（円）。記録が無ければ null */
    assets: number | null
    /** 家計簿の直近12期間（今の期間を除く）の収入の合計。取引が無ければ null */
    annualIncome: number | null
    /** 同じ12期間の支出の合計（特別な支出を除く）。取引が無ければ null */
    annualExpense: number | null
    /** 集計した期間の数（家計簿を使い始めて12期間たっていなければ、それより少ない） */
    months: number
}

export interface LifePlanPageData {
    birthYear: number | null
    retirementAge: number | null
    plan: LifePlanData
    actuals: LifePlanActuals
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

/** 最新の資産合計。ホームの総資産と同じく totalAssets（無ければ netWorth）を使う */
export function latestAssets(points: readonly HistoryPoint[]): number | null {
    const last = points.at(-1)
    if (!last) return null
    const value = last.totalAssets ?? last.netWorth
    return value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value))
}

/** 家計簿の直近12期間（今の期間は途中なので除く）の収入・支出 */
export async function loadLedgerActuals(userId: string): Promise<Pick<LifePlanActuals, "annualIncome" | "annualExpense" | "months">> {
    const analysis = await loadHouseholdAnalysis(userId, -1, false, "month")
    const used = analysis.series.filter((p) => p.summary.income !== 0 || p.summary.expense !== 0)
    if (used.length === 0) return { annualIncome: null, annualExpense: null, months: 0 }
    // 12期間に満たないときは、ある期間の平均を12倍して年額にそろえる
    const scale = analysis.series.length / used.length
    const income = used.reduce((sum, p) => sum + p.summary.income, 0)
    const expense = used.reduce((sum, p) => sum + regularExpense(p.summary), 0)
    return { annualIncome: Math.round(income * scale), annualExpense: Math.round(expense * scale), months: used.length }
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
