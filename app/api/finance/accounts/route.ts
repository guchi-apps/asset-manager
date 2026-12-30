import { NextRequest, NextResponse } from "next/server"

import { isAccountPurpose } from "@/lib/account-purpose"
import { authorizeFinanceApi, financeApiFailure } from "@/lib/finance-api-auth"
import { loadFinanceAccounts } from "@/lib/finance-summary-service"
import { todayDayKey } from "@/lib/subscription-billing"

/**
 * 家計簿の口座ごとの現在の金額（Issue #1960。モローのチャットがAIDE経由で読む）。非表示の口座は返さない。
 * `?purpose=SAVINGS` のように用途（`INVESTMENT`・`SAVINGS`・`LIVING`・`EMERGENCY`・`CREDIT_CARD`・`LIABILITY`）で絞れる。
 * 金額は、中身の資産を結び付けた証券・投資の口座は評価額、それ以外は家計簿の残高。Zaimの残高は返さないので、口座タブがZaimの残高を
 * 表示している口座は画面と一致しない。ポイント口座は `pointAccounts` にptで返す。詳細は `docs/finance-api.md`。
 */
export async function GET(request: NextRequest) {
    const auth = await authorizeFinanceApi(request.headers.get("authorization"), "GET /api/finance/accounts")
    if (auth.error) return auth.error

    const purposeParam = request.nextUrl.searchParams.get("purpose")
    if (purposeParam != null && !isAccountPurpose(purposeParam)) {
        return NextResponse.json({ status: "error", reason: "Invalid purpose" }, { status: 400 })
    }
    try {
        const summary = await loadFinanceAccounts(auth.userId, purposeParam)
        return NextResponse.json({ status: "ok", asOf: todayDayKey(), ...summary })
    } catch (error) {
        return financeApiFailure("api/finance/accounts", error)
    }
}
