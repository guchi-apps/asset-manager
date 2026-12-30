import { NextRequest, NextResponse } from "next/server"

import { handleGetFurusato } from "@/lib/furusato/api"
import { createFurusatoApiDeps } from "@/lib/furusato/api-deps"

export const dynamic = "force-dynamic"

/**
 * AIDEからふるさと納税の残り枠・寄付一覧を読むための口（Issue #1877）。
 * 認証・対象ユーザーは `/api/subscriptions` と同じ（`ZAIM_SYNC_SECRET` のBearer・`ZAIM_SYNC_USER_EMAIL`）。
 * 計算は画面と同じ値を返す（AIDE側で税額を再計算しない）。
 */
export async function GET(request: NextRequest) {
    const result = await handleGetFurusato(
        request.nextUrl.searchParams.get("year"),
        createFurusatoApiDeps(request.headers.get("authorization"), "read", "GET /api/furusato")
    )
    return NextResponse.json(result.body, { status: result.status })
}
