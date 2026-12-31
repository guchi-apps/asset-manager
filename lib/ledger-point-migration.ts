/**
 * Zaimのポイント・マイルを、家計簿のポイントの口座へ移す（Issue #2195）。
 *
 * 移した口座は手入力（明細・残高とも「取らない」）で始まり、残高・表示名・色・非表示・並びを引き継ぐ。
 * 移したことは `LedgerPointSetting.accountId` に残し、以後Zaimの値は出さない（同じポイントを二重に出さないため）。
 * 有効期限の内訳は引き継がない。MEの応答に無く、手入力では実際の内訳とずれていくため、口座では期限を扱わない。
 */
import { prisma } from "@/lib/prisma"
import { loadExternalBalances } from "@/lib/ledger-external-balance-service"
import { accountPointKey, DEFAULT_ZAIM_POINT_COLOR, mileagePointsKey, movePointOrder, resolvePointUnit, uniquePointAccountName, zaimPointKey } from "@/lib/ledger-points"
import { NO_PROVIDER } from "@/lib/ledger-sources/mapping"
import { getCalendarDayKey } from "@/lib/valuation-day"

export interface PointMigrationItem {
    /** Zaimでのポイント名 */
    name: string
    /** 移す先の口座。null は新しい口座を作る。既にある口座へ移すときは、その口座の残高・名前・色を変えない */
    accountId: number | null
}

/** 移した件数を返す。残高は画面から受け取らず、口座タブに出しているのと同じ値を読み直して使う */
export async function migrateZaimPoints(userId: string, items: readonly PointMigrationItem[]): Promise<number> {
    if (items.length === 0) throw new Error("移すポイントを選んでください")
    const { points } = await loadExternalBalances(userId, { includePoints: true })
    const byName = new Map(points.map((p) => [p.name, p]))
    const today = getCalendarDayKey(new Date())

    return prisma.$transaction(async (tx) => {
        // 二度押しで同じポイントから口座を2つ作らないよう、利用者ごとに1つずつ進める
        await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`
        const [accounts, settings, orderRows] = await Promise.all([
            tx.ledgerAccount.findMany({
                where: { userId },
                orderBy: [{ order: "asc" }, { id: "asc" }],
                select: { id: true, name: true, kind: true, hidden: true, mileageEnabled: true, order: true },
            }),
            tx.ledgerPointSetting.findMany({ where: { userId } }),
            tx.ledgerPointOrder.findMany({ where: { userId }, orderBy: { position: "asc" }, select: { itemKey: true } }),
        ])
        const settingByKey = new Map(settings.map((s) => [s.itemKey, s]))
        const names = new Set(accounts.map((a) => a.name))
        const moved = new Map<string, string>()
        let order = accounts.reduce((max, a) => Math.max(max, a.order), -1) + 1

        for (const item of items) {
            const itemKey: string = zaimPointKey(item.name)
            const setting = settingByKey.get(itemKey)
            if (moved.has(itemKey) || (setting && setting.accountId !== null)) continue
            const point = byName.get(item.name)
            if (!point) throw new Error(`「${item.name}」が見つかりません。画面を開き直してください`)

            let accountId = item.accountId
            if (accountId === null) {
                const name = uniquePointAccountName(item.name, names)
                names.add(name)
                const created = await tx.ledgerAccount.create({
                    data: {
                        userId,
                        name,
                        shortName: setting?.displayName ?? null,
                        color: setting?.color ?? DEFAULT_ZAIM_POINT_COLOR,
                        hidden: setting?.hidden ?? false,
                        kind: "POINT",
                        pointUnit: resolvePointUnit(point) === "mile" ? "mile" : null,
                        hasStatementFeed: false,
                        importProvider: NO_PROVIDER,
                        balanceProvider: NO_PROVIDER,
                        openingBalance: Math.round(point.amount),
                        openingDate: today,
                        order: order++,
                    },
                })
                accountId = created.id
            } else if (!accounts.some((a) => a.id === accountId && a.kind === "POINT")) {
                throw new Error("移す先には、種類が「ポイント」の口座を選んでください")
            }
            await tx.ledgerPointSetting.upsert({
                where: { userId_itemKey: { userId, itemKey } },
                create: { userId, itemKey, lastSeenAmount: Math.round(point.amount), accountId },
                update: { accountId },
            })
            moved.set(itemKey, accountPointKey(accountId))
        }
        if (moved.size === 0) return 0

        // 口座タブと同じ、Zaimのポイント → ETCマイレージ → ポイントの口座 の順を元にする
        const shown = accounts.filter((a) => !a.hidden)
        const currentItems = [
            ...points.map((p) => zaimPointKey(p.name)),
            ...shown.filter((a) => a.mileageEnabled).flatMap((a) => [accountPointKey(a.id), mileagePointsKey(a.id)]),
            ...shown.filter((a) => a.kind === "POINT").map((a) => accountPointKey(a.id)),
        ]
        const next = movePointOrder(currentItems, orderRows.map((r) => r.itemKey), moved)
        await tx.ledgerPointOrder.deleteMany({ where: { userId } })
        await tx.ledgerPointOrder.createMany({ data: next.map((itemKey, position) => ({ userId, itemKey, position })) })
        return moved.size
    })
}
