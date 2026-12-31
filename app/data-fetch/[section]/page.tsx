import { notFound, redirect } from "next/navigation"

import { getDataFetchPageData } from "@/app/actions/data-fetch"
import { DataFetchSectionContent } from "@/components/data-fetch/section-content"
import { DATA_FETCH_SECTIONS, type DataFetchSection } from "@/components/data-fetch/sections"

export const dynamic = "force-dynamic"

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
    const { section } = await params
    if (section === "valuations") redirect("/data-fetch/accounts")
    if (!Object.hasOwn(DATA_FETCH_SECTIONS, section)) notFound()

    return <DataFetchSectionContent section={section as DataFetchSection} data={await getDataFetchPageData(section === "accounts")} />
}
