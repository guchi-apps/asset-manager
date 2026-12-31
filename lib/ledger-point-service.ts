/**
 * ポイントの自動計算を、DBの口座・取引から作る。算出は `lib/point-accrual.ts`。
 * 貯まる元の口座（PayPayなど）で払った、確定した支出だけを数える（反映待ちは含めない）。
 *
 * 取引の入力画面の「ポイント還元」欄で入れたポイント（`LedgerPointEarning`。#1583）も足す。
 * - 自動計算の口座では、その取引の自動計算をポイント数で上書きする
 * - 自動計算の無いポイント口座（Vポイントなど）では、支払い日に付与済みとして足す。照合待ち（MATCH_PENDING）の取引は数えない
 * - 明細が同期で入る口座（Zaim・MEと対応付け、明細の取得元が「取らない」でない）も選べる（#1971）が、同期で残高が動くので
 *   残高には数えない（二重計上を防ぐ。`isFeedSynced`・#2195）。同期を外した後も、外す前のぶんは数えない（#1977。`countedManualPoints`）
 */
import { Prisma } from "@prisma/client"
import { lockAccountForDelete, lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { MF_PROVIDER, NO_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { statementSourceAt, type AccountImportSetting } from "@/lib/ledger-sources/routing"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { prisma } from "@/lib/prisma"
import { paidByAccount } from "@/lib/ledger-payments"
import { computeManualPointAccrual, computePointAccrual, pointsFromRate, type PointAccrual, type PointAccrualSettings } from "@/lib/point-accrual"

export interface PointAccountRow {
    id: number
    kind: string
    openingDate: string | null
    pointSourceAccountId: number | null
    pointStartDate: string | null
    pointRateBp: number
    pointBaseLagDays: number
    pointBonusLagDays: number
}

export function pointSettingsOf(a: PointAccountRow): (PointAccrualSettings & { sourceId: number }) | null {
    if (a.kind !== "POINT" || a.pointSourceAccountId === null || !a.pointStartDate) return null
    return {
        sourceId: a.pointSourceAccountId,
        startDate: a.pointStartDate,
        rateBp: a.pointRateBp,
        baseLagDays: a.pointBaseLagDays,
        bonusLagDays: a.pointBonusLagDays,
    }
}

/**
 * 明細の同期で残高が動く口座か（#2195）。`providers` はその口座へ対応付けた取り込み元。
 * 明細を「取らない」口座は、対応が残っていても動かない。MEへ切り替えた口座は、Zaimの対応だけでも動くものとして扱う
 * （切り替え前に入れたポイントは、Zaimの明細で動いた残高に含まれているため）
 */
export function isFeedSynced(account: AccountImportSetting, providers: ReadonlySet<string>, today: string): boolean {
    const source = statementSourceAt(account, today)
    if (source === NO_PROVIDER) return false
    return providers.has(ZAIM_PROVIDER) || (source === MF_PROVIDER && providers.has(MF_PROVIDER))
}

type FeedSyncDb = Pick<Prisma.TransactionClient, "ledgerAccount" | "ledgerSourceAccountMapping">

/** 明細の同期で残高が動く口座の id。手入力のポイントを残高に足さない（`countsManualPoints`）。`ids` を渡せばその口座だけを見る */
export async function loadFeedSyncedAccountIds(userId: string, db: FeedSyncDb = prisma, ids?: readonly number[]): Promise<Set<number>> {
    const [accounts, mappings] = await Promise.all([
        db.ledgerAccount.findMany({
            where: { userId, ...(ids ? { id: { in: [...ids] } } : {}) },
            select: { id: true, importProvider: true, importSwitchDate: true },
        }),
        db.ledgerSourceAccountMapping.findMany({
            where: { userId, target: "ACCOUNT", accountId: ids ? { in: [...ids] } : { not: null } },
            select: { accountId: true, provider: true },
        }),
    ])
    const providers = new Map<number, Set<string>>()
    for (const m of mappings) {
        const id = m.accountId as number
        providers.set(id, (providers.get(id) ?? new Set()).add(m.provider))
    }
    const today = getCalendarDayKey(new Date())
    return new Set(accounts.filter((a) => isFeedSynced(a, providers.get(a.id) ?? new Set(), today)).map((a) => a.id))
}

/**
 * 口座の対応・明細の取得元を変える処理を包む（#1977・#2195）。変更で明細の同期から外れた口座には、外した時刻と、その時点の
 * ポイント（同期で動いた残高に含まれているぶん）を残す（`countedManualPoints`）。口座の行に排他ロックを取ってから読むので、
 * 同じ口座の対応を並行して外しても、残りの対応を互いに古い内容で数えない
 */
export async function keepPointBaseOnUnsync<T>(tx: Prisma.TransactionClient, userId: string, accountId: number | null, change: () => Promise<T>): Promise<T> {
    if (accountId === null) return change()
    await lockAccountForDelete(tx, userId, accountId)
    const before = await loadFeedSyncedAccountIds(userId, tx, [accountId])
    const result = await change()
    if (!before.has(accountId)) return result
    const after = await loadFeedSyncedAccountIds(userId, tx, [accountId])
    if (after.has(accountId)) return result
    await tx.ledgerAccount.updateMany({ where: { id: accountId, userId }, data: { pointZaimUnlinkedAt: new Date() } })
    await tx.$executeRaw`UPDATE LedgerPointEarning SET zaimCountedPoints = points WHERE userId = ${userId} AND accountId = ${accountId}`
    return result
}

/**
 * 取引の入力画面でポイントを入れられる口座か（#1583）。種類「ポイント」の口座ならどれでもよい。
 * 明細が同期で入る口座も選べる（#1971。入れたポイントは取引の記録として残し、残高には足さない。`countsManualPoints`）
 */
export function canEarnPoints(a: Pick<PointAccountRow, "kind">): boolean {
    return a.kind === "POINT"
}

/**
 * 取引の入力画面で入れたポイントを、自動計算の無い口座の残高（利用可能）に足すか（#1583）。
 * 明細の同期で残高が動く口座（`isFeedSynced`）には足さない（二重計上を防ぐ）。自動計算の口座は同期していても数える
 */
export function countsManualPoints(a: Pick<PointAccountRow, "id" | "kind" | "pointSourceAccountId">, feedSynced: ReadonlySet<number>): boolean {
    if (a.kind !== "POINT") return false
    return a.pointSourceAccountId !== null || !feedSynced.has(a.id)
}

/**
 * 手入力のポイント1件のうち、残高に足すポイント数（#1977）。Zaimとの対応を外した口座は、対応中の残高（Zaimの値）に含まれているぶん
 * （外した時点のポイント数 `zaimCountedPoints`）を引く。外した後に足した・直したぶんは、取引の作成時期や支払い日によらず数える
 * （減らした・行を消した場合は負になる）
 */
export function countedManualPoints(
    earning: { points: number; zaimCountedPoints: number },
    zaimUnlinkedAt: Date | null
): number {
    if (zaimUnlinkedAt === null) return earning.points
    return earning.points - earning.zaimCountedPoints
}

/** 取引で付いたとみなすポイント数。ポイントが付くのは支出だけ */
export function earnedPoints(kind: string, points: number): number {
    return kind === "EXPENSE" ? points : 0
}

/**
 * ポイントの行が消える取引について、Zaimの残高に含まれているぶん（基準値）を差し引く残高調整を作る内容（#1977）。
 * 対象はZaimとの対応を外した手入力の口座だけ。初期残高の基準日より前の明細には、ポイント情報はないものとする
 */
export function removedPointBaseAdjustments(
    userId: string,
    rows: readonly { accountId: number; zaimCountedPoints: number; entry: { date: string; status: string } }[],
    accounts: readonly { id: number; kind: string; pointSourceAccountId: number | null; openingDate: string | null; pointZaimUnlinkedAt: Date | null }[],
    feedSynced: ReadonlySet<number>
) {
    return rows.flatMap((row) => {
        const account = accounts.find((a) => a.id === row.accountId)
        if (!account || account.pointZaimUnlinkedAt === null || account.pointSourceAccountId !== null) return []
        if (!countsManualPoints(account, feedSynced)) return []
        if (row.zaimCountedPoints <= 0 || row.entry.status === "MATCH_PENDING") return []
        if (account.openingDate !== null && row.entry.date < account.openingDate) return []
        return [{
            userId,
            kind: "ADJUSTMENT" as const,
            status: "CONFIRMED" as const,
            date: row.entry.date,
            amount: row.zaimCountedPoints,
            fromAccountId: account.id,
            toAccountId: null,
            memo: "消したポイント（Zaimの残高に含まれていた分）の差し引き",
            origin: "BALANCE_EDIT" as const,
        }]
    })
}

/**
 * `entryIds` のポイントの行が消えるときに残す残高調整の内容を返す。`exceptAccountId` は一緒に削除する口座（調整を作らない）。
 * 取引を消すときは `writeRemovedPointBaseAdjustments` を使う。直接呼んでよいのは、返した調整の作成と `ledgerEntry.delete` を
 * 同じ配列の `$transaction` に入れる経路だけ（二重に走った後の側は `delete` が失敗して、調整の作成も巻き戻る）
 */
export async function loadRemovedPointBaseAdjustments(
    db: Pick<Prisma.TransactionClient, "ledgerPointEarning" | "ledgerAccount" | "ledgerSourceAccountMapping">,
    userId: string,
    entryIds: readonly number[],
    exceptAccountId?: number
) {
    if (entryIds.length === 0) return []
    const rows = await db.ledgerPointEarning.findMany({
        where: { userId, entryId: { in: [...entryIds] }, zaimCountedPoints: { gt: 0 } },
        select: { accountId: true, zaimCountedPoints: true, entry: { select: { date: true, status: true } } },
    })
    const targets = rows.filter((r) => r.accountId !== exceptAccountId)
    if (targets.length === 0) return []
    const ids = [...new Set(targets.map((r) => r.accountId))]
    const [accounts, synced] = await Promise.all([
        db.ledgerAccount.findMany({
            where: { userId, id: { in: ids } },
            select: { id: true, kind: true, pointSourceAccountId: true, openingDate: true, pointZaimUnlinkedAt: true },
        }),
        loadFeedSyncedAccountIds(userId, db, ids),
    ])
    return removedPointBaseAdjustments(userId, targets, accounts, synced)
}

const ENTRY_LOCK_CHUNK = 500

/**
 * `entryIds` のポイントの行を消すトランザクションで、行を消す前に呼び、基準値の分の残高調整を書く（#1987）。
 * 読む前に取引の行を排他ロックする。同じ取引を消す処理が並行しても、後の処理は先の削除が終わってから読むので、
 * 調整を二重に作らない。ロックを取らない読み取り（`loadRemovedPointBaseAdjustments`）より先に取ること
 */
export async function writeRemovedPointBaseAdjustments(
    tx: Prisma.TransactionClient,
    userId: string,
    entryIds: readonly number[],
    exceptAccountId?: number
): Promise<void> {
    const sorted = [...entryIds].sort((a, b) => a - b)
    for (let i = 0; i < sorted.length; i += ENTRY_LOCK_CHUNK) {
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id IN (${Prisma.join(sorted.slice(i, i + ENTRY_LOCK_CHUNK))}) ORDER BY id FOR UPDATE`
    }
    const adjustments = await loadRemovedPointBaseAdjustments(tx, userId, sorted, exceptAccountId)
    if (adjustments.length === 0) return
    await lockAccountsForWrite(tx, userId, adjustments.map((a) => a.fromAccountId))
    await tx.ledgerEntry.createMany({ data: adjustments })
}

/**
 * 利用者が消した手入力の行を、基準値（`zaimCountedPoints`）を残すために 0pt で持っている行か（#1977）。画面には出さない。
 * 自動計算の口座の 0pt は「ポイントなし」の上書きなので含めない
 */
export function isRemovedPointEarning(
    earning: { points: number; zaimCountedPoints: number },
    account: { pointSourceAccountId: number | null } | undefined
): boolean {
    return earning.points === 0 && earning.zaimCountedPoints > 0 && account?.pointSourceAccountId === null
}

/**
 * ポイント還元（#1583）の口座が、ポイントを入れられる口座（種類「ポイント」）かを確かめる。
 * 返すのは確かめた口座の行
 */
export async function assertPointEarningAccounts(
    tx: Pick<Prisma.TransactionClient, "ledgerAccount">,
    userId: string,
    earnings: readonly { accountId: number }[] | undefined
): Promise<{ id: number; pointSourceAccountId: number | null }[]> {
    if (!earnings || earnings.length === 0) return []
    const ids = earnings.map((e) => e.accountId)
    const rows = await tx.ledgerAccount.findMany({ where: { userId, id: { in: ids } }, select: { id: true, kind: true, pointSourceAccountId: true } })
    for (const id of ids) {
        const row = rows.find((r) => r.id === id)
        if (!row || !canEarnPoints(row)) throw new Error("ポイント還元には、種類が「ポイント」の口座を選んでください")
    }
    return rows
}

/**
 * レシートの登録で入れたポイントを取引へ書く（#1933）。取引の編集と違って全行は作り直さず、入れた口座の行だけを
 * 上書き・追加する（付け先の取引にすでにある、ほかの口座のポイントを消さない）。自動計算の口座に入れたら、
 * 二重に数えないよう取引の還元率の上書きを外す
 */
export async function savePointEarnings(
    tx: Prisma.TransactionClient,
    userId: string,
    entryId: number,
    earnings: readonly { accountId: number; points: number }[]
): Promise<void> {
    if (earnings.length === 0) return
    const accounts = await assertPointEarningAccounts(tx, userId, earnings)
    const existing = await tx.ledgerPointEarning.findMany({ where: { userId, entryId }, select: { id: true, accountId: true, order: true } })
    let order = existing.reduce((max, r) => Math.max(max, r.order + 1), 0)
    for (const e of earnings) {
        const row = existing.find((r) => r.accountId === e.accountId)
        if (row) await tx.ledgerPointEarning.update({ where: { id: row.id }, data: { points: e.points } })
        else await tx.ledgerPointEarning.create({ data: { userId, entryId, accountId: e.accountId, points: e.points, order: order++ } })
    }
    if (accounts.some((a) => a.pointSourceAccountId !== null)) {
        await tx.ledgerEntry.updateMany({ where: { id: entryId, userId }, data: { pointRateBp: null } })
    }
}

/**
 * ポイント口座ごとの、`asOf` 時点の利用可能・付与予定（自動計算＋手入力）。どちらも無い口座は含めない（取引は1回の読み込みでまとめて取る）
 */
export async function loadPointAccruals(userId: string, accounts: readonly PointAccountRow[], asOf: string): Promise<Map<number, PointAccrual>> {
    const result = new Map<number, PointAccrual>()
    const pointAccounts = accounts.filter((a) => a.kind === "POINT")
    if (pointAccounts.length === 0) return result
    const targets = pointAccounts.flatMap((a) => {
        const settings = pointSettingsOf(a)
        return settings ? [{ id: a.id, settings }] : []
    })
    const [rows, earnings, feedSynced, unlinked] = await Promise.all([
        loadSourceEntries(userId, targets, asOf),
        prisma.ledgerPointEarning.findMany({
            // 支出以外へ変えた取引の行も読む。ポイントは0として数え、基準値の差（減額）だけを残す
            where: { userId, accountId: { in: pointAccounts.map((a) => a.id) }, entry: { status: { not: "MATCH_PENDING" } } },
            select: { entryId: true, accountId: true, points: true, zaimCountedPoints: true, entry: { select: { date: true, kind: true } } },
        }),
        loadFeedSyncedAccountIds(userId),
        prisma.ledgerAccount.findMany({
            where: { userId, id: { in: pointAccounts.map((a) => a.id) }, pointZaimUnlinkedAt: { not: null } },
            select: { id: true, pointZaimUnlinkedAt: true },
        }),
    ])
    const unlinkedAt = new Map(unlinked.map((a) => [a.id, a.pointZaimUnlinkedAt]))
    for (const t of targets) {
        // この口座の上書き（取引 id → ポイント数）
        const overrides = new Map(earnings.filter((e) => e.accountId === t.id).map((e) => [e.entryId, e.points]))
        const entries = rows.map((e) => ({
            id: e.id,
            date: e.date,
            amount: paidByAccount(t.settings.sourceId, e),
            rateBp: e.pointRateBp,
            points: overrides.get(e.id) ?? null,
        }))
        result.set(t.id, computePointAccrual(entries.filter((e) => e.amount !== 0), t.settings, asOf))
    }
    for (const a of pointAccounts) {
        // 自動計算の口座の行は上の上書きとして使ったので、ここでは足さない。明細が同期で入る口座は同期の残高のまま
        if (pointSettingsOf(a) || !countsManualPoints(a, feedSynced)) continue
        const since = unlinkedAt.get(a.id) ?? null
        const own = earnings
            .filter((e) => e.accountId === a.id)
            .map((e) => ({ date: e.entry.date, points: countedManualPoints({ ...e, points: earnedPoints(e.entry.kind, e.points) }, since) }))
            .filter((e) => e.points !== 0)
        if (own.length === 0) continue
        result.set(a.id, computeManualPointAccrual(own, a.openingDate, asOf))
    }
    return result
}

async function loadSourceEntries(userId: string, targets: { settings: PointAccrualSettings & { sourceId: number } }[], asOf: string) {
    if (targets.length === 0) return []
    const sourceIds = [...new Set(targets.map((t) => t.settings.sourceId))]
    const earliest = targets.map((t) => t.settings.startDate).sort()[0]
    return prisma.ledgerEntry.findMany({
        where: {
            userId,
            kind: "EXPENSE",
            status: "CONFIRMED",
            date: { gte: earliest, lte: asOf },
            OR: [{ fromAccountId: { in: sourceIds } }, { payments: { some: { accountId: { in: sourceIds } } } }],
        },
        select: { id: true, date: true, amount: true, fromAccountId: true, pointRateBp: true, payments: { select: { accountId: true, amount: true } } },
    })
}

type PointEarningTx = Pick<Prisma.TransactionClient, "ledgerPointEarning">

/**
 * 2件の取引を1件にまとめるとき（反映待ちとカード明細の照合など）、消える取引に付いたポイント（#1583）を残る取引へ移す。
 * 同じ支払いを二重に持っていたものなので、残る取引に同じ口座の行があればそちらを残し、消える側の行は捨てる
 */
export async function movePointEarnings(tx: PointEarningTx, userId: string, fromEntryId: number, toEntryId: number): Promise<void> {
    const [from, to] = await Promise.all([
        tx.ledgerPointEarning.findMany({ where: { userId, entryId: fromEntryId }, select: { id: true, accountId: true, zaimCountedPoints: true } }),
        tx.ledgerPointEarning.findMany({ where: { userId, entryId: toEntryId }, select: { id: true, accountId: true, order: true, zaimCountedPoints: true } }),
    ])
    if (from.length === 0) return
    const taken = new Map(to.map((r) => [r.accountId, r]))
    let order = to.reduce((max, r) => Math.max(max, r.order + 1), 0)
    for (const row of from) {
        const kept = taken.get(row.accountId)
        if (kept) {
            // Zaimの残高に含まれているぶん（#1977）は、残る行へ引き継ぐ
            if (row.zaimCountedPoints > kept.zaimCountedPoints) {
                await tx.ledgerPointEarning.update({ where: { id: kept.id }, data: { zaimCountedPoints: row.zaimCountedPoints } })
            }
            await tx.ledgerPointEarning.delete({ where: { id: row.id } })
            continue
        }
        await tx.ledgerPointEarning.update({ where: { id: row.id }, data: { entryId: toEntryId, order: order++ } })
    }
}

/**
 * 口座の結合で、結合元のポイント口座に付いたポイント（#1583）を結合先へ付け替える。
 * 1つの取引に結合元・結合先の両方の行があれば、結合先の行へ足して結合元の行を消す（1取引・1口座で1行のため）
 */
export async function reassignPointEarningAccount(tx: PointEarningTx, userId: string, sourceId: number, targetId: number): Promise<void> {
    const rows = await tx.ledgerPointEarning.findMany({ where: { userId, accountId: { in: [sourceId, targetId] } }, select: { id: true, entryId: true, accountId: true, points: true, zaimCountedPoints: true } })
    const targetByEntry = new Map(rows.filter((r) => r.accountId === targetId).map((r) => [r.entryId, r]))
    for (const row of rows) {
        if (row.accountId !== sourceId) continue
        const target = targetByEntry.get(row.entryId)
        if (target) {
            await tx.ledgerPointEarning.update({ where: { id: target.id }, data: { points: target.points + row.points, zaimCountedPoints: target.zaimCountedPoints + row.zaimCountedPoints } })
            await tx.ledgerPointEarning.delete({ where: { id: row.id } })
        } else {
            await tx.ledgerPointEarning.update({ where: { id: row.id }, data: { accountId: targetId } })
        }
    }
}

/**
 * 一覧の印（「+19pt」）に出す、その取引で付くポイントの合計（#1583）。入力したポイント数と、自動計算の口座の見込みを足す。
 * 自動計算は確定した支出で、開始日以降のものだけ（`loadPointAccruals` と同じ条件）。付かなければ 0
 */
export function entryPointTotal(
    entry: {
        kind: string
        status: string
        date: string
        amount: number
        fromAccountId: number | null
        pointRateBp: number | null
        payments: readonly { accountId: number; amount: number }[]
        pointEarnings: readonly { accountId: number; points: number }[]
    },
    pointAccounts: readonly PointAccountRow[]
): number {
    if (entry.kind !== "EXPENSE" || entry.status === "MATCH_PENDING") return 0
    const autoIds = new Set<number>()
    let total = 0
    for (const a of pointAccounts) {
        const settings = pointSettingsOf(a)
        if (!settings) continue
        autoIds.add(a.id)
        if (entry.status !== "CONFIRMED" || entry.date < settings.startDate) continue
        const paid = paidByAccount(settings.sourceId, entry)
        if (paid === 0) continue
        const override = entry.pointEarnings.find((p) => p.accountId === a.id)
        total += override ? override.points : pointsFromRate(paid, entry.pointRateBp, settings)
    }
    for (const p of entry.pointEarnings) {
        if (!autoIds.has(p.accountId)) total += p.points
    }
    return total
}
