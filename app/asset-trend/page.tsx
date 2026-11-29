import Link from "next/link"
import { ChevronLeft } from "lucide-react"
import { getAssetTrend } from "@/app/actions/asset-trend"
import { AssetTrendContent } from "@/components/dashboard/asset-trend-content"

export const dynamic = "force-dynamic"

/** ホームの資産の内訳（6区分）の月次推移（#1708） */
export default async function Page() {
    const points = await getAssetTrend()

    return (
        <div className="flex flex-col gap-2 px-1 py-2 md:px-2 md:py-4">
            <Link href="/" className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
                <ChevronLeft className="size-4" />
                ホームに戻る
            </Link>
            <AssetTrendContent points={points} />
        </div>
    )
}
