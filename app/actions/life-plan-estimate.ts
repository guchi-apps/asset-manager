"use server"

import { getCurrentUserId } from "@/lib/auth"
import { isLlmConfigured, llmCredentialName } from "@/lib/llm/client"
import { LIFE_PLAN_LIMITS, normalizeLifePlan, resolveHousingCategoryIds, type LifePlanChild } from "@/lib/life-plan"
import {
    LifePlanEstimateError,
    requestChildEstimate,
    requestLivingEstimate,
    type ChildEstimate,
    type EstimateHousehold,
    type LivingEstimate,
} from "@/lib/life-plan-estimate"
import { EMPTY_LEDGER_ACTUALS, loadLedgerActuals, loadLifePlan } from "@/lib/life-plan-service"

export interface EstimateTextInput {
    region: string
    note: string
}

export interface ChildEstimateInput extends EstimateTextInput {
    /** 編集中の子ども。新規は null。保存済みの本人の行を「ほかの子ども」から外す */
    childId: string | null
    birthYear: number
    courses: LifePlanChild["courses"]
}

type EstimateResult<T> = { success: true; estimate: T } | { success: false; error: string }

function limitText(value: unknown, max: number): string {
    return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** 家計簿の実績と子どもの生年は、画面から受け取らずサーバー側で読み直す */
async function loadHousehold(userId: string, input: EstimateTextInput, excludeChildId: string | null): Promise<EstimateHousehold> {
    const [saved, ledger] = await Promise.all([
        loadLifePlan(userId),
        loadLedgerActuals(userId).catch((error) => {
            console.error("[life-plan-estimate] Failed to load ledger actuals:", error)
            return EMPTY_LEDGER_ACTUALS
        }),
    ])
    return {
        currentYear: new Date().getFullYear(),
        region: limitText(input.region, LIFE_PLAN_LIMITS.maxRegionLength),
        note: limitText(input.note, LIFE_PLAN_LIMITS.maxNoteLength),
        childBirthYears: saved.plan.children.filter((c) => c.id !== excludeChildId).map((c) => c.birthYear),
        ledger: { ...ledger, housingCategoryIds: resolveHousingCategoryIds(saved.plan, ledger.expenseByCategory) },
    }
}

async function run<T>(request: (userId: string) => Promise<T>): Promise<EstimateResult<T>> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!isLlmConfigured("advice")) {
            return { success: false, error: `${llmCredentialName("advice")} が設定されていないため、AIの見積もりを使えません` }
        }
        return { success: true, estimate: await request(userId) }
    } catch (error) {
        if (error instanceof LifePlanEstimateError) return { success: false, error: error.message }
        console.error("Failed to estimate life plan cost:", error)
        return { success: false, error: "AIの見積もりに失敗しました" }
    }
}

/** 子どもの段階ごとの年額の案（Issue #1772）。保存はしない */
export async function estimateChildCost(input: ChildEstimateInput): Promise<EstimateResult<ChildEstimate>> {
    return run(async (userId) => {
        // 生年・進路は保存と同じ正規化を通す
        const [child] = normalizeLifePlan({ children: [{ name: "child", birthYear: input.birthYear, courses: input.courses }] }).children
        const household = await loadHousehold(userId, input, limitText(input.childId, 40) || null)
        return requestChildEstimate(child, household)
    })
}

/** 基本生活費（住居費・子どもの費用を除く）の年額の案（Issue #1772）。保存はしない */
export async function estimateLivingCost(input: EstimateTextInput): Promise<EstimateResult<LivingEstimate>> {
    return run(async (userId) => requestLivingEstimate(await loadHousehold(userId, input, null)))
}
