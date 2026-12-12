import { handleQuery } from "@/lib/aide-data/handlers"
import { loadAideData } from "@/lib/aide-data/repository"
import { getSharedToken } from "@/lib/shared-token"

export const dynamic = "force-dynamic"

/** AIDE の汎用の読み取り道具が呼ぶ取得の口（Issue #1968）。認証は共有トークンのBearer */
export async function POST(request: Request) {
    return handleQuery(request, { loadToken: getSharedToken, loadData: loadAideData })
}
