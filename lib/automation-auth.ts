import { timingSafeEqual } from "node:crypto"
import { getSharedToken, type SharedTokenName } from "./shared-token"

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
export const SCOPED_AUTOMATION_TOKENS: ReadonlyArray<{ name: SharedTokenName; scopes: readonly AutomationScope[] }> = [
    { name: "ASSET_MANAGER_AIDE_READ_SECRET", scopes: ["read"] },
    { name: "ASSET_MANAGER_AIDE_WRITE_SECRET", scopes: ["write", "receipt-import"] },
    { name: "ASSET_MANAGER_CAR_CARE_IMPORT_SECRET", scopes: ["receipt-import"] },
]

/**
 * 口ごとの判定。ルートはこちらを使い、`scope` に自分の操作を渡す。
 *
 * 通るのは操作を許可した共有トークンだけ。例外はローカルの開発サーバー（`NODE_ENV=development`）で、
 * 環境変数 `AUTOMATION_DEV_SECRET` の値を全操作で受け付ける。本番ビルドでは読まない。
 */
export async function isAutomationAuthorizedShared(
    authorizationHeader: string | null,
    scope: AutomationScope
): Promise<boolean> {
    if (!authorizationHeader?.startsWith("Bearer ")) return false

    if (
        process.env.NODE_ENV === "development" &&
        isAutomationAuthorized(authorizationHeader, process.env.AUTOMATION_DEV_SECRET)
    ) {
        return true
    }

    for (const token of SCOPED_AUTOMATION_TOKENS) {
        if (!token.scopes.includes(scope)) continue
        const secret = (await getSharedToken(token.name)) ?? undefined
        if (isAutomationAuthorized(authorizationHeader, secret)) return true
    }
    return false
}
