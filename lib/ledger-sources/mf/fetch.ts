/**
 * AIDE からマネーフォワード MEの明細を読み、家計簿へ反映する（Issue #2130）。
 * 定期実行（`scripts/ledger-sync.ts`）と、画面の「今すぐ取り込む」の両方から、Zaimの取り込みのあとに呼ぶ。
 */
import type { DataFetchTriggerKey } from "@/lib/data-fetch-view"
import { earliestMfSwitchDate } from "@/lib/ledger-sources/routing"
import { MF_PROVIDER } from "@/lib/ledger-sources/mapping"
import { parseMfTransactions } from "@/lib/ledger-sources/mf/adapter"
import { recordLedgerSyncFailure, syncSourceSnapshot, type LedgerSyncResult } from "@/lib/ledger-sources/sync-service"
import { prisma } from "@/lib/prisma"
import { describeZaimAideError, requestAideJson, ZaimAideError } from "@/lib/zaim-aide"

export const AIDE_MF_TRANSACTIONS_PATH = "/api/money/mf/transactions"

/** MEを取り込み元にした口座が無ければ、AIDEを読まず記録も残さず null */
export async function syncMfLedger(
    userId: string,
    options: { trigger?: DataFetchTriggerKey; now?: Date } = {}
): Promise<LedgerSyncResult | null> {
    const accounts = await prisma.ledgerAccount.findMany({
        where: { userId, importProvider: MF_PROVIDER },
        select: { id: true, importProvider: true, importSwitchDate: true },
    })
    if (earliestMfSwitchDate(accounts) === null) return null
    const now = options.now ?? new Date()
    let payload: unknown
    try {
        payload = await requestAideJson(AIDE_MF_TRANSACTIONS_PATH)
    } catch (error) {
        const reason = error instanceof ZaimAideError ? describeZaimAideError(error.reason) : error instanceof Error ? error.message : String(error)
        return recordLedgerSyncFailure(userId, `AIDEからMEの明細を読めませんでした: ${reason}`, { now, trigger: options.trigger, provider: MF_PROVIDER })
    }
    return syncSourceSnapshot(userId, parseMfTransactions(payload, now), { now, trigger: options.trigger })
}
