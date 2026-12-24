"use server"

import { revalidatePath } from "next/cache"

import { getCurrentUserId } from "@/lib/auth"
import { isLlmConfigured, llmCredentialName } from "@/lib/llm/client"
import { meisaiClosedMessage } from "@/lib/meisai-cutover"
import {
    buildCheckContext,
    CHECK_FILE_TYPES,
    hasReflectableValues,
    MAX_FILE_BYTES,
    normalizeRecord,
    normalizeSlip,
    recentTurns,
    slipReflection,
    slipSummary,
    slipYearError,
    type TaxCheckReply,
    type TaxCheckTurn,
} from "@/lib/tax/check"
import { requestTaxCheck, TaxCheckError } from "@/lib/tax/check-ai"
import { addCheckItem, deleteCheckItem, getCheckItems, replaceWithholdingItem } from "@/lib/tax/check-store"
import { getTaxYearData } from "@/lib/tax/data"
import { computeQuota } from "@/lib/tax/quota"
import * as service from "@/lib/tax/service"
import type { TaxActionResult } from "@/lib/tax/types"
import { SaveDeductionsSchema, SaveOverridesSchema, YearSchema } from "@/lib/tax/validators"

/**
 * 年末の確認（Issue #2035）のサーバーアクション。
 * AIは提案するだけで、保存は利用者がボタンを押した `applyWithholding` / `addTaxCheckRecord` だけが行う。
 */

const MAX_TURN_LENGTH = 10_000
const MAX_MESSAGE_LENGTH = 2_000

export type TaxCheckChatResult = { success: true; reply: TaxCheckReply } | { success: false; error: string }

/** 認証と、移行前の閉鎖判定。通れば userId */
async function requireUser(): Promise<{ userId: string } | { error: string }> {
    const closed = meisaiClosedMessage()
    if (closed) return { error: closed }
    const userId = await getCurrentUserId()
    return userId ? { userId } : { error: "ログインが必要です" }
}

function sanitizeTurns(turns: unknown): TaxCheckTurn[] | null {
    if (!Array.isArray(turns)) return null
    const result: TaxCheckTurn[] = []
    for (const turn of recentTurns(turns)) {
        const raw = (turn ?? {}) as Record<string, unknown>
        if ((raw.role !== "user" && raw.role !== "assistant") || typeof raw.content !== "string") return null
        if (raw.content.length > MAX_TURN_LENGTH) return null
        result.push({ role: raw.role, content: raw.content })
    }
    return result
}

function sanitizeFile(file: unknown): { mimeType: string; base64: string } | null {
    const raw = (file ?? {}) as Record<string, unknown>
    if (typeof raw.mimeType !== "string" || typeof raw.base64 !== "string") return null
    if (!(CHECK_FILE_TYPES as readonly string[]).includes(raw.mimeType)) return null
    if (raw.base64.length === 0 || raw.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) return null
    return { mimeType: raw.mimeType, base64: raw.base64 }
}

export async function chatTaxCheck(input: {
    year: number
    turns: TaxCheckTurn[]
    message?: string
    file?: { mimeType: string; base64: string }
}): Promise<TaxCheckChatResult> {
    const user = await requireUser()
    if ("error" in user) return { success: false, error: user.error }
    const year = YearSchema.safeParse(input?.year)
    if (!year.success) return { success: false, error: "年が正しくありません" }
    const turns = sanitizeTurns(input.turns)
    if (!turns) return { success: false, error: "会話を送れませんでした。画面を再読み込みしてください。" }
    const message = typeof input.message === "string" ? input.message.trim() : ""
    if (message.length > MAX_MESSAGE_LENGTH) return { success: false, error: "メッセージが長すぎます" }
    const file = input.file === undefined ? undefined : sanitizeFile(input.file)
    if (file === null) return { success: false, error: "画像かPDF（5MBまで）を添付してください" }
    if (!isLlmConfigured("advice")) {
        return { success: false, error: `${llmCredentialName("advice")} が設定されていないため、AIを使えません` }
    }

    try {
        const [data, previousItems] = await Promise.all([
            getTaxYearData(user.userId, year.data),
            getCheckItems(user.userId, year.data - 1),
        ])
        const { isWithholdingConfirmed, donated } = computeQuota({
            year: year.data,
            additional: data.additional,
            projection: data.projection,
            amounts: data.amounts,
            overrides: data.overrides,
            donation: data.donationSummary,
            grossIncome: undefined,
            socialInsuranceTotal: undefined,
        })
        const context = buildCheckContext({
            year: year.data,
            items: data.checkItems,
            previousItems,
            isWithholdingReflected: isWithholdingConfirmed,
            isLocked: data.isLocked,
            donation: {
                donated,
                total: data.donationSummary.total,
                donationCount: data.donationSummary.donationCount,
                municipalityCount: data.donationSummary.municipalityCount,
            },
        })
        return { success: true, reply: await requestTaxCheck({ context, turns, message, file }) }
    } catch (error) {
        if (error instanceof TaxCheckError) return { success: false, error: error.message }
        console.error("Tax check chat failed", error)
        return { success: false, error: "AIとの対話に失敗しました" }
    }
}

async function write(task: (userId: string) => Promise<string | null>, failure: string): Promise<TaxActionResult> {
    const user = await requireUser()
    if ("error" in user) return { success: false, error: user.error }
    try {
        const error = await task(user.userId)
        if (error) return { success: false, error }
        revalidatePath("/tax", "layout")
        revalidatePath("/furusato", "layout")
        return { success: true, data: undefined }
    } catch (error) {
        console.error(failure, error)
        return { success: false, error: failure }
    }
}

export async function applyWithholding(input: { year: number; slip: unknown }): Promise<TaxActionResult> {
    return write(async (userId) => {
        const year = YearSchema.safeParse(input?.year)
        const slip = normalizeSlip(input?.slip)
        if (!year.success || !slip) return "入力値が正しくありません"
        const yearError = slipYearError(slip, year.data)
        if (yearError) return yearError
        const reflection = slipReflection(slip)
        if (!hasReflectableValues(reflection)) return "反映できる金額が読み取れませんでした"
        const overrides = SaveOverridesSchema.safeParse({ year: year.data, values: reflection.overrides })
        const deductions = SaveDeductionsSchema.safeParse({ year: year.data, amounts: reflection.deductions })
        if (!overrides.success || !deductions.success) return "金額が正しくありません"
        if ((await getTaxYearData(userId, year.data)).isLocked) {
            return "この年は確定済みです。反映するには確定を解除してください。"
        }
        await service.saveDeductions(userId, year.data, deductions.data.amounts)
        await service.saveOverrides(userId, year.data, overrides.data.values)
        await replaceWithholdingItem(userId, year.data, slipSummary(slip), slip.uncovered)
        return null
    }, "反映に失敗しました")
}

export async function addTaxCheckRecord(input: { year: number; record: unknown }): Promise<TaxActionResult> {
    return write(async (userId) => {
        const year = YearSchema.safeParse(input?.year)
        const record = normalizeRecord(input?.record)
        if (!year.success || !record) return "入力値が正しくありません"
        if (record.deduction && (await getTaxYearData(userId, year.data)).isLocked) {
            return "この年は確定済みです。控除を追加するには確定を解除してください。"
        }
        await addCheckItem(userId, year.data, record)
        return null
    }, "登録に失敗しました")
}

export async function deleteTaxCheckRecord(id: string): Promise<TaxActionResult> {
    return write(async (userId) => {
        if (typeof id !== "string" || !id) return "入力値が正しくありません"
        await deleteCheckItem(userId, id)
        return null
    }, "削除に失敗しました")
}
