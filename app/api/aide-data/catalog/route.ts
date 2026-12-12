import { handleCatalog } from "@/lib/aide-data/handlers"
import { getSharedToken } from "@/lib/shared-token"

export const dynamic = "force-dynamic"

/** AIDE の汎用の読み取り道具が読む目録（Issue #1968）。認証は共有トークンのBearer */
export async function GET(request: Request) {
    return handleCatalog(request, { loadToken: getSharedToken })
}
