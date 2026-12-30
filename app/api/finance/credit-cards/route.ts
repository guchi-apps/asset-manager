import { NextRequest, NextResponse } from "next/server"

import { authorizeFinanceApi, financeApiFailure } from "@/lib/finance-api-auth"
import { CARD_SPENDING_DEFAULT_DAYS, CARD_SPENDING_MAX_DAYS, loadFinanceCreditCards } from "@/lib/finance-summary-service"

/**
 * 持っているクレジットカードと基本還元率、直近の利用額の割合（Issue #1960。モローのチャットがAIDE経由で読む）。
 * 利用額は `?days=`（既定30・最大366。今日を含む）日ぶん。カード番号は下4桁だけを返す。詳細は `docs/finance-api.md`。
 */
export async function GET(request: NextRequest) {
    const auth = await authorizeFinanceApi(request.headers.get("authorization"), "GET /api/finance/credit-cards")
    if (auth.error) return auth.error

    const daysParam = request.nextUrl.searchParams.get("days")
    const days = daysParam == null ? CARD_SPENDING_DEFAULT_DAYS : Number(daysParam)
    if (!Number.isInteger(days) || days < 1 || days > CARD_SPENDING_MAX_DAYS) {
        return NextResponse.json({ status: "error", reason: `days must be an integer between 1 and ${CARD_SPENDING_MAX_DAYS}` }, { status: 400 })
    }
    try {
        return NextResponse.json({ status: "ok", ...(await loadFinanceCreditCards(auth.userId, days)) })
    } catch (error) {
        return financeApiFailure("api/finance/credit-cards", error)
    }
}
