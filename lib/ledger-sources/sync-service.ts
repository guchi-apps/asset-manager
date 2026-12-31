/**
 * 取り込み元の明細を家計簿へ反映する（Issue #817）。
 *
 * AIDEのキャッシュは巡回のたびに丸ごと置き換わり、取得範囲を過ぎた明細は消える。家計簿の履歴は
 * `LedgerSourceRecord`（取り込み元のスナップショット）と `LedgerEntry` で持ち続ける。
 *
 * **黙って消さない。** 取り込み元で見当たらない明細は「見当たらない」にして取引は残し、人が確認する。
 * 取得に失敗した・古い・空のときは、見当たらないかどうかの判定そのものをしない。
 */
import { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { recordDataFetchRun, type DataFetchItemInput } from "@/lib/data-fetch-log"
import type { DataFetchTriggerKey } from "@/lib/data-fetch-view"
import { loadMappingResolver } from "@/lib/ledger-sources/mapping-service"
import { decideCrossSource } from "@/lib/ledger-sources/cross-source"
import { loadCrossSourceCandidates, mergeStatementIntoEntry, releaseDuplicates, type IncomingStatement } from "@/lib/ledger-sources/duplicate-service"
import { MF_PROVIDER, ZAIM_PROVIDER, NO_PROVIDER, providerLabel } from "@/lib/ledger-sources/mapping"
import { acceptsRecord, accountNamesOf, earliestMfSwitchDate, usesCrossSource, type AccountImportSetting } from "@/lib/ledger-sources/routing"
import { decideStatement, findStatementMatches } from "@/lib/ledger-receipt-service"
import type { SourceRecordInput, SourceSnapshot } from "@/lib/ledger-sources/types"
import {
    buildEntryDraft,
    buildLineDrafts,
    changedFields,
    chunkIds,
    coveredDateRange,
    hashSourceRecord,
    isInfoSourceRecord,
    isSameAccountDetailChange,
    isTransferInRecord,
    keepMergedSide,
    pickAccountDetailNames,
    pickEntryUpdate,
    pickRoundedIdRekeys,
    pickCoverageRivals,
    pickUncoveredRecords,
    preSwitchFloor,
    coverageFacetOf,
    coverageFacetsOfEntry,
    PRE_SWITCH_DATE_TOLERANCE_DAYS,
    readEditedFields,
    pickLateArrivals,
    pickMergedIntoTransfer,
    pickMissingRecords,
    splitChanges,
    TRANSFER_MERGE_WINDOW_DAYS,
    unchangedTouchOf,
    type EntryField,
    type UnchangedTouch,
    type LineDraft,
} from "@/lib/ledger-sources/sync-plan"

export interface LedgerSyncCounts {
    added: number
    updated: number
    unchanged: number
    conflicts: number
    missing: number
    restored: number
    infoSource: number
    beforeStart: number
    /** 取り込み開始日より前の日付だが、CSVの移行後に届いたため取り込んだ件数（#1347。`added` にも含む） */
    lateArrival: number
    noId: number
    /** 取り込み元で振替へ統合されたため、取引を消して片付けた収入・支出の件数（ICOCAのチャージなど。#1379） */
    mergedIntoTransfer: number
    /** 反映待ちの取引（レシート・メール）と同じ支払いかもしれず、人の確認を待つ「照合待ち」にした件数（#818・#859） */
    held: number
    /** 口座の取り込み元がもう一方のため取り込まなかった件数（#2130） */
    otherSource: number
    /** もう一方の取り込み元と同じとみなして1件にまとめた件数（#2130） */
    duplicates: number
    /** もう一方の取り込み元と同じかもしれず、人の確認を待つ件数（#2130） */
    duplicateHeld: number
}

export interface LedgerSyncResult extends LedgerSyncCounts {
    status: "SUCCESS" | "PARTIAL" | "FAILED" | "SKIPPED"
    message: string
}

export const emptyCounts = (): LedgerSyncCounts => ({
    added: 0,
    updated: 0,
    unchanged: 0,
    conflicts: 0,
    missing: 0,
    restored: 0,
    infoSource: 0,
    beforeStart: 0,
    lateArrival: 0,
    noId: 0,
    held: 0,
    mergedIntoTransfer: 0,
    otherSource: 0,
    duplicates: 0,
    duplicateHeld: 0,
})

function lineCreates(lines: LineDraft[]) {
    return lines.map((line, index) => ({ order: index, ...line }))
}

function summarize(counts: LedgerSyncCounts): string {
    const parts = [`追加 ${counts.added}件`, `更新 ${counts.updated}件`]
    if (counts.conflicts > 0) parts.push(`要確認 ${counts.conflicts}件`)
    if (counts.missing > 0) parts.push(`見当たらない ${counts.missing}件`)
    if (counts.mergedIntoTransfer > 0) parts.push(`振替にまとめられた ${counts.mergedIntoTransfer}件`)
    if (counts.restored > 0) parts.push(`再び見つかった ${counts.restored}件`)
    if (counts.lateArrival > 0) parts.push(`うち取り込み開始日より前に遅れて届いた明細 ${counts.lateArrival}件`)
    if (counts.held > 0) parts.push(`紐付け待ち ${counts.held}件`)
    if (counts.duplicates > 0) parts.push(`ZaimとMEで同じものをまとめた ${counts.duplicates}件`)
    if (counts.duplicateHeld > 0) parts.push(`ZaimとMEで同じか確認待ち ${counts.duplicateHeld}件`)
    if (counts.otherSource > 0) parts.push(`取り込み元が別の口座 ${counts.otherSource}件`)
    if (counts.infoSource > 0) parts.push(`取引にしない（情報源・振替の受け側） ${counts.infoSource}件`)
    if (counts.noId > 0) parts.push(`idが無く取り込めない ${counts.noId}件`)
    return parts.join("・")
}

/** id の一覧を `IN (...)` の件数を抑えて分けて引き、結果をつなげる。空なら問い合わせない */
async function findManyInChunks<T>(ids: readonly number[], find: (ids: number[]) => Promise<T[]>): Promise<T[]> {
    const rows: T[] = []
    for (const chunk of chunkIds(ids)) rows.push(...(await find(chunk)))
    return rows
}

/** 書き込みを同じトランザクションに載せるための型（通常は `prisma` そのもの） */
type Db = Prisma.TransactionClient

async function createEntryFromRecord(
    db: Db,
    userId: string,
    provider: string,
    record: SourceRecordInput,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>,
    status: "CONFIRMED" | "MATCH_PENDING" = "CONFIRMED"
): Promise<number> {
    const draft = buildEntryDraft(record, resolver)
    const entry = await db.ledgerEntry.create({
        data: {
            userId,
            kind: draft.kind,
            // 金融連携の明細が正（#814）。取り込み元から来た取引は確定として扱う（同じ支払いか決められなければ照合待ち）
            status,
            date: draft.date,
            amount: draft.amount,
            fromAccountId: draft.fromAccountId,
            toAccountId: draft.toAccountId,
            place: draft.place,
            memo: draft.memo,
            excludeFromTotals: draft.excludeFromTotals,
            special: draft.special,
            origin: "SOURCE",
            sourceProvider: provider,
            sourceFromName: draft.sourceFromName,
            sourceToName: draft.sourceToName,
            lines: { create: lineCreates(draft.lines) },
        },
    })
    return entry.id
}

/**
 * 新しく届いた明細の行き先（#818・#859）。レシート・メールで先に登録した「反映待ち」の取引（同じ口座・口座未定）や、
 * 手入力した収入・支出・振替（#2077）と同じかもしれなければ、候補が1件でも「照合待ち」で作り、人が確かめるまで集計に入れない。
 * 確かめるのは「Zaimの確認」の紐付け候補（`/ledger/zaim-review`。`resolveMatchPending`。#1480）。
 */
export async function placeNewStatement(
    db: Db,
    userId: string,
    provider: string,
    record: SourceRecordInput,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>,
    counts: LedgerSyncCounts
): Promise<number> {
    // ルールで振替にする支出（#822）は振替として照合する（レシート・メールの反映待ちとは照合しない）
    const { kind, fromAccountId, toAccountId, amount, date } = buildEntryDraft(record, resolver)
    // 店名は、照合待ちの再評価（`loadMatchReviews`・`releaseOrphanedMatches`）が作った取引の place・先頭の品目名から読むのと揃える（#1690）
    const card = { place: record.place, name: record.name }
    const [{ exactIds, nearIds }] = await findStatementMatches(userId, [{ kind, fromAccountId, toAccountId, amount, date, rejectedIds: [], card }])
    if (decideStatement(exactIds, nearIds).action === "hold") {
        counts.held += 1
        return createEntryFromRecord(db, userId, provider, record, resolver, "MATCH_PENDING")
    }
    return createEntryFromRecord(db, userId, provider, record, resolver)
}

/**
 * 取り込み元のスナップショットを家計簿へ反映する。記録（`DataFetchRun`）も残す。
 * `startDate` より前の明細は CSV から移行する前提なので取り込まない。
 */
type PlacedStatement = { entryId: number | null; outcome: "created" | "merged" | "held" }

/** 明細の取り込みの実行記録のジョブ。MEは「直近の実行」などがZaimと混ざらないよう分ける */
function jobOf(provider: string) {
    return provider === MF_PROVIDER ? ("MF_LEDGER_TRANSACTIONS" as const) : ("LEDGER_TRANSACTIONS" as const)
}

/**
 * 新しい明細の行き先を決める。もう一方の取り込み元に同じ支払い・振替があればまとめ、決め手が無ければ
 * 取引を作らず確認待ちにする（#2130）。それ以外は `placeNewStatement`。`crossSource` はMEを使う口座かMEの記録があるときだけ真。
 */
async function placeStatement(
    db: Db,
    userId: string,
    provider: string,
    record: SourceRecordInput,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>,
    counts: LedgerSyncCounts,
    recordId: number,
    options: { crossSource: boolean; now: Date }
): Promise<PlacedStatement> {
    if (options.crossSource) {
        const draft = buildEntryDraft(record, resolver)
        const incoming: IncomingStatement = {
            provider,
            kind: draft.kind,
            date: draft.date,
            amount: draft.amount,
            fromAccountId: draft.fromAccountId,
            toAccountId: draft.toAccountId,
            sourceFromName: draft.sourceFromName,
            sourceToName: draft.sourceToName,
        }
        const decision = decideCrossSource(incoming, await loadCrossSourceCandidates(db, userId, incoming))
        if (decision.action !== "create") {
            if (decision.action === "merge") {
                const merged = await mergeStatementIntoEntry(db, userId, recordId, incoming, decision.target, options.now)
                if (merged !== "blocked") {
                    counts.duplicates += 1
                    return { entryId: merged === "claimed" ? decision.target.id : null, outcome: "merged" }
                }
            }
            await db.ledgerSourceRecord.update({ where: { id: recordId }, data: { duplicateOfEntryId: decision.target.id } })
            counts.duplicateHeld += 1
            return { entryId: null, outcome: "held" }
        }
    }
    const entryId = await placeNewStatement(db, userId, provider, record, resolver, counts)
    await db.ledgerSourceRecord.update({ where: { id: recordId }, data: { entryId } })
    return { entryId, outcome: "created" }
}

/** これより古い取り込み中の印は、止まったまま残ったものとして無視する */
const SYNC_LOCK_STALE_MS = 15 * 60 * 1000

/**
 * 利用者ごとの取り込み中の印を取る。取れなければ（別の取り込みが実行中なら）null。
 * 印の取得は1回の UPDATE で行うので、同時に呼ばれても取れるのは1つだけ。
 */
export async function acquireLedgerSyncLock(userId: string, now = new Date()): Promise<Date | null> {
    const lockedAt = new Date(now)
    const result = await prisma.user.updateMany({
        where: {
            id: userId,
            OR: [{ ledgerSyncLockedAt: null }, { ledgerSyncLockedAt: { lt: new Date(now.getTime() - SYNC_LOCK_STALE_MS) } }],
        },
        data: { ledgerSyncLockedAt: lockedAt },
    })
    return result.count === 1 ? lockedAt : null
}

/** 自分が取った印だけを外す（止まったと見なされて別の取り込みに取られた印は外さない） */
export async function releaseLedgerSyncLock(userId: string, lockedAt: Date): Promise<void> {
    await prisma.user.updateMany({ where: { id: userId, ledgerSyncLockedAt: lockedAt }, data: { ledgerSyncLockedAt: null } })
}

/**
 * 取り込み元のスナップショットを家計簿へ反映する。記録（`DataFetchRun`）も残す。
 * **同じ利用者の取り込みは同時に1つだけ動かす**（手動の「Zaimを取り込む」「MEを取り込む」と定期実行が重なると、
 * どちらも「まだ無い明細」と判断して同じ明細から取引を2件作るため。#817）。重なった側は見送りとして記録する。
 */
export async function syncSourceSnapshot(
    userId: string,
    snapshot: SourceSnapshot,
    options: { now?: Date; trigger?: DataFetchTriggerKey } = {}
): Promise<LedgerSyncResult> {
    const lockedAt = await acquireLedgerSyncLock(userId, options.now ?? new Date())
    if (!lockedAt) {
        const message = "別の取り込みが実行中のため見送りました。終わってからもう一度実行してください"
        await recordDataFetchRun({
            userId,
            job: jobOf(snapshot.provider),
            startedAt: options.now ?? new Date(),
            message,
            nothingSaved: true,
            trigger: options.trigger,
            items: [],
        })
        return { ...emptyCounts(), status: "SKIPPED", message }
    }
    try {
        return await syncSourceSnapshotLocked(userId, snapshot, options)
    } finally {
        await releaseLedgerSyncLock(userId, lockedAt).catch((error) =>
            console.error("[ledger-sync] 取り込み中の印を外せませんでした（15分後に無視されます）", error)
        )
    }
}

/** 丸めて保存したidの記録を本来のidへ付け替え、記録済みの明細として扱う（#2146） */
async function rekeyRoundedIds<T extends { id: number; externalId: string; date: string; amount: number }>(
    userId: string,
    records: readonly SourceRecordInput[],
    existingById: Map<string, T>,
    existingRows: T[]
): Promise<void> {
    const unknown = records.filter((r) => !existingById.has(r.externalId))
    const rounded = [...new Set(unknown.flatMap((r) => (String(Number(r.externalId)) !== r.externalId ? [String(Number(r.externalId))] : [])))]
    if (rounded.length === 0) return
    const rows = (await prisma.ledgerSourceRecord.findMany({
        where: { userId, provider: MF_PROVIDER, externalId: { in: rounded } },
    })) as unknown as T[]
    const seen = new Set(records.map((r) => r.externalId))
    for (const { id, externalId } of pickRoundedIdRekeys(unknown, rows, seen)) {
        await prisma.ledgerSourceRecord.update({ where: { id }, data: { externalId } })
        const row = { ...(rows.find((r) => r.id === id) as T), externalId }
        existingRows.push(row)
        existingById.set(externalId, row)
    }
}

/** 取り込み中の印を取らずに反映する本体。印の外から呼ぶのは検証用だけ（同時実行時の一意制約の防波堤を確かめるため） */
export async function syncSourceSnapshotLocked(
    userId: string,
    snapshot: SourceSnapshot,
    options: { now?: Date; trigger?: DataFetchTriggerKey }
): Promise<LedgerSyncResult> {
    const now = options.now ?? new Date()
    const counts = emptyCounts()
    counts.noId = snapshot.skippedNoId
    const items: DataFetchItemInput[] = []
    const startedMs = performance.now()
    const record = async (result: LedgerSyncResult) => {
        // 次に遅くなったとき、明細の件数と所要時間から切り分けられるようにログへ残す（#1090）
        console.log(
            `[ledger-sync] ${result.status} 明細${snapshot.records.length}件を${Math.round(performance.now() - startedMs)}msで反映（${result.message}）`
        )
        await recordDataFetchRun({
            userId,
            job: jobOf(snapshot.provider),
            startedAt: now,
            sourceLabel: snapshot.fetchedAt ? `${snapshot.provider === MF_PROVIDER ? "MEの巡回" : "AIDEの巡回"} ${snapshot.fetchedAt}` : null,
            message: result.message,
            nothingSaved: result.status === "SKIPPED",
            trigger: options.trigger,
            items,
        })
        return result
    }

    const provider = snapshot.provider
    const [user, accountRows, mfRecord] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { ledgerSourceStartDate: true } }),
        prisma.ledgerAccount.findMany({ where: { userId }, select: { id: true, importProvider: true, importSwitchDate: true } }),
        prisma.ledgerSourceRecord.findFirst({ where: { userId, provider: MF_PROVIDER }, select: { id: true } }),
    ])
    const accounts = new Map<number, AccountImportSetting>(accountRows.map((a) => [a.id, a]))
    const mfSince = earliestMfSwitchDate(accountRows)
    const crossSource = usesCrossSource(accountRows, mfRecord !== null)
    const routes = crossSource || accountRows.some((a) => a.importProvider === NO_PROVIDER)
    // MEは口座の切り替え日が取り込み開始日になる
    const startDate = provider === MF_PROVIDER ? mfSince : (user?.ledgerSourceStartDate ?? null)
    if (!startDate) {
        const message = provider === MF_PROVIDER ? "MEを取り込み元にした口座が無いため、取り込みませんでした" : "取り込み開始日が未設定のため、取り込みませんでした"
        return record({ ...counts, status: "SKIPPED", message })
    }
    if (snapshot.empty) {
        return record({ ...counts, status: "SKIPPED", message: "取り込み元がまだ一度も明細を取得していません" })
    }
    if (snapshot.stale) {
        return record({
            ...counts,
            status: "SKIPPED",
            message: `取り込み元の明細が古いため（${providerLabel(provider)}の読み取りが止まっている可能性）、取り込みと「見当たらない」の判定を見送りました`,
        })
    }

    const resolver = await loadMappingResolver(userId, provider)
    const existingRows = await prisma.ledgerSourceRecord.findMany({
        where: { userId, provider, externalId: { in: snapshot.records.map((r) => r.externalId) } },
    })
    const existingById = new Map(existingRows.map((row) => [row.externalId, row]))
    if (provider === MF_PROVIDER) await rekeyRoundedIds(userId, snapshot.records, existingById, existingRows)
    // 口座の取り込み元がもう一方・「取らない」の新しい明細は扱わない（記録済みの明細は今までどおり。#2130）
    const accountIdOf = (name: string) => resolver.account(name).accountId
    const accepted: SourceRecordInput[] = []
    const rejected: SourceRecordInput[] = []
    for (const r of snapshot.records) {
        const keep = existingById.has(r.externalId) || !routes || acceptsRecord(provider, r, accountIdOf, accounts)
        ;(keep ? accepted : rejected).push(r)
    }
    // 切り替え日より前のMEの明細は、家計簿に対応する取引が無いものだけ取り込む（#2219）
    const preSwitch = provider === MF_PROVIDER ? await findPreSwitchArrivals(userId, snapshot.records, rejected, existingById, accounts, resolver) : []
    const preSwitchIds = new Set(preSwitch.map((r) => r.externalId))
    counts.otherSource += rejected.length - preSwitch.length
    const incomingRecords = [...accepted, ...preSwitch]
    // 開始日より前の明細は、CSVの移行後に届いたもの（#1347）と、それを前に取り込んで記録を持つものだけを扱う
    const preStartNew = incomingRecords.filter((r) => r.date < startDate && !existingById.has(r.externalId))
    const lateArrivals = await findLateArrivals(userId, provider, preStartNew, startDate, resolver)
    const lateIds = new Set([...lateArrivals.map((r) => r.externalId), ...preSwitchIds])
    const targets = incomingRecords.filter((r) => {
        if (r.date >= startDate || existingById.has(r.externalId) || lateIds.has(r.externalId)) return true
        counts.beforeStart += 1
        return false
    })
    const hashById = new Map(targets.map((r) => [r.externalId, hashSourceRecord(r)]))

    // 明細1件ごとに問い合わせると件数に比例して遅くなるため、ループで使う読み込みは先にまとめて引く（#1090）
    const linkedEntryIds = [...new Set(existingRows.flatMap((row) => [row.entryId, row.duplicateOfEntryId].filter((id): id is number => id != null)))]
    const changedEntryIds = existingRows.flatMap((row) =>
        row.entryId != null && !row.ignoredAt && row.payloadHash !== hashById.get(row.externalId) ? [row.entryId] : []
    )
    const [aliveRows, editedRows, receiptRows] = await Promise.all([
        findManyInChunks(linkedEntryIds, (ids) => prisma.ledgerEntry.findMany({ where: { id: { in: ids }, userId }, select: { id: true } })),
        findManyInChunks(changedEntryIds, (ids) =>
            prisma.ledgerEntry.findMany({
                where: { id: { in: ids }, userId },
                select: { id: true, editedFields: true, kind: true, sourceFromName: true, sourceToName: true },
            })
        ),
        findManyInChunks(changedEntryIds, (ids) =>
            prisma.receiptImport.findMany({ where: { userId, ledgerEntryId: { in: ids } }, select: { ledgerEntryId: true } })
        ),
    ])
    const aliveEntryIds = new Set(aliveRows.map((row) => row.id))
    const editedById = new Map(editedRows.map((row) => [row.id, row]))
    const entryIdsWithReceipt = new Set(receiptRows.map((row) => row.ledgerEntryId))
    // 前回と同じ内容で届いた記録は、更新先ごとに id を集めて最後にまとめて書く
    const touchIds: Record<UnchangedTouch, number[]> = { seen: [], toActive: [], toChanged: [] }

    for (const next of targets) {
        const hash = hashById.get(next.externalId) as string
        const infoSource = isInfoSourceRecord(next, resolver) || isTransferInRecord(next, resolver)
        const existing = existingById.get(next.externalId)
        const base = {
            date: next.date,
            amount: next.amount,
            payload: next as unknown as Prisma.InputJsonValue,
            payloadHash: hash,
            itemsStatus: next.itemsStatus,
            kindInferred: next.kindInferred,
            lastSeenAt: now,
        }

        if (!existing) {
            // 記録の確保・取引の作成・記録への取引の関連付けは1つのトランザクションにする。途中で止まっても
            // 「取引はあるのに記録は entryId なし」にならず、次回の再実行が同じ明細の取引を二重に作らない（#830）。
            // 一意制約で弾かれたら、別の取り込みが先に確保した明細なので取引を作らない
            // （取り込み中の印をすり抜けた場合の二重登録の防波堤）
            let entryId: number | null
            try {
                entryId = await prisma.$transaction(
                    async (tx) => {
                        const claimed = await tx.ledgerSourceRecord.create({
                            data: { userId, provider, externalId: next.externalId, ...base, entryId: null, firstSeenAt: now },
                            select: { id: true },
                        })
                        if (infoSource) return null
                        const placed = await placeStatement(tx, userId, provider, next, resolver, counts, claimed.id, { crossSource, now })
                        return placed.outcome === "created" ? placed.entryId : null
                    },
                    { timeout: 30_000 }
                )
            } catch (error) {
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                    counts.unchanged += 1
                    continue
                }
                throw error
            }
            if (infoSource) counts.infoSource += 1
            else if (entryId != null && !(await prisma.ledgerEntry.count({ where: { id: entryId, origin: { not: "SOURCE" } } }))) {
                counts.added += 1
                const late = lateIds.has(next.externalId)
                if (late) counts.lateArrival += 1
                items.push({
                    outcome: "REFLECTED",
                    label: next.place ?? next.name ?? "（名前なし）",
                    amount: next.amount,
                    recordDay: next.date,
                    reason: null,
                    ...(late ? { detail: preSwitchIds.has(next.externalId) ? PRE_SWITCH_DETAIL : LATE_ARRIVAL_DETAIL } : {}),
                })
            }
            continue
        }

        // 利用者が家計簿で消した明細は、中身だけ更新して取引は作り直さない
        if (existing.ignoredAt) {
            counts.unchanged += 1
            // 中身が同じなら更新するのは lastSeenAt と missingSince だけなので、まとめて書く（状態は変えない）
            if (existing.payloadHash === hash) touchIds.seen.push(existing.id)
            else await prisma.ledgerSourceRecord.update({ where: { id: existing.id }, data: { ...base, missingSince: null } })
            continue
        }

        // もう一方の取り込み元と同じかもしれず確認待ちの明細は、中身だけ更新する。相手の取引が消えていたら取り込み直す
        if (existing.duplicateOfEntryId != null && existing.entryId == null) {
            if (aliveEntryIds.has(existing.duplicateOfEntryId)) {
                counts.unchanged += 1
                await prisma.ledgerSourceRecord.update({ where: { id: existing.id }, data: { ...base, missingSince: null } })
                continue
            }
            await prisma.ledgerSourceRecord.update({ where: { id: existing.id }, data: { duplicateOfEntryId: null } })
        }

        const wasGone = existing.state === "MISSING" || existing.state === "DISMISSED"
        let entryId = existing.entryId
        // 見当たらないと確認して取引を消したあとに戻ってきた明細は、取引を作り直す
        if (entryId != null && !aliveEntryIds.has(entryId)) entryId = null
        if (wasGone) counts.restored += 1

        if (entryId == null) {
            // 取引の作成と記録への関連付けは同じトランザクションにする（途中で止まっても二重に作らない。#830）
            let outcome = "created" as PlacedStatement["outcome"]
            await prisma.$transaction(
                async (tx) => {
                    if (!infoSource) {
                        const placed = await placeStatement(tx, userId, provider, next, resolver, counts, existing.id, { crossSource, now })
                        entryId = placed.entryId
                        outcome = placed.outcome
                    }
                    await tx.ledgerSourceRecord.update({
                        where: { id: existing.id },
                        data: { ...base, entryId, state: "ACTIVE", pendingFields: Prisma.DbNull, missingSince: null },
                    })
                },
                { timeout: 30_000 }
            )
            if (infoSource) counts.infoSource += 1
            else if (outcome === "created") counts.added += 1
            continue
        }

        if (existing.payloadHash === hash) {
            counts.unchanged += 1
            touchIds[unchangedTouchOf(existing)].push(existing.id)
            continue
        }

        const prev = existing.payload as unknown as SourceRecordInput
        const changed = changedFields(prev, next)
        const current = editedById.get(entryId)
        let { apply, conflicts } = splitChanges(changed, readEditedFields(current?.editedFields))
        // 品目をレシートで置き換えた取引は、Zaim側の代表の品目名・分類が変わっても確認に出さない（レシートが品目の正。#814）。
        // 金額が変わったときは品目の合計と合わなくなるので、確認に出す
        if (conflicts.length === 1 && conflicts[0] === "lines" && !changed.includes("amount")) {
            if (entryIdsWithReceipt.has(entryId)) conflicts = []
        }
        const draft = buildEntryDraft(next, resolver)
        // 内訳が付いただけで口座が同じなら、口座は書き換えず確認にも出さない。名前だけを更新する
        // （後で対応を変えたときに付け替えられるように。#2140）
        if (provider === MF_PROVIDER && changed.includes("accounts") && isSameAccountDetailChange(prev, next, accountIdOf)) {
            apply = apply.filter((field) => field !== "accounts")
            conflicts = conflicts.filter((field) => field !== "accounts")
            if (current) {
                await prisma.ledgerEntry.update({ where: { id: entryId }, data: pickAccountDetailNames(draft, current) })
            }
        }
        if (apply.length > 0) {
            const data = keepMergedSide(pickEntryUpdate(draft, apply), draft.kind, current?.kind ?? draft.kind, apply)
            if (apply.includes("lines")) {
                await prisma.$transaction([
                    prisma.ledgerLine.deleteMany({ where: { entryId } }),
                    prisma.ledgerEntry.update({ where: { id: entryId }, data: { ...data, lines: { create: lineCreates(draft.lines) } } }),
                ])
            } else {
                await prisma.ledgerEntry.update({ where: { id: entryId }, data })
            }
            counts.updated += 1
            items.push({
                outcome: "REFLECTED",
                label: next.place ?? next.name ?? "（名前なし）",
                amount: next.amount,
                previousValue: prev.amount,
                recordDay: next.date,
                detail: `${providerLabel(provider)}側の変更を反映: ${apply.join(", ")}`,
            })
        }
        const pending = [...new Set([...readEditedFields(existing.pendingFields), ...conflicts])] as EntryField[]
        if (conflicts.length > 0) {
            counts.conflicts += 1
            items.push({
                outcome: "SKIPPED",
                label: next.place ?? next.name ?? "（名前なし）",
                amount: next.amount,
                recordDay: next.date,
                reason: "ledgerConflict",
                detail: null,
            })
        }
        await prisma.ledgerSourceRecord.update({
            where: { id: existing.id },
            data: {
                ...base,
                state: pending.length > 0 ? "CHANGED" : "ACTIVE",
                pendingFields: pending.length > 0 ? pending : Prisma.DbNull,
                missingSince: null,
            },
        })
    }

    // 前回と同じ内容で届いた記録をまとめて更新する（1件ずつ書くと、変化が無いだけの明細で件数ぶん往復する。#1090）
    const touchData: Record<UnchangedTouch, Prisma.LedgerSourceRecordUpdateManyMutationInput> = {
        seen: { lastSeenAt: now, missingSince: null },
        toActive: { lastSeenAt: now, missingSince: null, state: "ACTIVE" },
        toChanged: { lastSeenAt: now, missingSince: null, state: "CHANGED" },
    }
    for (const touch of Object.keys(touchIds) as UnchangedTouch[]) {
        for (const ids of chunkIds(touchIds[touch])) {
            await prisma.ledgerSourceRecord.updateMany({ where: { id: { in: ids }, userId }, data: touchData[touch] })
        }
    }

    // 見当たらない明細：全日を読めた月にあるはずなのに、今回の応答に無いもの
    const seen = new Set(targets.map((r) => r.externalId))
    // 候補は全日を読めた月の中にしか無いので、その範囲だけを読む（過去の全期間の記録を毎回読まない。#1090）
    const covered = coveredDateRange(snapshot.coveredMonths)
    const candidates = covered
        ? await prisma.ledgerSourceRecord.findMany({
              where: {
                  userId,
                  provider,
                  state: { in: ["ACTIVE", "CHANGED"] },
                  date: { gte: startDate > covered.from ? startDate : covered.from, lte: covered.to },
                  ignoredAt: null,
                  entryId: { not: null },
              },
              select: { id: true, externalId: true, date: true, amount: true, payload: true, lastSeenAt: true, entryId: true },
          })
        : []
    const goneRows = pickMissingRecords(candidates, seen, snapshot.coveredMonths)
    // 取り込み元で振替へ統合された収入・支出は、二重に数えないよう取引を消して片付ける（#1379）
    const mergedIds = await dismissMergedIntoTransfer(userId, provider, goneRows, resolver, now, items, counts)
    const missingRows = goneRows.filter((row) => !mergedIds.has(row.id))
    for (const ids of chunkIds(missingRows.map((row) => row.id))) {
        await prisma.ledgerSourceRecord.updateMany({ where: { id: { in: ids }, userId }, data: { state: "MISSING", missingSince: now } })
    }
    for (const row of missingRows) {
        counts.missing += 1
        const payload = row.payload as unknown as SourceRecordInput
        items.push({
            outcome: "SKIPPED",
            label: payload?.place ?? payload?.name ?? "（名前なし）",
            amount: row.amount,
            recordDay: row.date,
            reason: "ledgerMissing",
        })
    }
    if (counts.noId > 0) {
        items.push({ outcome: "FAILED", label: `idが読めない明細 ${counts.noId}件`, reason: "ledgerNoId" })
    }

    const attention = counts.conflicts + counts.missing + counts.noId + counts.held + counts.duplicateHeld
    return record({ ...counts, status: attention > 0 ? "PARTIAL" : "SUCCESS", message: summarize(counts) })
}

const mergedIntoTransferDetail = (provider: string) => `${providerLabel(provider)}で振替にまとめられたため、二重に数えないよう取引を削除しました`

/**
 * 見当たらなくなった収入・支出のうち、取り込み元で振替へ統合されたもの（ICOCAのチャージなど。#1379）の取引を消し、
 * 記録を「確認済み」にする。判定は `pickMergedIntoTransfer`。家計簿で手直しした・レシートや立替・支払いの分割を
 * 結び付けた取引は自動では消さず、従来どおり「見当たらない」として人の確認に回す。片付けた記録の id を返す。
 */
async function dismissMergedIntoTransfer(
    userId: string,
    provider: string,
    goneRows: ReadonlyArray<{ id: number; date: string; amount: number; payload: Prisma.JsonValue; lastSeenAt: Date; entryId: number | null }>,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>,
    now: Date,
    items: DataFetchItemInput[],
    counts: LedgerSyncCounts
): Promise<Set<number>> {
    const merged = new Set<number>()
    const gone = goneRows.filter((row) => {
        const kind = (row.payload as unknown as SourceRecordInput | null)?.kind
        return row.entryId != null && (kind === "INCOME" || kind === "EXPENSE")
    })
    if (gone.length === 0) return merged
    const dates = gone.map((row) => row.date).sort()
    const transfers = await prisma.ledgerSourceRecord.findMany({
        where: {
            userId,
            provider,
            state: { in: ["ACTIVE", "CHANGED"] },
            ignoredAt: null,
            // 振替が取引になっていなければ（情報源の口座など）、元の取引を消すと入金そのものが消える
            entryId: { not: null },
            date: { gte: shiftDay(dates[0], -TRANSFER_MERGE_WINDOW_DAYS), lte: shiftDay(dates[dates.length - 1], TRANSFER_MERGE_WINDOW_DAYS) },
        },
        select: { id: true, date: true, amount: true, payload: true, firstSeenAt: true },
    })
    const pairs = pickMergedIntoTransfer(gone, transfers, resolver)
    if (pairs.length === 0) return merged
    for (const { missing } of pairs) {
        const entryId = missing.entryId as number
        // 事前の読み取りと削除のあいだに利用者が編集・関連付けを保存し得るので、削除の直前に
        // 取引の行をロックして読み直す。編集済み・関連付け済みなら消さず「見当たらない」へ回す
        const dismissed = await prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM LedgerEntry WHERE id = ${entryId} AND userId = ${userId} FOR UPDATE`
            const alive = locked.length > 0
            if (alive) {
                const [entry, receipt, advance, payment, pointEarning] = await Promise.all([
                    tx.ledgerEntry.findFirst({ where: { id: entryId, userId }, select: { editedFields: true } }),
                    tx.receiptImport.findFirst({ where: { userId, ledgerEntryId: entryId }, select: { id: true } }),
                    tx.ledgerAdvance.findFirst({ where: { userId, entryId }, select: { id: true } }),
                    tx.ledgerPayment.findFirst({ where: { userId, entryId }, select: { id: true } }),
                    // 入力画面で入れたポイント還元（#1583）も、利用者が付けた関連付けとして扱う
                    tx.ledgerPointEarning.findFirst({ where: { userId, entryId }, select: { id: true } }),
                ])
                if (readEditedFields(entry?.editedFields).length > 0 || receipt || advance || payment || pointEarning) return false
                await tx.ledgerLine.deleteMany({ where: { entryId } })
                await tx.ledgerEntry.delete({ where: { id: entryId } })
                // 同じものとしてまとめていた、もう一方の取り込み元の明細は取り込み直す（#2130）
                await releaseDuplicates(tx, userId, entryId)
            }
            // 消えていた取引（家計簿で消した）は消すものが無いので、記録だけ片付ける
            await tx.ledgerSourceRecord.update({
                where: { id: missing.id },
                data: { state: "DISMISSED", missingSince: now, entryId: null },
            })
            return true
        }).catch((error: unknown) => {
            // 編集の保存とロックの順序が食い違ったデッドロック（P2034）は、同期全体を落とさず「見当たらない」へ回す
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return false
            throw error
        })
        if (!dismissed) continue
        merged.add(missing.id)
        counts.mergedIntoTransfer += 1
        const payload = missing.payload as unknown as SourceRecordInput
        items.push({
            outcome: "REFLECTED",
            label: payload?.place ?? payload?.name ?? "（名前なし）",
            amount: missing.amount,
            recordDay: missing.date,
            detail: mergedIntoTransferDetail(provider),
        })
    }
    return merged
}

function shiftDay(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
}

const LATE_ARRIVAL_DETAIL = "取り込み開始日より前の日付で、CSVの移行後に届いた明細（CSVに対応する取引が無いため取り込んだ）"

/**
 * 開始日より前の、まだ記録の無い明細から、CSVの移行後に届いたものを選ぶ（#1347。判定は `pickLateArrivals`）。
 * 照合に使うCSVの取引は、明細の日付の範囲だけをまとめて1回で引く。
 */
async function findLateArrivals(
    userId: string,
    provider: string,
    preStartNew: readonly SourceRecordInput[],
    startDate: string,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>
): Promise<SourceRecordInput[]> {
    if (preStartNew.length === 0) return []
    const from = preStartNew.reduce((min, r) => (r.date < min ? r.date : min), startDate)
    const csvEntries = await prisma.ledgerEntry.findMany({
        where: { userId, origin: "CSV", sourceProvider: provider, date: { gte: from, lt: startDate } },
        select: { kind: true, date: true, amount: true, sourceFromName: true, sourceToName: true },
    })
    return pickLateArrivals(preStartNew, csvEntries, resolver)
}

const PRE_SWITCH_DETAIL = "MEへの切り替え日より前の日付で、家計簿に対応する取引が無いため取り込んだ明細"

/**
 * 切り替え日より前の日付で見送るMEの明細のうち、家計簿に無いもの（#2219。判定は `pickUncoveredRecords`）。
 * 突き合わせる相手は、もう一方の取り込み元の明細の元の値（手直し・削除した分も含むので入り直さない）と、
 * 取り込みの記録を持たない確定済みの取引（手入力・レシート・CSV）。反映待ちの取引は相手にしない
 * （カード明細を取り込んで、照合待ちにする）。
 */
async function findPreSwitchArrivals(
    userId: string,
    records: readonly SourceRecordInput[],
    rejected: readonly SourceRecordInput[],
    existing: ReadonlyMap<string, { duplicateOfEntryId: number | null }>,
    accounts: ReadonlyMap<number, AccountImportSetting>,
    resolver: Awaited<ReturnType<typeof loadMappingResolver>>
): Promise<SourceRecordInput[]> {
    const candidates = rejected.filter((r) => {
        const names = accountNamesOf(r)
        const ids = names.map((name) => resolver.account(name).accountId)
        if (names.length === 0 || ids.some((id) => id === null)) return false
        return ids.some((id) => {
            const account = accounts.get(id as number)
            const switchDate = account?.importProvider === MF_PROVIDER ? account.importSwitchDate : null
            return switchDate != null && r.date < switchDate && r.date >= preSwitchFloor(switchDate)
        })
    })
    if (candidates.length === 0) return []

    const dates = candidates.map((r) => r.date).sort()
    const range = {
        gte: shiftDay(dates[0], -PRE_SWITCH_DATE_TOLERANCE_DAYS),
        lte: shiftDay(dates[dates.length - 1], PRE_SWITCH_DATE_TOLERANCE_DAYS),
    }
    const [zaimResolver, zaimRows, linkedRows, entries] = await Promise.all([
        loadMappingResolver(userId, ZAIM_PROVIDER),
        prisma.ledgerSourceRecord.findMany({ where: { userId, provider: ZAIM_PROVIDER, date: range }, select: { payload: true } }),
        prisma.ledgerSourceRecord.findMany({ where: { userId, entryId: { not: null } }, select: { entryId: true } }),
        prisma.ledgerEntry.findMany({
            where: { userId, date: range, status: "CONFIRMED", origin: { not: "SOURCE" } },
            select: {
                id: true,
                kind: true,
                date: true,
                amount: true,
                fromAccountId: true,
                toAccountId: true,
                payments: { select: { accountId: true, amount: true } },
            },
        }),
    ])
    const linked = new Set(linkedRows.map((row) => row.entryId))
    const coverage = [
        ...zaimRows.flatMap((row) => coverageFacetOf(row.payload as unknown as SourceRecordInput, zaimResolver) ?? []),
        ...entries.filter((e) => !linked.has(e.id)).flatMap(coverageFacetsOfEntry),
    ]
    const candidateIds = new Set(candidates.map((r) => r.externalId))
    return pickUncoveredRecords(
        candidates,
        pickCoverageRivals(records, existing).filter((r) => !candidateIds.has(r.externalId)),
        coverage,
        resolver
    )
}

/** 取り込み元に届かなかった・応答が壊れていたときの記録 */
export async function recordLedgerSyncFailure(
    userId: string,
    message: string,
    options: { now?: Date; trigger?: DataFetchTriggerKey; provider?: string } = {}
): Promise<LedgerSyncResult> {
    await recordDataFetchRun({
        userId,
        job: jobOf(options.provider ?? "zaim"),
        startedAt: options.now ?? new Date(),
        message,
        trigger: options.trigger,
        items: [{ outcome: "FAILED", label: "明細の取得", reason: "fetchFailed", detail: message }],
    })
    return { ...emptyCounts(), status: "FAILED", message }
}

/** 取引を作り直さずに、品目だけを今の対応表で作り直す（要確認で「取り込み元の値を採る」ときに使う） */
export function rebuildLines(record: SourceRecordInput, resolver: Awaited<ReturnType<typeof loadMappingResolver>>) {
    return lineCreates(buildLineDrafts(record, resolver))
}
