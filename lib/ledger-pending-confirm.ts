import type { Prisma } from "@prisma/client"

/**
 * 明細を取らなくした口座の反映待ちを確定にする（#2208）。明細が届かないので、残すと反映待ちのままになる。
 * 口座未定の反映待ち（「あとで決める」）はどの口座のものか決まっていないので触らない。画面は件数を示して確認してから呼ぶ
 */
export async function confirmPendingEntries(db: Prisma.TransactionClient, userId: string, accountId: number): Promise<void> {
    await db.ledgerEntry.updateMany({
        where: { userId, status: "PENDING_STATEMENT", OR: [{ fromAccountId: accountId }, { toAccountId: accountId }] },
        data: { status: "CONFIRMED" },
    })
}
