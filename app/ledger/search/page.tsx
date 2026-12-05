import { getLedgerSearchData } from "@/app/actions/ledger"
import { SearchContent } from "@/components/ledger/search-content"
import { parseSearchFilters, searchQueryString } from "@/lib/ledger-search"

export const dynamic = "force-dynamic"

/**
 * 取引明細の検索（Issue #1755）。条件はURLが正で、全期間から探す。
 * `?q=` キーワード、`?from=`・`?to=` 日付、`?min=`・`?max=` 金額、`?account=3,5,none` 支払い方法、
 * `?category=<id>|none`、`?kind=expense,income,transfer,other`、`?limit=` 表示件数。
 */
export default async function LedgerSearchPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
    const params = await searchParams
    const data = await getLedgerSearchData(params)
    if (!data) return null
    const filters = parseSearchFilters(params)
    // 条件が変わったら入力欄を作り直す（戻る操作でも表示と条件がずれないように）
    return <SearchContent key={searchQueryString(filters)} data={data} filters={filters} />
}
