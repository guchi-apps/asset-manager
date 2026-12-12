import { NextResponse, type NextRequest } from "next/server"

import { endLocalSession, linkAuthenticatedUser } from "@/lib/account-link-session"
import { isAuthUnreachable } from "@/lib/auth-errors"
import { resolveOrigin } from "@/lib/request-origin"
import { createClient } from "@/lib/supabase/server"

// Supabaseのセッションは有効なのにUserが見つからないとき、app/layout.tsx からここへ来る（Issue #641）。
// 修正前のコールバックでログインした（＝旧IDのまま紐付かなかった）セッションも、ログインし直さずに
// 同じ判定で復旧する。紐付けられなければこのアプリのセッションを破棄して/loginへ戻すため、
// /login ⇄ / の往復にはならない。
export async function GET(request: NextRequest) {
    const origin = resolveOrigin(request.headers, request.url)
    const supabase = await createClient()
    const {
        data: { user },
        error,
    } = await supabase.auth.getUser()

    if (!user) {
        if (isAuthUnreachable(error)) {
            return NextResponse.redirect(`${origin}/login?error=unreachable`)
        }
        return NextResponse.redirect(`${origin}/login`)
    }

    try {
        const result = await linkAuthenticatedUser(user)
        if (result.kind === "rejected" && result.reason === "unavailable") {
            // StatusHubの一時障害。middlewareと同じく503で止め、セッションは破棄しない
            return new NextResponse("ログイン状態を確認できませんでした。通信状況を確認して、もう一度お試しください。", {
                status: 503,
                headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "30", "cache-control": "no-store" },
            })
        }
        if (result.kind === "rejected") {
            await endLocalSession(supabase)
            return NextResponse.redirect(`${origin}/login?error=account_link`)
        }
    } catch (linkError) {
        console.error("[auth/account-link] Userの保存に失敗しました", linkError)
        await endLocalSession(supabase)
        return NextResponse.redirect(`${origin}/login?error=save_failed`)
    }

    return NextResponse.redirect(`${origin}/`)
}
