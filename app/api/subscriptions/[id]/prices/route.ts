import { NextRequest, NextResponse } from "next/server"

import { parseSubscriptionPriceApiInput } from "@/lib/subscription-api-input"
import { addPrice, SubscriptionPatchError } from "@/lib/subscription-service"
import { findZaimSyncUser } from "@/lib/zaim-sync"
import { isAutomationAuthorizedShared } from "@/lib/automation-auth"

async function isAuthorized(request: NextRequest): Promise<boolean> {
    return isAutomationAuthorizedShared(request.headers.get("authorization"), "write", "POST /api/subscriptions/[id]/prices")
}

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    if (!(await isAuthorized(request))) {
        return NextResponse.json({ status: "error", reason: "Unauthorized" }, { status: 401 })
    }

    const user = await findZaimSyncUser()
    if (!user) {
        return NextResponse.json({ status: "error", reason: "Sync user not found" }, { status: 404 })
    }

    const { id: rawId } = await params
    const subscriptionId = Number(rawId)
    if (!Number.isSafeInteger(subscriptionId) || subscriptionId <= 0) {
        return NextResponse.json({ status: "error", reason: "定期払いIDが正しくありません" }, { status: 400 })
    }

    let body: unknown
    try {
        body = await request.json()
    } catch {
        return NextResponse.json({ status: "error", reason: "入力が正しくありません" }, { status: 400 })
    }

    const parsed = parseSubscriptionPriceApiInput(body)
    if (!parsed.ok) return NextResponse.json({ status: "error", reason: parsed.error }, { status: 400 })

    try {
        const id = await addPrice(user.id, subscriptionId, parsed.value)
        return NextResponse.json({
            status: "created",
            subscriptionId,
            priceId: id,
            price: { id, ...parsed.value },
        }, { status: 201 })
    } catch (error) {
        if (error instanceof SubscriptionPatchError) {
            return NextResponse.json({ status: "error", reason: error.message }, { status: error.status })
        }
        console.error("料金履歴の追加に失敗しました", error)
        return NextResponse.json({ status: "error", reason: "料金履歴を追加できませんでした" }, { status: 500 })
    }
}
