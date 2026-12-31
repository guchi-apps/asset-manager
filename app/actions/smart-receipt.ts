"use server"

import { revalidatePath } from "next/cache"
import { getCurrentUser } from "@/lib/auth"
import { isZaimAllowedEmail } from "@/lib/zaim-access"
import { registerLinkedReceipts } from "@/lib/ledger-receipt-service"
import { importSmartReceipt, previewSmartReceipts, type SmartReceiptPreviewRow } from "@/lib/smart-receipt-import"
import type { ActionResult } from "@/app/actions/receipts"

/** 2年ぶん(25か月)の出力でも収まる大きさ。これを超えるファイルは読まない */
const MAX_TEXT_LENGTH = 800_000

async function run<T>(text: string, fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
    const user = await getCurrentUser()
    if (!user) return { success: false, error: "ログインが必要です" }
    if (!isZaimAllowedEmail(user.email)) return { success: false, error: "この操作は許可されていません" }
    if (text.length > MAX_TEXT_LENGTH) return { success: false, error: "ファイルが大きすぎます" }
    try {
        return { success: true, data: await fn(user.id) } as ActionResult<T>
    } catch (error) {
        console.error("Smart receipt import failed:", error)
        return { success: false, error: error instanceof Error ? error.message : "読み込みに失敗しました" }
    }
}

export async function previewSmartReceiptsAction(text: string): Promise<ActionResult<SmartReceiptPreviewRow[]>> {
    return run(text, (userId) => previewSmartReceipts(userId, text))
}

export async function importSmartReceiptAction(text: string, key: string): Promise<ActionResult<boolean>> {
    return run(text, (userId) => importSmartReceipt(userId, text, key))
}

/** 取り込んだあとにまとめて家計簿へ登録する（口座未定の反映待ち。取り込み開始日以降だけ） */
export async function registerSmartReceiptsAction(): Promise<ActionResult<number>> {
    const result = await run("", async (userId) => (await registerLinkedReceipts(userId)).failed.length)
    revalidatePath("/receipts")
    revalidatePath("/ledger")
    return result
}
