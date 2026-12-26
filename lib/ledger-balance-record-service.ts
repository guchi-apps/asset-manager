/**
 * 口座の残高の記録（Issue #2077）のDB側と、残高の計算に渡す取引の読み込み。
 * 残高を計算するところは必ず `loadBalanceRows`・`withBalanceRecords` を通す（直接読むと、記録や紐付け待ちの扱いが画面ごとに食い違う）。
 * 決まりは `docs/ledger-balance-record.md`、計算は `lib/ledger-balance.ts`。
 */
import { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { computeBalance, latestBalanceRecord, type BalanceRecordPoint } from "@/lib/ledger-balance"
import type { BalanceRecordSource, ParsedBalanceRecord } from "@/lib/ledger-balance-record"
import { canRecordBalance, type LatestBalanceRecord } from "@/lib/ledger-external-balance"
import type { ParsedEntry } from "@/lib/ledger-input"
import { loadUncountedStatementIds } from "@/lib/ledger-receipt-service"

type Db = Prisma.TransactionClient

/** 残高を積み上げるのに要る列 */
const BALANCE_ROW_SELECT = {
    id: true,
    kind: true,
    status: true,
    date: true,
    amount: true,
    fromAccountId: true,
    toAccountId: true,
    payments: { select: { accountId: true, amount: true } },
} satisfies Prisma.LedgerEntrySelect

export type BalanceRow = Prisma.LedgerEntryGetPayload<{ select: typeof BALANCE_ROW_SELECT }> & {
    /** 相手の取引をもう数えている紐付け待ちの明細（`BalanceEntry.uncounted`） */
    uncounted: boolean
}

/** 残高の計算に渡す取引。相手の取引をもう数えている紐付け待ちの明細には `uncounted` を付ける */
export async function loadBalanceRows(userId: string, where: Prisma.LedgerEntryWhereInput = {}, db: Db = prisma): Promise<BalanceRow[]> {
    const [rows, uncounted] = await Promise.all([
        db.ledgerEntry.findMany({ where: { ...where, userId }, select: BALANCE_ROW_SELECT }),
        loadUncountedStatementIds(userId),
    ])
    return rows.map((row) => ({ ...row, uncounted: uncounted.has(row.id) }))
}

export interface BalanceRecordView extends BalanceRecordPoint {
    id: number
    source: BalanceRecordSource
    zaimAmount: number | null
    /** 保存した時刻（ISO8601） */
    updatedAt: string
}

/** 口座ごとの残高の記録（日付の昇順） */
export async function loadBalanceRecords(userId: string, accountIds?: readonly number[], db: Db = prisma): Promise<Map<number, BalanceRecordView[]>> {
    const rows = await db.ledgerBalanceRecord.findMany({
        where: { userId, ...(accountIds ? { accountId: { in: [...accountIds] } } : {}) },
        orderBy: [{ date: "asc" }],
    })
    const map = new Map<number, BalanceRecordView[]>()
    for (const r of rows) {
        const list = map.get(r.accountId) ?? []
        list.push({ id: r.id, date: r.date, balance: r.balance, source: r.source, zaimAmount: r.zaimAmount, updatedAt: r.updatedAt.toISOString() })
        map.set(r.accountId, list)
    }
    return map
}

export type WithBalanceRecords<T> = T & { balanceRecords: BalanceRecordView[] }

/**
 * 口座の行に残高の記録を付ける（`computeBalance` などがそのまま受け取れる形）。
 * 記録したあとで証券・投資やポイントへ変えた口座の記録は、消さずに残して使わない（戻せばまた使う。#2082）。
 */
export async function withBalanceRecords<T extends { id: number; kind: string; purpose: string | null }>(userId: string, accounts: readonly T[], db: Db = prisma): Promise<WithBalanceRecords<T>[]> {
    const records = await loadBalanceRecords(userId, accounts.map((a) => a.id), db)
    return accounts.map((a) => ({ ...a, balanceRecords: canRecordBalance(a) ? (records.get(a.id) ?? []) : [] }))
}

/** 計算に使っている最も新しい記録。無ければ null */
export function latestRecordView(account: WithBalanceRecords<{ id: number; openingBalance: number; openingDate: string | null }>): LatestBalanceRecord | null {
    const latest = latestBalanceRecord(account)
    const record = latest && account.balanceRecords.find((r) => r.date === latest.date)
    return record ? { date: record.date, balance: record.balance, updatedAt: record.updatedAt, zaimAmount: record.zaimAmount } : null
}

/** 呼び出し側のトランザクションの中で、記録を追加・置き換えする。口座のロックは呼び出し側で取る */
export async function upsertBalanceRecordInTx(tx: Db, userId: string, record: ParsedBalanceRecord): Promise<void> {
    const { accountId, date, balance, source, zaimAmount } = record
    await tx.ledgerBalanceRecord.upsert({
        where: { accountId_date: { accountId, date } },
        create: { userId, accountId, date, balance, source, zaimAmount },
        // 値が同じでも保存し直した時刻を進める（同じ日のZaimの更新と、どちらが新しいかを時刻で比べるため）
        update: { balance, source, zaimAmount, updatedAt: new Date() },
    })
}

export async function loadRecordableAccounts(db: Db, userId: string, records: readonly ParsedBalanceRecord[]) {
    const accounts = await db.ledgerAccount.findMany({
        where: { userId, id: { in: [...new Set(records.map((r) => r.accountId))] } },
        select: { id: true, name: true, kind: true, purpose: true, openingBalance: true, openingDate: true },
    })
    const byId = new Map(accounts.map((a) => [a.id, a]))
    for (const r of records) {
        const account = byId.get(r.accountId)
        if (!account) throw new Error("口座が見つかりません")
        if (!canRecordBalance(account)) throw new Error(`「${account.name}」は証券・投資かポイントの口座のため、残高を記録できません`)
        if (account.openingDate && r.date < account.openingDate) {
            throw new Error(`「${account.name}」は初期残高の基準日（${account.openingDate}）より前の残高を記録できません`)
        }
    }
    return accounts
}

/** 残高を記録できる口座（画像の読み取りで、口座名の対応をAIに選ばせる候補）。表示中のものだけ */
export async function loadRecordableAccountChoices(userId: string): Promise<{ id: number; name: string; kind: string }[]> {
    const accounts = await prisma.ledgerAccount.findMany({
        where: { userId, hidden: false },
        select: { id: true, name: true, kind: true, purpose: true },
        orderBy: [{ order: "asc" }, { id: "asc" }],
    })
    return accounts.filter(canRecordBalance).map(({ id, name, kind }) => ({ id, name, kind }))
}

/** 残高をまとめて記録する。同じ口座・同じ日付の記録は置き換える。`replaceId` は日付を直した元の記録（消して入れ直す） */
export async function saveBalanceRecords(userId: string, records: readonly ParsedBalanceRecord[], replaceId: number | null = null): Promise<void> {
    await prisma.$transaction(
        async (tx) => {
            await lockAccountsForWrite(tx, userId, records.map((r) => r.accountId))
            await loadRecordableAccounts(tx, userId, records)
            if (replaceId !== null) {
                const { count } = await tx.ledgerBalanceRecord.deleteMany({ where: { id: replaceId, userId } })
                if (count === 0) throw new Error("直す記録が見つかりません。画面を開き直してください")
            }
            for (const record of records) await upsertBalanceRecordInTx(tx, userId, record)
        },
        { timeout: 30_000 }
    )
}

export async function deleteBalanceRecord(userId: string, id: number): Promise<void> {
    const { count } = await prisma.ledgerBalanceRecord.deleteMany({ where: { id, userId } })
    if (count === 0) throw new Error("記録が見つかりません")
}

/** 保存する前に見せる、口座ごとの影響 */
export interface BalanceRecordPreview {
    accountId: number
    name: string
    /** 保存する前の、最も新しい記録 */
    previousLatest: LatestBalanceRecord | null
    /** 家計簿の残高（保存する前・した後） */
    before: number
    after: number
    /** 保存した後の、最も新しい記録 */
    latest: LatestBalanceRecord | null
    /** 置き換わる記録 */
    replaces: BalanceRecordPoint[]
}

export async function previewBalanceRecords(
    userId: string,
    records: readonly ParsedBalanceRecord[],
    replaceId: number | null = null,
    /** 一緒に登録する取引（#2084） */
    entries: readonly ParsedEntry[] = [],
    now = new Date()
): Promise<BalanceRecordPreview[]> {
    await loadRecordableAccounts(prisma, userId, records)
    const touched = [...records.map((r) => r.accountId), ...entries.flatMap((e) => [e.fromAccountId, e.toAccountId])]
    // 取引だけが動かす口座（振替の相手など）も出す。残高を記録できない口座は除く
    const found = await prisma.ledgerAccount.findMany({
        where: { userId, id: { in: touched.filter((id): id is number => id !== null) } },
        select: { id: true, name: true, kind: true, purpose: true, openingBalance: true, openingDate: true },
        orderBy: [{ order: "asc" }, { id: "asc" }],
    })
    const accounts = await withBalanceRecords(userId, found.filter(canRecordBalance))
    const ids = accounts.map((a) => a.id)
    const saved = await loadBalanceRows(userId, {
        OR: [{ fromAccountId: { in: ids } }, { toAccountId: { in: ids } }, { payments: { some: { accountId: { in: ids } } } }],
    })
    const added: BalanceRow[] = entries.map((e, i) => ({
        id: -1 - i,
        kind: e.kind,
        status: e.status,
        date: e.date,
        amount: e.amount,
        fromAccountId: e.fromAccountId,
        toAccountId: e.toAccountId,
        payments: [],
        uncounted: false,
    }))
    return accounts.map((account) => {
        const own = records.filter((r) => r.accountId === account.id)
        const dates = new Set(own.map((r) => r.date))
        const kept = account.balanceRecords.filter((r) => !dates.has(r.date) && r.id !== replaceId)
        const points = own.map((r): BalanceRecordView => ({ id: 0, date: r.date, balance: r.balance, source: r.source, zaimAmount: r.zaimAmount, updatedAt: now.toISOString() }))
        const next = { ...account, balanceRecords: [...kept, ...points] }
        return {
            accountId: account.id,
            name: account.name,
            previousLatest: latestRecordView(account),
            before: computeBalance(account, saved),
            after: computeBalance(next, [...saved, ...added]),
            latest: latestRecordView(next),
            replaces: account.balanceRecords.filter((r) => dates.has(r.date) && r.id !== replaceId).map(({ date, balance }) => ({ date, balance })),
        }
    })
}
