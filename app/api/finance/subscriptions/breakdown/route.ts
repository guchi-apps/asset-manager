import { NextRequest, NextResponse } from "next/server"

import { authorizeFinanceApi, financeApiFailure } from "@/lib/finance-api-auth"
import { loadFinanceSubscriptionBreakdown } from "@/lib/finance-summary-service"

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50

/**
 * 定期払い（解約済みを除く）の月額の割合（Issue #1960。モローのチャットがAIDE経由で読む）。
 * 支払い方法・ラベル・契約ごとの月額と割合を返す。契約ごとの行は `?limit=`（既定10・最大50）件。
 * 契約そのものの一覧は `/api/subscriptions`。詳細は `docs/finance-api.md`。
 */
export async function GET(request: NextRequest) {
    const auth = await authorizeFinanceApi(request.headers.get("authorization"), "GET /api/finance/subscriptions/breakdown")
    if (auth.error) return auth.error

    const limitParam = request.nextUrl.searchParams.get("limit")
    const limit = limitParam == null ? DEFAULT_LIMIT : Number(limitParam)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        return NextResponse.json({ status: "error", reason: `limit must be an integer between 1 and ${MAX_LIMIT}` }, { status: 400 })
    }
    try {
        return NextResponse.json({ status: "ok", ...(await loadFinanceSubscriptionBreakdown(auth.userId, limit)) })
    } catch (error) {
        return financeApiFailure("api/finance/subscriptions/breakdown", error)
    }
}
