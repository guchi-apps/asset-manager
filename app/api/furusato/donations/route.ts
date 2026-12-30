import { NextRequest, NextResponse } from "next/server"

import { handleCreateDonation } from "@/lib/furusato/api"
import { createFurusatoApiDeps } from "@/lib/furusato/api-deps"

export const dynamic = "force-dynamic"

/** AIDEからふるさと納税の寄付を登録するための口（Issue #1877）。本文は画面の登録フォームと同じ項目 */
export async function POST(request: NextRequest) {
    const result = await handleCreateDonation(
        () => request.json(),
        createFurusatoApiDeps(request.headers.get("authorization"), "write", "POST /api/furusato/donations")
    )
    return NextResponse.json(result.body, { status: result.status })
}
