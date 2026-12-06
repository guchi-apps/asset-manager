import { NextResponse } from "next/server"

import { getCurrentUserId } from "@/lib/auth"
import { getLatestValuationFetchedAt } from "@/lib/data-fetch-log"
import { getFinancialSnapshot } from "@/lib/user-financial-snapshot"
import { buildWidgetAssetSummary } from "@/lib/widget-asset-summary"
import { loadLedgerPage } from "@/lib/ledger-service"

export const dynamic = "force-dynamic"

/**
 * iOSウィジェット「資産」の元になる、ホームの資産カードと同じ集計（#1791）。
 * アプリが WebView の中から `fetch` で読み、共有領域（App Group）へ保存する。ログインのCookieが WebView にしか無いため。
 *
 * 集計が作れないときは、0円の値を返さず 401・503 を返す（アプリは保存済みの値を消さずに残す）。
 */
export async function GET() {
    const headers = { "Cache-Control": "no-store" }
    const userId = await getCurrentUserId()
    if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers })

    try {
        const [snapshot, ledger, fetchedAt] = await Promise.all([
            getFinancialSnapshot(),
            loadLedgerPage(userId, 0),
            getLatestValuationFetchedAt(userId).catch(() => null),
        ])
        const summary = buildWidgetAssetSummary({
            categories: snapshot.categories,
            history: snapshot.historyPoints,
            accounts: ledger.accounts,
            fetchedAt: fetchedAt ? fetchedAt.toISOString() : null,
        })
        return NextResponse.json(summary, { headers })
    } catch (error) {
        console.error("[api/widget/asset-summary] Error:", error)
        return NextResponse.json({ error: "unavailable" }, { status: 503, headers })
    }
}
