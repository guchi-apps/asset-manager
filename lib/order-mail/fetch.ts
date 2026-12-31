/** AIDEから、Amazon・楽天市場の注文確認メールを読む（Issue #2200。AIDE側は guchi-apps/aide#1213）。 */
import { getSharedToken } from "@/lib/shared-token"
import { DEFAULT_AIDE_BASE_URL } from "@/lib/zaim-aide"
import type { OrderMailMessage } from "@/lib/order-mail/parse"

export const AIDE_ORDER_MAIL_PATH = "/api/mail/orders"
/** 注文確認メールだけを読める専用の鍵。全メールを扱える `AIDE_MAIL_API_TOKEN` は使わない */
export const AIDE_ORDER_MAIL_TOKEN_NAME = "AIDE_ORDER_MAIL_TOKEN"
/** 本文まで読んで返すため、明細のキャッシュを読む口より長く待つ */
const TIMEOUT_MS = 60_000

export type OrderMailFetchResult =
    | { status: "ok"; messages: OrderMailMessage[]; partial: boolean }
    /** 鍵か口がまだ無い。失敗ではないので通知しない */
    | { status: "unavailable"; reason: string }

/** 応答を読む。形の崩れたメールは落とし、欠けがあったものとして `partial` を立てる */
export function parseOrderMailResponse(payload: unknown): { messages: OrderMailMessage[]; partial: boolean } {
    const body = payload as { ok?: unknown; partial?: unknown; messages?: unknown } | null
    if (!body || body.ok !== true || !Array.isArray(body.messages)) throw new Error("AIDEの注文メールの応答を解釈できませんでした")
    const messages = body.messages.flatMap((raw: unknown): OrderMailMessage[] => {
        const row = raw as Record<string, unknown> | null
        if (!row || typeof row.id !== "string" || !row.id || typeof row.from !== "string" || typeof row.subject !== "string") return []
        if (typeof row.receivedAt !== "number" || !Number.isFinite(row.receivedAt)) return []
        return [
            {
                id: row.id,
                threadId: typeof row.threadId === "string" ? row.threadId : null,
                from: row.from,
                subject: row.subject,
                receivedAt: row.receivedAt,
                text: typeof row.text === "string" ? row.text : null,
            },
        ]
    })
    return { messages, partial: body.partial === true || messages.length !== body.messages.length }
}

/** `since`（JSTの日付）以降に届いた注文確認メールを読む。読めなければ例外 */
export async function fetchOrderMails(since: string): Promise<OrderMailFetchResult> {
    const token = await getSharedToken(AIDE_ORDER_MAIL_TOKEN_NAME)
    if (!token) return { status: "unavailable", reason: "共有トークンがありません" }
    const baseUrl = (process.env.AIDE_BASE_URL || DEFAULT_AIDE_BASE_URL).replace(/\/+$/, "")
    let response: Response
    try {
        response = await fetch(`${baseUrl}${AIDE_ORDER_MAIL_PATH}?since=${since}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(TIMEOUT_MS),
            cache: "no-store",
        })
    } catch {
        throw new Error("AIDEへ接続できませんでした")
    }
    if (response.status === 404 || response.status === 503) {
        return { status: "unavailable", reason: `AIDEの注文メールの口がまだ使えません（${response.status}）` }
    }
    if (!response.ok) throw new Error(`AIDEが${response.status}を返しました`)
    let payload: unknown
    try {
        payload = await response.json()
    } catch {
        throw new Error("AIDEの注文メールの応答を解釈できませんでした")
    }
    return { status: "ok", ...parseOrderMailResponse(payload) }
}
