/**
 * `/api/aide-data/query` のDB読み出し（Issue #1968）。読み取りだけで、固定の分類の作成もしない。
 * 対象の利用者は `/api/finance/*` と同じ `ZAIM_SYNC_USER_EMAIL` の1人（呼び出し側はセッションを持たない）。
 */
import type { AideData } from "@/lib/aide-data/query"
import { loadFinanceAccounts } from "@/lib/finance-summary-service"
import { arrangeFixedTagGroups } from "@/lib/fixed-tag-groups"
import { prisma } from "@/lib/prisma"
import { loadFinancialSnapshot } from "@/lib/user-financial-snapshot"
import { findZaimSyncUser } from "@/lib/zaim-sync"

/** 指数1件あたりに読む記録の数。30日前との比較に足りる分 */
const INDEX_VALUES_TAKE = 60

/** 同じ問い合わせの中で2度読まないようにする */
function once<T>(load: () => Promise<T>): () => Promise<T> {
    let pending: Promise<T> | undefined
    return () => (pending ??= load())
}

export async function loadAideData(): Promise<AideData | null> {
    const user = await findZaimSyncUser()
    if (!user) return null
    const userId = user.id

    return {
        snapshot: once(() => loadFinancialSnapshot(userId)),
        accounts: once(() => loadFinanceAccounts(userId)),
        tagGroups: once(async () =>
            arrangeFixedTagGroups(
                await prisma.tagGroup.findMany({
                    where: { userId, key: { not: null } },
                    select: {
                        id: true,
                        key: true,
                        options: { select: { id: true, name: true }, orderBy: { order: "asc" } },
                    },
                })
            )
        ),
        targets: once(() =>
            prisma.allocationTarget.findMany({
                where: { userId },
                select: { categoryId: true, tagGroupId: true, tagOptionId: true, ratio: true, excluded: true },
            })
        ),
        deposits: once(async () => {
            const [rules, months] = await Promise.all([
                prisma.recurringDeposit.findMany({
                    where: { userId },
                    select: { categoryId: true, amount: true, expectedDay: true, enabled: true },
                    orderBy: { id: "asc" },
                }),
                prisma.recurringDepositMonth.findMany({
                    where: { userId },
                    select: { categoryId: true, month: true, status: true },
                    orderBy: { month: "desc" },
                }),
            ])
            return { rules, months }
        }),
        indices: once(() =>
            prisma.index.findMany({
                where: { userId, hidden: false },
                select: {
                    name: true,
                    symbol: true,
                    values: {
                        select: { value: true, recordedAt: true },
                        orderBy: { recordedAt: "desc" },
                        take: INDEX_VALUES_TAKE,
                    },
                },
                orderBy: [{ order: "asc" }, { id: "asc" }],
            })
        ),
    }
}
