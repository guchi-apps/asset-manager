import { NextRequest, NextResponse } from "next/server"
import { findZaimSyncUser } from "@/lib/zaim-sync"
import { isAutomationAuthorizedShared } from "@/lib/automation-auth"
import { importPayment, validatePaymentImportInput, type PaymentImportInput } from "@/lib/payment-import"

async function isAuthorized(request: NextRequest): Promise<boolean> {
    return isAutomationAuthorizedShared(request.headers.get("authorization"), "receipt-import", "POST /api/receipts/import")
}

export async function POST(request: NextRequest) {
    if (!(await isAuthorized(request))) return NextResponse.json({ status: "error", reason: "Unauthorized" }, { status: 401 })
    const user = await findZaimSyncUser()
    if (!user) return NextResponse.json({ status: "error", reason: "Import user not found" }, { status: 404 })

    let body: unknown
    try {
        body = await request.json()
    } catch {
        return NextResponse.json({ status: "error", reason: "入力が正しくありません" }, { status: 400 })
    }

    let input: PaymentImportInput
    try {
        input = validatePaymentImportInput(body)
    } catch (error) {
        return NextResponse.json({ status: "error", reason: error instanceof Error ? error.message : "入力が正しくありません" }, { status: 400 })
    }

    // ここから先の失敗はサーバー側の問題。500にして呼び出し側が再送できるようにし、内部のエラー文は返さない。
    // レシートを保存したあとの失敗は再送で続きが走らないので、500にせず pendingReview で返る（finishPaymentImport）
    try {
        return NextResponse.json(await importPayment(user.id, input))
    } catch (error) {
        console.error("Payment import failed:", error)
        return NextResponse.json({ status: "error", reason: "取り込みに失敗しました" }, { status: 500 })
    }
}
