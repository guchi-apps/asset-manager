import { NextRequest, NextResponse } from "next/server"
import { findZaimSyncUser, hasMoneyForwardTargets, syncZaimValuations } from "@/lib/zaim-sync"
import { isAutomationAuthorizedShared } from "@/lib/automation-auth"
import { hasZaimValuationTargets } from "@/lib/zaim-usage"

async function isAuthorized(request: NextRequest): Promise<boolean> {
    return isAutomationAuthorizedShared(request.headers.get("authorization"), "write", "POST /api/zaim/sync")
}

export async function POST(request: NextRequest) {
    if (!(await isAuthorized(request))) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const configuredEmail = process.env.ZAIM_SYNC_USER_EMAIL
    if (!configuredEmail) {
        return NextResponse.json(
            { error: "ZAIM_SYNC_USER_EMAIL is not configured" },
            { status: 500 }
        )
    }

    // ZAIM_SYNC_USER_EMAIL は「,」区切りで複数指定できる。
    const user = await findZaimSyncUser()

    if (!user) {
        return NextResponse.json({ error: "Sync user not found" }, { status: 404 })
    }

    // 対応付けの初期設定用に、DBへ書き込まず取得結果だけを確認できるようにする。
    const dryRun = request.nextUrl.searchParams.get("dryRun") === "1"

    // 記録日はAIDEが巡回した時刻から決まる（#254）。巡回が何日も止まっていると
    // 過去日の記録を上書きしてしまうため、古い・空のキャッシュでは何も保存しない。
    // 見送ったことは応答の `staleSkipped` と `freshness` で分かる。
    const run = async (source: "ZAIM" | "MONEYFORWARD") => {
        try {
            return await syncZaimValuations(user.id, { source, dryRun, requireFresh: true })
        } catch (error) {
            console.error(`${source} automatic sync failed:`, error)
            return null
        }
    }

    // 取得元は独立して反映し、片方が失敗してももう片方は続ける（#2129）。使う資産が無い取得元は読まない（#2192）。
    // dryRunは対応付けの初期設定用なので、資産が無くてもZaimを読む
    const usesZaim = dryRun || (await hasZaimValuationTargets(user.id))
    const usesMoneyForward = await hasMoneyForwardTargets(user.id)
    const result = usesZaim ? await run("ZAIM") : null
    const moneyForward = usesMoneyForward ? await run("MONEYFORWARD") : null
    const failed = (usesZaim && !result) || (usesMoneyForward && !moneyForward)

    if (failed && !result && !moneyForward) {
        return NextResponse.json({ error: "Zaim sync failed" }, { status: 502 })
    }
    return NextResponse.json(
        { success: !failed, ...result, ...(usesMoneyForward ? { moneyForward } : {}) },
        { status: failed ? 502 : 200 }
    )
}
