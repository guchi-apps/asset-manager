import { Skeleton } from "@/components/ui/skeleton"
import { PageLoadingShell } from "@/components/loading/page-skeleton"

/** ライフプラン（要約 → グラフ・表 ＋ 前提・計画） */
export default function Loading() {
    return (
        <PageLoadingShell>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-3">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
            </div>
            <Skeleton className="h-72" />
            <Skeleton className="h-64" />
        </PageLoadingShell>
    )
}
