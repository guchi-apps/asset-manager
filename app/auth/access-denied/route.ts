import { NextResponse, type NextRequest } from "next/server"

import { endLocalSession } from "@/lib/account-link-session"
import { resolveOrigin } from "@/lib/request-origin"
import { createClient } from "@/lib/supabase/server"

// StatusHubの共通アクセス設定で取り消された利用者のセッションを、このアプリの分だけ破棄して
// ログイン画面へ戻す（Issue #1937）。middleware が判定で拒否したときに送ってくる。
// セッションを残すと middleware が /login を / へ送り返す往復になるため、必ずここで破棄する。
// 他アプリのセッションは失効させない（lib/sign-out.ts の local スコープ）。
export async function GET(request: NextRequest) {
    const origin = resolveOrigin(request.headers, request.url)
    const supabase = await createClient()
    await endLocalSession(supabase)
    return NextResponse.redirect(`${origin}/login?error=account_link`)
}
