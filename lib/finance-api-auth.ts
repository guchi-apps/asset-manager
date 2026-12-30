import { NextResponse } from "next/server"

import { isAutomationAuthorizedShared } from "@/lib/automation-auth"
import { findZaimSyncUser } from "@/lib/zaim-sync"

/**
 * `/api/finance/*`（Issue #1960）の認証と対象ユーザー。`/api/subscriptions` と同じ `ZAIM_SYNC_SECRET` のBearerで、
 * 対象は `ZAIM_SYNC_USER_EMAIL` の1人に固定する。これらの口は `lib/public-paths.ts` でセッション検証を外しているため、守りはここだけ。
 */
export async function authorizeFinanceApi(
    authorization: string | null,
    route: string
): Promise<{ userId: string; error?: undefined } | { userId?: undefined; error: NextResponse }> {
    if (!(await isAutomationAuthorizedShared(authorization, "read", route))) {
        return { error: NextResponse.json({ status: "error", reason: "Unauthorized" }, { status: 401 }) }
    }
    const user = await findZaimSyncUser()
    if (!user) return { error: NextResponse.json({ status: "error", reason: "Sync user not found" }, { status: 404 }) }
    return { userId: user.id }
}

/** 読み出しの失敗。中身（DBのエラー文など）は返さずログにだけ残す */
export function financeApiFailure(route: string, error: unknown): NextResponse {
    console.error(`[${route}] failed`, error)
    return NextResponse.json({ status: "error", reason: "Failed to load" }, { status: 500 })
}
