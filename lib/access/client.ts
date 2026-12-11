import {
    DENY,
    createAccessClient,
    parseAccessResponse,
    type AccessDecision,
    type AccessFetcher,
    type AccessSubject,
} from "@/lib/access/decision"
import { verifiedProviderEmail, type AccountLinkAuthUser } from "@/lib/account-link"
import { forgetSharedToken, getSharedTokenOrEnv } from "@/lib/shared-token"

const TIMEOUT_MS = 5_000

/** 管理画面「アプリ」でトークンを発行すると、issue-deck の共有トークンへこの名前で書き込まれる。 */
const TOKEN_NAME = "ASSET_MANAGER_ACCESS_APP_TOKEN"
/** StatusHub の本番オリジン。`ACCESS_API_URL` は開発などで別の宛先へ向けるときだけ使う。 */
const DEFAULT_ACCESS_API_URL = "https://admin.gucchii.com"

/**
 * StatusHub の判定API（docs/access-control.md）を呼ぶ。
 * トークンが取れなければ通信せず失敗として扱う＝一度も判定できないので全員拒否になる
 * （未設定が「誰でも通す」に化けない）。
 * 再発行で古いトークンは即失効するため、401 ならキャッシュを捨てて読み直し、1 回だけ再試行する。
 * トークンの値はログへ出さない。
 */
async function post(baseUrl: string, token: string, body: Parameters<AccessFetcher>[0]): Promise<Response> {
    return fetch(`${baseUrl.replace(/\/+$/, "")}/api/access/v1/decision`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
    })
}

// 開発では ACCESS_APP_TOKEN で代替できる（issue-deck の共有トークンを引けない環境向け）。
const readToken = () => getSharedTokenOrEnv(TOKEN_NAME, process.env.ACCESS_APP_TOKEN?.trim())

const fetcher: AccessFetcher = async (body) => {
    const baseUrl = process.env.ACCESS_API_URL || DEFAULT_ACCESS_API_URL
    const token = await readToken()
    if (!token) throw new Error(`${TOKEN_NAME} が未設定`)

    let response = await post(baseUrl, token, body)
    if (response.status === 401) {
        forgetSharedToken(TOKEN_NAME)
        const renewed = await readToken()
        if (renewed && renewed !== token) response = await post(baseUrl, renewed, body)
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return parseAccessResponse(await response.json(), body.subject !== undefined)
}

// 開発サーバーの再読み込みや、middleware と server の別バンドルで状態が分かれないよう globalThis に置く。
const globalForAccess = globalThis as unknown as {
    __assetManagerAccess?: ReturnType<typeof createAccessClient>
}

function client() {
    globalForAccess.__assetManagerAccess ??= createAccessClient(fetcher, undefined, Date.now, (error) => {
        console.error("[access] アクセス判定の取得に失敗:", error instanceof Error ? error.message : "unknown error")
    })
    return globalForAccess.__assetManagerAccess
}

/**
 * Supabase が検証したユーザーから、判定 API へ送る主体を作る。
 * メールの確認済みは、プロバイダ（Google）の identities から決める（本人が書き換えられる
 * user_metadata は使わない。lib/account-link.ts の verifiedProviderEmail）。
 */
export function toAccessSubject(user: AccountLinkAuthUser): AccessSubject {
    const verified = verifiedProviderEmail(user)
    return { sub: user.id, email: verified ?? user.email ?? "", emailVerified: verified !== null }
}

export async function decideAccess(subject: AccessSubject): Promise<AccessDecision> {
    return client().decide(subject)
}

/** 判定を取得できず（stale切れ・未判定を含む）拒否した場合。明示的な拒否（許可なし・取り消し）とは区別する。 */
export function isAccessUnavailable(decision: AccessDecision): boolean {
    return !decision.allowed && decision.reason === DENY.reason
}

export async function isUserAllowed(user: AccountLinkAuthUser | null | undefined): Promise<boolean> {
    if (!user) return false
    return (await decideAccess(toAccessSubject(user))).allowed
}

export async function sendAccessHeartbeat(): Promise<boolean> {
    return client().heartbeat()
}
