/**
 * 別の取り込み元にもある支払い・振替の扱い（Issue #2130）。判定は `lib/ledger-sources/cross-source.ts`。
 *
 * まとめた明細・確認待ちの明細は `LedgerSourceRecord.duplicateOfEntryId` に相手の取引を持ち、そこからは取引を作らない。
 */
import type { Prisma } from "@prisma/client"

import { lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { invalidateLedgerSourceEtag } from "@/lib/ledger-sources/etag"
import { CROSS_SOURCE_WINDOW_DAYS, mergedTransfer, type CrossSourceFacet } from "@/lib/ledger-sources/cross-source"
import { ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { readEditedFields } from "@/lib/ledger-sources/sync-plan"

type Db = Prisma.TransactionClient

export interface CrossSourceEntry extends CrossSourceFacet {
    id: number
    sourceFromName: string | null
    sourceToName: string | null
}

/** 取り込んだ（取り込み中の）明細の側 */
export interface IncomingStatement extends CrossSourceFacet {
    provider: string
    sourceFromName: string | null
    sourceToName: string | null
}

const ENTRY_SELECT = {
    id: true,
    kind: true,
    date: true,
    amount: true,
    fromAccountId: true,
    toAccountId: true,
    sourceFromName: true,
    sourceToName: true,
} as const

function shiftDay(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
}

/** 相手になりうる、別の取り込み元の取引。この取り込み元の明細がすでに付いている取引は除く */
export async function loadCrossSourceCandidates(db: Db, userId: string, incoming: IncomingStatement): Promise<CrossSourceEntry[]> {
    const rows = await db.ledgerEntry.findMany({
        where: {
            userId,
            AND: [{ sourceProvider: { not: null } }, { sourceProvider: { not: incoming.provider } }],
            amount: incoming.amount,
            date: { gte: shiftDay(incoming.date, -CROSS_SOURCE_WINDOW_DAYS), lte: shiftDay(incoming.date, CROSS_SOURCE_WINDOW_DAYS) },
        },
        select: ENTRY_SELECT,
        orderBy: { id: "asc" },
    })
    if (rows.length === 0) return []
    const ids = rows.map((r) => r.id)
    const taken = await db.ledgerSourceRecord.findMany({
        where: { userId, provider: incoming.provider, OR: [{ entryId: { in: ids } }, { duplicateOfEntryId: { in: ids } }] },
        select: { entryId: true, duplicateOfEntryId: true },
    })
    const takenIds = new Set(taken.flatMap((t) => [t.entryId, t.duplicateOfEntryId]))
    return rows.filter((r) => !takenIds.has(r.id))
}

/** 利用者の手直しや関連付けがある取引は、書き換えない */
async function hasUserAttachments(db: Db, userId: string, entryId: number): Promise<boolean> {
    const [entry, receipt, advance, payment, point, refunds] = await Promise.all([
        db.ledgerEntry.findFirst({
            where: { id: entryId, userId },
            select: { editedFields: true, refundOfEntryId: true, subscriptionId: true, spreadMonths: true, counterparty: true },
        }),
        db.receiptImport.findFirst({ where: { userId, ledgerEntryId: entryId }, select: { id: true } }),
        db.ledgerAdvance.findFirst({ where: { userId, entryId }, select: { id: true } }),
        db.ledgerPayment.findFirst({ where: { userId, entryId }, select: { id: true } }),
        db.ledgerPointEarning.findFirst({ where: { userId, entryId }, select: { id: true } }),
        db.ledgerEntry.count({ where: { userId, refundOfEntryId: entryId } }),
    ])
    return !!(
        readEditedFields(entry?.editedFields).length > 0 ||
        entry?.refundOfEntryId ||
        entry?.subscriptionId ||
        entry?.spreadMonths ||
        entry?.counterparty ||
        receipt ||
        advance ||
        payment ||
        point ||
        refunds > 0
    )
}

/**
 * 明細と取引を「同じもの」としてまとめる。残すのは振替（振替どうしは、向きの確かなZaimの値を採る）。
 * - `duplicate`: 取引はそのままで、明細は取引を作らない記録にした
 * - `claimed`: 取引をこの明細の振替へ書き換え、元の明細のほうを取引を作らない記録にした
 * - `blocked`: 書き換える必要があるのに手直し・関連付けがあるため、何もしなかった
 */
export async function mergeStatementIntoEntry(
    db: Db,
    userId: string,
    recordId: number,
    incoming: IncomingStatement,
    target: CrossSourceEntry,
    now: Date
): Promise<"duplicate" | "claimed" | "blocked"> {
    const transferOnly = incoming.kind === "TRANSFER" && target.kind === "TRANSFER"
    const rewrite =
        (incoming.kind === "TRANSFER" && (target.kind !== "TRANSFER" || incoming.provider === ZAIM_PROVIDER)) ||
        (incoming.kind !== "TRANSFER" && target.kind !== "TRANSFER" && incoming.kind !== target.kind)
    const markDuplicate = () =>
        db.ledgerSourceRecord.update({ where: { id: recordId }, data: { entryId: null, duplicateOfEntryId: target.id, ignoredAt: now } })
    if (!rewrite) {
        await markDuplicate()
        return "duplicate"
    }
    if (await hasUserAttachments(db, userId, target.id)) {
        if (!transferOnly) return "blocked"
        await markDuplicate()
        return "duplicate"
    }
    const sides = mergedTransfer(incoming, target)
    if (!sides) return "blocked"
    const expense = incoming.kind === "EXPENSE" ? incoming : target
    const income = incoming.kind === "INCOME" ? incoming : target
    const names =
        incoming.kind === "TRANSFER"
            ? { sourceFromName: incoming.sourceFromName, sourceToName: incoming.sourceToName }
            : { sourceFromName: expense.sourceFromName, sourceToName: income.sourceToName }
    await lockAccountsForWrite(db, userId, [sides.fromAccountId, sides.toAccountId])
    await db.ledgerLine.deleteMany({ where: { entryId: target.id } })
    await db.ledgerEntry.update({
        where: { id: target.id },
        data: {
            kind: "TRANSFER",
            fromAccountId: sides.fromAccountId ?? target.fromAccountId,
            toAccountId: sides.toAccountId ?? target.toAccountId,
            excludeFromTotals: false,
            special: false,
            rewardOverride: null,
            rewardOverrideNote: null,
            sourceProvider: incoming.provider,
            ...names,
        },
    })
    await db.ledgerSourceRecord.updateMany({
        where: { userId, entryId: target.id },
        data: { entryId: null, duplicateOfEntryId: target.id, ignoredAt: now },
    })
    await db.ledgerSourceRecord.update({ where: { id: recordId }, data: { entryId: target.id, duplicateOfEntryId: null, ignoredAt: null } })
    return "claimed"
}

/** 取引を1件にまとめた・付け替えたとき、相手として指していた明細を残る取引へ向け直す */
export async function repointDuplicates(db: Db, userId: string, fromEntryId: number, toEntryId: number): Promise<void> {
    await db.ledgerSourceRecord.updateMany({ where: { userId, duplicateOfEntryId: fromEntryId }, data: { duplicateOfEntryId: toEntryId } })
}

/**
 * 相手の取引が消えるので、明細を取り込み直せるようにする。次の定期実行が304で見送らないようETagも捨てる。
 * `pendingOnly`（利用者が取引を消した）は確認待ちだけを戻し、まとめ済みの明細は作り直さない。
 */
export async function releaseDuplicates(db: Db, userId: string, entryId: number, options: { pendingOnly?: boolean } = {}): Promise<void> {
    const result = await db.ledgerSourceRecord.updateMany({
        where: { userId, duplicateOfEntryId: entryId, ...(options.pendingOnly ? { ignoredAt: null } : {}) },
        data: { duplicateOfEntryId: null, ignoredAt: null },
    })
    if (result.count > 0) await invalidateLedgerSourceEtag(userId, db)
}
