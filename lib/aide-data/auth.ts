import { createHash, timingSafeEqual } from "node:crypto"
import type { SharedTokenName } from "@/lib/shared-token"

/**
 * `/api/aide-data/*`（AIDEの汎用の読み取り道具が中継する口。Issue #1968）のサーバー間認証。
 * 設定が欠けていれば拒否する（開く方へは倒さない）。トークンの値はログに出さない。
 */

/** issue-deck の共有トークン名。AIDE の `AIDE_DATA_APPS` にも同じ名前を書く。 */
export const AIDE_DATA_TOKEN_NAME = "ASSET_MANAGER_AIDE_DATA_TOKEN"

export type TokenCheck = "ok" | "unauthorized" | "unavailable"

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest()
}

export async function checkBearerToken(
    authorization: string | null,
    loadToken: (name: SharedTokenName) => Promise<string | null>
): Promise<TokenCheck> {
    const presented = authorization?.match(/^Bearer\s+(\S+)\s*$/i)?.[1]
    // 認証の無い呼び出しで共有トークン API を叩かない
    if (!presented) return "unauthorized"

    const expected = await loadToken(AIDE_DATA_TOKEN_NAME)
    if (!expected) return "unavailable"

    return timingSafeEqual(digest(presented), digest(expected)) ? "ok" : "unauthorized"
}
