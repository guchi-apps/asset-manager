import type { SharedTokenName } from "@/lib/shared-token"
import { checkBearerToken } from "@/lib/aide-data/auth"
import { CATALOG } from "@/lib/aide-data/catalog"
import { parseQuery, runQuery, type AideData } from "@/lib/aide-data/query"

/**
 * 目録と取得の応答。DB とトークン取得は引数で受け取り、route.ts が本物を渡す
 * （テストが Prisma を読み込まずに済むようにする）。
 */
export type AideDataDeps = {
    loadToken: (name: SharedTokenName) => Promise<string | null>
    /** 対象の利用者がいなければ null */
    loadData: () => Promise<AideData | null>
}

function json(body: unknown, status = 200): Response {
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

async function reject(request: Request, deps: Pick<AideDataDeps, "loadToken">): Promise<Response | null> {
    const check = await checkBearerToken(request.headers.get("authorization"), deps.loadToken)
    if (check === "ok") return null
    return check === "unauthorized" ? json({ error: "認証が必要です" }, 401) : json({ error: "認証の設定が未完了です" }, 503)
}

export async function handleCatalog(request: Request, deps: Pick<AideDataDeps, "loadToken">): Promise<Response> {
    return (await reject(request, deps)) ?? json(CATALOG)
}

export async function handleQuery(request: Request, deps: AideDataDeps): Promise<Response> {
    const rejected = await reject(request, deps)
    if (rejected) return rejected

    const body: unknown = await request.json().catch(() => null)
    const parsed = parseQuery(body)
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status)

    try {
        const data = await deps.loadData()
        if (!data) return json({ error: "対象の利用者の設定が未完了です" }, 503)
        return json(await runQuery(data, parsed.request))
    } catch (error) {
        // 中身（DBのエラー文など）は返さずログにだけ残す
        console.error(`[/api/aide-data/query] ${parsed.request.source} failed`, error)
        return json({ error: "読み出しに失敗しました" }, 500)
    }
}
