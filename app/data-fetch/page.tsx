import { redirect } from "next/navigation"

import { getDataFetchPageData } from "@/app/actions/data-fetch"
import { DataFetchContent } from "@/components/data-fetch/data-fetch-content"
import { LEGACY_OPEN_SECTIONS } from "@/components/data-fetch/sections"

// 取得元（AIDE）の最新の中身を毎回読むため、キャッシュさせない。
export const dynamic = "force-dynamic"

/** 以前の `?open=zaim-sync` のような導線は、同じ内容の別画面へ送る（#2171） */
export default async function Page({ searchParams }: { searchParams: Promise<{ open?: string }> }) {
    const { open } = await searchParams
    const section = open ? LEGACY_OPEN_SECTIONS[open] : undefined
    if (section) redirect(`/data-fetch/${section}`)

    return <DataFetchContent data={await getDataFetchPageData()} />
}
