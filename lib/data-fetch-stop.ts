/**
 * 同じ停止で通知を繰り返さないための判定（Issue #2192）。
 *
 * Zaimの巡回が止まると、定期実行（1日2回とデプロイ直後）が同じ理由で失敗し続ける。直前の実行と
 * 同じ理由なら通知を省く。失敗の記録と終了コードは今までどおりなので、画面からは追える。
 */
import { prisma } from "@/lib/prisma"
import type { DataFetchJobKey } from "@/lib/data-fetch-view"

/**
 * 直前の実行の理由（`DataFetchRun.message`）。今回の記録を残す**前**に読み、今回の理由と同じなら通知しない。
 * 手動の取り込みの失敗は定期実行と文言が違うので飛ばす。手動で成功した実行は復旧とみなす。
 */
export async function loadPreviousRunMessage(userId: string, job: DataFetchJobKey): Promise<string | null> {
    const previous = await prisma.dataFetchRun.findFirst({
        where: {
            userId,
            job,
            OR: [{ trigger: { not: "MANUAL" } }, { status: { in: ["SUCCESS", "PARTIAL"] } }],
        },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: { message: true },
    })
    return previous?.message ?? null
}
