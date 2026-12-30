import { timingSafeEqual } from "node:crypto"
import { getSharedToken, getSharedTokenOrEnv } from "./shared-token"

/**
 * cron・AIDEなどから呼ぶ自動実行用APIの `Authorization: Bearer` を検証する（Issue #578・#2151）。
 * これらの口は `lib/public-paths.ts` でセッション検証を外しているため、守りはこの判定だけになる。
 * `lib/ops-api-auth.ts` と同じく定数時間で比較する。
 *
 * `secret` が未設定・空のときは、ヘッダーが何であっても拒否する（空文字同士の一致を通さない）。
 */
export function isAutomationAuthorized(
    authorizationHeader: string | null,
    secret: string | undefined
): boolean {
    if (!secret) return false

    const prefix = "Bearer "
    if (!authorizationHeader || !authorizationHeader.startsWith(prefix)) return false

    const given = Buffer.from(authorizationHeader.slice(prefix.length))
    const expected = Buffer.from(secret)
    // timingSafeEqual は長さが違うと例外を投げるため、先に長さで弾く
    if (given.length !== expected.length) return false
    return timingSafeEqual(given, expected)
}

/** 口が求める操作。`receipt-import` はレシートの取り込みだけを指す。 */
export type AutomationScope = "read" | "write" | "receipt-import"

/**
 * 利用元・操作ごとの共有トークン（issue-deck）と、それぞれで通る操作。
 * 共有トークンだけを正にし、環境変数へは倒さない。
 */
export const SCOPED_AUTOMATION_TOKENS: ReadonlyArray<{ name: string; scopes: readonly AutomationScope[] }> = [
    { name: "ASSET_MANAGER_AIDE_READ_SECRET", scopes: ["read"] },
    { name: "ASSET_MANAGER_AIDE_WRITE_SECRET", scopes: ["write", "receipt-import"] },
    { name: "ASSET_MANAGER_CAR_CARE_IMPORT_SECRET", scopes: ["receipt-import"] },
]

/**
 * 口ごとの判定。ルートはこちらを使い、`scope` に自分の操作を、`route` にログ用の名前を渡す。
 *
 * 呼び出し元の切り替えが済むまでは、従来の `ASSET_MANAGER_ZAIM_SYNC_SECRET`（取れなければ
 * 環境変数 `ZAIM_SYNC_SECRET`）も全操作で受け付ける。従来の値で通ったときはログへ残すので、
 * これが出なくなったことを確かめてから受け付けを止める。
 */
export async function isAutomationAuthorizedShared(
    authorizationHeader: string | null,
    scope: AutomationScope,
    route: string
): Promise<boolean> {
    if (!authorizationHeader?.startsWith("Bearer ")) return false

    const legacy = await getSharedTokenOrEnv("ASSET_MANAGER_ZAIM_SYNC_SECRET", process.env.ZAIM_SYNC_SECRET)
    if (isAutomationAuthorized(authorizationHeader, legacy)) {
        console.warn(`[automation-auth] 従来の値で認証しました: ${route}`)
        return true
    }

    for (const token of SCOPED_AUTOMATION_TOKENS) {
        if (!token.scopes.includes(scope)) continue
        const secret = (await getSharedToken(token.name)) ?? undefined
        if (isAutomationAuthorized(authorizationHeader, secret)) return true
    }
    return false
}
