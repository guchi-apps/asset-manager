import { NextRequest, NextResponse } from "next/server"

import { authorizeFinanceApi, financeApiFailure } from "@/lib/finance-api-auth"
import { loadFinanceInvestments } from "@/lib/finance-summary-service"

/**
 * 投資資産の評価額・評価損益と、損益額の増減（Issue #1960。モローのチャットがAIDE経由で読む）。
 * 増減は投資資産 ＞ サマリーの「損益 1日前比・7日前比・30日前比」と同じ値。詳細は `docs/finance-api.md`。
 */
export async function GET(request: NextRequest) {
    const auth = await authorizeFinanceApi(request.headers.get("authorization"), "GET /api/finance/investments")
    if (auth.error) return auth.error
    try {
        return NextResponse.json({ status: "ok", ...(await loadFinanceInvestments(auth.userId)) })
    } catch (error) {
        return financeApiFailure("api/finance/investments", error)
    }
}
