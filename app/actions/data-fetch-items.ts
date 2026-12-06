"use server"

import { revalidatePath } from "next/cache"
import { TransactionType } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getCurrentUserId } from "@/lib/auth"
import { revalidateUserDashboard } from "@/lib/dashboard-cache"
import { sumCostBasis } from "@/lib/category-metrics"
import { getCalendarDayKey, getJstDayBounds, parseValuationDateInput } from "@/lib/valuation-day"
import { upsertValuationChange } from "@/lib/valuation-change"
import {
    isSkippedItemOutdated,
    resolveSkippedItemAction,
    resolveTargetValue,
    shouldRecordSaleFirst,
    type SkippedItemAction,
} from "@/lib/data-fetch-resolve"

/**
 * 見送ったZaim取得の項目を、データ連携画面（`/data-fetch`）から片付ける（#1724）。
 *
 * - 「この値で記録する」: 直近から大きく乖離して見送った値を、その記録日の評価額として保存する。
 *   翌晩からはこの値が比較の基準になるため、同じ理由では見送られなくなる
 * - 「0円で記録して自動取得から外す」: Zaimに見当たらなくなったアセット（全額売却・削除）を0円にし、
 *   自動取得の対象（`isValuationTarget`）から外す。毎晩「見当たらない」が出続けるのを止める
 * - 「今の記録のままにする」: 乖離を確認したうえで取得した値を使わない（#1767）。評価額は書かず、
 *   明細を片付け済み（`largeDiffKept`）にしてホームの警告から外す
 *
 * 判定は `lib/data-fetch-resolve.ts`。押す前に `prepareSkippedItemAction` で確認ダイアログの中身
 * （取得原価が残っているか）を返し、押したら `applySkippedItemAction` で同じ検査をし直してから書く。
 */

export interface SkippedItemPreview {
    action: SkippedItemAction
    categoryId: number
    categoryName: string
    recordDay: string
    previousValue: number | null
    target: number
    /** 取得原価（入金−出金）。現金・預金は評価額そのもの */
    costBasis: number
    /** 先に資産詳細で売却・出金を記録するよう案内するか */
    recordSaleFirst: boolean
}

export type SkippedItemPreviewResult =
    | { success: true; preview: SkippedItemPreview }
    | { success: false; error: string }

export type SkippedItemApplyResult = { success: true } | { success: false; error: string }

const OUTDATED_MESSAGE =
    "この項目のあとに評価額が記録されています。最新の取得結果か資産詳細で確かめてください。"

type LoadedItem = {
    item: { id: number; categoryId: number; recordDay: string; previousValue: number | null; reason: string | null }
    action: SkippedItemAction
    target: number
    category: { id: number; name: string; isCash: boolean }
}

async function loadItem(
    itemId: number,
    userId: string
): Promise<{ ok: true; loaded: LoadedItem } | { ok: false; error: string }> {
    // 本人の実行の明細だけを扱う。
    const item = await prisma.dataFetchItem.findFirst({
        where: { id: itemId, run: { userId } },
    })
    if (!item) return { ok: false, error: "項目が見つかりません" }

    const action = resolveSkippedItemAction({
        outcome: item.outcome,
        reason: item.reason,
        amount: item.amount,
        categoryId: item.categoryId,
        resolvedAt: item.resolvedAt,
    })
    if (!action || item.categoryId === null || !item.recordDay) {
        return { ok: false, error: "この項目は画面から記録できません" }
    }

    const category = await prisma.category.findFirst({
        where: { id: item.categoryId, userId },
        select: { id: true, name: true, isCash: true },
    })
    if (!category) return { ok: false, error: "対象のアセットが見つかりません" }

    // 古い明細の値で上書きしない（`isSkippedItemOutdated`）。
    const { end } = getJstDayBounds(item.recordDay)
    const latest = await prisma.asset.findFirst({
        where: { categoryId: category.id, userId },
        orderBy: { recordedAt: "desc" },
        select: { currentValue: true, recordedAt: true },
    })
    const outdated = isSkippedItemOutdated({
        recordDay: item.recordDay,
        previousValue: item.previousValue,
        latest: latest
            ? {
                  // 記録日より後の行は日付だけで判定できるよう、日の終わりと比べて畳む
                  dayKey: latest.recordedAt > end ? getCalendarDayKey(latest.recordedAt) : item.recordDay,
                  value: Number(latest.currentValue),
              }
            : null,
    })
    if (outdated) return { ok: false, error: OUTDATED_MESSAGE }

    return {
        ok: true,
        loaded: {
            item: {
                id: item.id,
                categoryId: category.id,
                recordDay: item.recordDay,
                previousValue: item.previousValue,
                reason: item.reason,
            },
            action,
            target: resolveTargetValue(action, item.amount),
            category,
        },
    }
}

async function loadCostBasis(categoryId: number, userId: string, isCash: boolean, value: number): Promise<number> {
    const transactions = await prisma.transaction.findMany({
        where: {
            categoryId,
            userId,
            type: { in: [TransactionType.DEPOSIT, TransactionType.WITHDRAW] },
        },
        select: { transactedAt: true, amount: true, type: true },
    })
    return sumCostBasis(transactions, isCash, value)
}

/** 確認ダイアログの中身を返す。書き込みは行わない */
export async function prepareSkippedItemAction(itemId: number): Promise<SkippedItemPreviewResult> {
    const userId = await getCurrentUserId()
    if (!userId) return { success: false, error: "ログインが必要です" }

    const result = await loadItem(itemId, userId)
    if (!result.ok) return { success: false, error: result.error }
    const { item, action, target, category } = result.loaded

    const costBasis = await loadCostBasis(category.id, userId, category.isCash, item.previousValue ?? 0)
    return {
        success: true,
        preview: {
            action,
            categoryId: category.id,
            categoryName: category.name,
            recordDay: item.recordDay,
            previousValue: item.previousValue,
            target,
            costBasis,
            recordSaleFirst: shouldRecordSaleFirst({
                target,
                previousValue: item.previousValue,
                costBasis,
                isCash: category.isCash,
            }),
        },
    }
}

/**
 * 乖離して見送った値を使わず、いまの記録のままにする（#1767）。
 * 評価額を書かないので、明細が古くなっていても（手で直した後でも）片付けられる。
 */
export async function keepCurrentValueAction(itemId: number): Promise<SkippedItemApplyResult> {
    const userId = await getCurrentUserId()
    if (!userId) return { success: false, error: "ログインが必要です" }

    // 本人の実行の明細だけを扱う。
    const item = await prisma.dataFetchItem.findFirst({
        where: { id: itemId, run: { userId } },
    })
    if (!item) return { success: false, error: "項目が見つかりません" }
    if (resolveSkippedItemAction(item) !== "acceptValue") {
        return { success: false, error: "この項目は片付けられません" }
    }

    // 同じアセットの前の晩のぶんもまとめて片付ける。
    await prisma.dataFetchItem.updateMany({
        where: {
            categoryId: item.categoryId,
            reason: "largeDiff",
            outcome: "SKIPPED",
            resolvedAt: null,
            run: { userId },
        },
        data: { reason: "largeDiffKept", resolvedAt: new Date() },
    })

    revalidatePath("/data-fetch")
    revalidatePath("/")
    return { success: true }
}

/** 記録する。押す前と同じ検査をし直し、古くなっていれば書かない */
export async function applySkippedItemAction(itemId: number): Promise<SkippedItemApplyResult> {
    const userId = await getCurrentUserId()
    if (!userId) return { success: false, error: "ログインが必要です" }

    const result = await loadItem(itemId, userId)
    if (!result.ok) return { success: false, error: result.error }
    const { item, action, target, category } = result.loaded

    // 自動取得と同じく、取引を作らず評価額だけを記録する（`lib/zaim-sync.ts`）。
    const written = await upsertValuationChange({
        categoryId: category.id,
        userId,
        date: parseValuationDateInput(item.recordDay),
        value: target,
        confirmOverwrite: true,
        createTransaction: false,
    })
    if ("needsConfirmation" in written || !written.success) {
        return { success: false, error: "error" in written && written.error ? written.error : "記録に失敗しました" }
    }

    if (action === "zeroAndDetach") {
        await prisma.category.update({
            where: { id: category.id },
            data: { isValuationTarget: false },
        })
    }

    // 同じアセット・同じ理由の未対応の明細（前の晩のぶん）もまとめて片付ける。
    await prisma.dataFetchItem.updateMany({
        where: {
            categoryId: category.id,
            reason: item.reason,
            outcome: "SKIPPED",
            resolvedAt: null,
            run: { userId },
        },
        data: { resolvedAt: new Date() },
    })

    revalidatePath("/data-fetch")
    revalidatePath("/")
    revalidatePath("/assets")
    revalidatePath(`/assets/${category.id}`)
    revalidateUserDashboard(userId)
    return { success: true }
}
