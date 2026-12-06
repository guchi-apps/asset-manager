"use server"

import { revalidatePath } from "next/cache"
import { getCurrentUserId } from "@/lib/auth"
import { getFinancialSnapshot } from "@/lib/user-financial-snapshot"
import { normalizeLifePlan, type LifePlanData } from "@/lib/life-plan"
import { latestAssets, loadLedgerActuals, loadLifePlan, saveLifePlanRows, type LifePlanPageData } from "@/lib/life-plan-service"

/** ライフプランの画面（`/life-plan`。Issue #1758）のデータ */
export async function getLifePlanPageData(): Promise<LifePlanPageData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    const [saved, snapshot, ledger] = await Promise.all([
        loadLifePlan(userId),
        getFinancialSnapshot(),
        loadLedgerActuals(userId).catch((error) => {
            console.error("[life-plan] Failed to load ledger actuals:", error)
            return { annualIncome: null, annualExpense: null, months: 0 }
        }),
    ])
    return {
        ...saved,
        actuals: { assets: latestAssets(snapshot.historyPoints), ...ledger },
        currentYear: new Date().getFullYear(),
    }
}

export interface SaveLifePlanInput {
    birthYear: number | null
    retirementAge: number | null
    plan: LifePlanData
}

type SaveResult = { success: true; plan: LifePlanData } | { success: false; error: string }

function toOptionalInteger(value: unknown): number | null | undefined {
    if (value == null || value === "") return null
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined
    return Math.round(value)
}

/**
 * ライフプランを保存する。生年・退職年齢は投資プロフィール（#397）と同じ `User` の値を更新する
 * （検証の範囲も `saveInvestmentProfile` と揃える）。
 */
export async function saveLifePlan(input: SaveLifePlanInput): Promise<SaveResult> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }

        const currentYear = new Date().getFullYear()
        const birthYear = toOptionalInteger(input.birthYear)
        if (birthYear === undefined || (birthYear != null && (birthYear < 1900 || birthYear > currentYear))) {
            return { success: false, error: `生年は1900〜${currentYear}の範囲で入力してください` }
        }
        const retirementAge = toOptionalInteger(input.retirementAge)
        if (retirementAge === undefined || (retirementAge != null && (retirementAge < 0 || retirementAge > 120))) {
            return { success: false, error: "退職年齢は0〜120の範囲で入力してください" }
        }
        const plan = normalizeLifePlan(input.plan)
        await saveLifePlanRows(userId, { birthYear, retirementAge }, plan)

        revalidatePath("/life-plan")
        // 生年・退職年齢はリバランスの投資プロフィールと共有している
        revalidatePath("/rebalance")
        return { success: true, plan }
    } catch (error) {
        console.error("Failed to save life plan:", error)
        return { success: false, error: "ライフプランの保存に失敗しました" }
    }
}
