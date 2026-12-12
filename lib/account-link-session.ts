import type { User } from "@supabase/supabase-js"
import { cookies } from "next/headers"

import { toAccessSubject, decideAccess, isAccessUnavailable } from "@/lib/access/client"
import { resolveAccountLink, type AccountLinkResult } from "@/lib/account-link"
import { createPrismaAccountLinkStore } from "@/lib/account-link-store"
import { signOutLocal, type SignOutClient } from "@/lib/sign-out"

/**
 * ログイン済みのSupabaseユーザーをUserへ対応付ける（コールバックと/auth/account-linkの共通処理）。
 * ログには段階と結果だけを出し、メール・ID・トークンは出さない。
 */
export async function linkAuthenticatedUser(user: User): Promise<AccountLinkResult> {
    // StatusHubで許可されていなければ、Userの作成・付け替えには進まない（Issue #1937）
    const access = await decideAccess(toAccessSubject(user))
    if (!access.allowed) {
        const rejected: AccountLinkResult = {
            kind: "rejected",
            reason: isAccessUnavailable(access) ? "unavailable" : "access_denied",
        }
        console.warn(`[auth] Userへ紐付けませんでした: reason=${rejected.reason} (${access.reason ?? "denied"})`)
        return rejected
    }
    const result = await resolveAccountLink(createPrismaAccountLinkStore(), user, { allowCreate: true })
    if (result.kind === "created") {
        console.info("[auth] StatusHubで許可された利用者のUserを作成しました")
    } else if (result.kind === "relinked") {
        console.info(
            `[auth] 既存のUserを現在のSupabaseユーザーへ紐付けました（以前のID: ${result.replacedPreviousId ? "あり" : "なし"}）`
        )
    } else if (result.kind === "rejected") {
        console.warn(`[auth] Userへ紐付けませんでした: reason=${result.reason}`)
    }
    return result
}

/**
 * このアプリのセッションだけを破棄する（他アプリのセッションは残す。lib/sign-out.ts）。
 * Supabaseへ通信できずsignOutが失敗しても、Cookieは必ず消して/loginからやり直せるようにする。
 */
export async function endLocalSession(supabase: SignOutClient): Promise<void> {
    try {
        await signOutLocal(supabase)
    } catch (error) {
        console.warn("[auth] signOut(local)に失敗しました。Cookieだけ削除します", error instanceof Error ? error.name : "")
    }
    const cookieStore = await cookies()
    for (const cookie of cookieStore.getAll()) {
        if (cookie.name.startsWith("sb-")) cookieStore.delete(cookie.name)
    }
}
