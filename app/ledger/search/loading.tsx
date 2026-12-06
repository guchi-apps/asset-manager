import { Skeleton } from "@/components/ui/skeleton"
import { EntryListSkeleton, PageLoadingShell } from "@/components/loading/page-skeleton"

/** 明細の検索（条件 → 結果） */
export default function Loading() {
    return (
        <PageLoadingShell>
            <Skeleton className="h-9 w-full md:h-64" />
            <EntryListSkeleton />
        </PageLoadingShell>
    )
}
