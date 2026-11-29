import { Skeleton } from "@/components/ui/skeleton"
import { PageLoadingShell } from "@/components/loading/page-skeleton"

/** 資産の推移（グラフ → 選んだ月の6区分） */
export default function Loading() {
    return (
        <PageLoadingShell>
            <Skeleton className="h-80" />
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
                {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-24" />
                ))}
            </div>
        </PageLoadingShell>
    )
}
