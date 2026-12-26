/**
 * 明細の画像から読んだ取引の登録（Issue #2084）のDB側。確認画面の材料と、残高の記録・取引のまとめての保存。
 * 判定は `lib/ledger-statement-import.ts`、決まりは `docs/ledger-balance-record.md`。
 */
import { prisma } from "@/lib/prisma"
import { addDays } from "@/lib/jp-holidays"
import { lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { buildCategoryChoices, type CategoryChoice } from "@/lib/ledger-ai-classify"
import { balanceEffect } from "@/lib/ledger-balance"
import type { ParsedBalanceRecord } from "@/lib/ledger-balance-record"
import { loadBalanceRows, loadRecordableAccounts, upsertBalanceRecordInTx } from "@/lib/ledger-balance-record-service"
import type { ParsedEntry } from "@/lib/ledger-input"
import { MANUAL_DATE_TOLERANCE_DAYS } from "@/lib/ledger-match"
import { assertCategoriesUsable, createEntryInTx } from "@/lib/ledger-service"
import type { ImportAccount, Movement } from "@/lib/ledger-statement-import"

export interface StatementImportContext {
    /** 口座の種類と引き落とし先。非表示の口座は相手の候補にしない（画像の口座にはなりうるので含める） */
    accounts: ImportAccount[]
    categories: { EXPENSE: CategoryChoice[]; INCOME: CategoryChoice[] }
    /** `from`〜`to` の前後にある取引の、口座ごとの残高の動き */
    movements: Movement[]
}

export async function loadCategoryChoicesByKind(userId: string): Promise<StatementImportContext["categories"]> {
    const categories = await prisma.ledgerCategory.findMany({
        where: { userId },
        select: { id: true, name: true, kind: true, parentId: true, hidden: true },
        orderBy: [{ order: "asc" }, { id: "asc" }],
    })
    return { EXPENSE: buildCategoryChoices(categories, "EXPENSE"), INCOME: buildCategoryChoices(categories, "INCOME") }
}

export async function loadStatementImportContext(userId: string, from: string, to: string): Promise<StatementImportContext> {
    const range = { gte: addDays(from, -MANUAL_DATE_TOLERANCE_DAYS), lte: addDays(to, MANUAL_DATE_TOLERANCE_DAYS) }
    const [accounts, categories, rows, unassigned] = await Promise.all([
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, name: true, kind: true, withdrawalAccountId: true, hidden: true },
            orderBy: [{ order: "asc" }, { id: "asc" }],
        }),
        loadCategoryChoicesByKind(userId),
        // 残高調整は明細の取引ではないので、登録済みの判定に使わない
        loadBalanceRows(userId, { date: range, kind: { not: "ADJUSTMENT" } }),
        prisma.ledgerEntry.findMany({
            where: { userId, date: range, kind: "EXPENSE", status: "PENDING_STATEMENT", fromAccountId: null, counterparty: null },
            select: { id: true, date: true, amount: true },
        }),
    ])
    const movements: Movement[] = unassigned.map((e) => ({ entryId: e.id, accountId: null, date: e.date, amount: -e.amount }))
    for (const row of rows) {
        const touched = new Set([row.fromAccountId, row.toAccountId, ...row.payments.map((p) => p.accountId)])
        for (const accountId of touched) {
            if (accountId === null) continue
            // 相手の取引をもう数えている紐付け待ちの明細（`uncounted`）は、相手と二重になるので入らない
            const amount = balanceEffect(accountId, row)
            if (amount !== 0) movements.push({ entryId: row.id, accountId, date: row.date, amount })
        }
    }
    return { accounts, categories, movements }
}

/** 残高の記録と取引を、まとめて保存する。途中で失敗したら何も残さない */
export async function saveStatementImport(userId: string, records: readonly ParsedBalanceRecord[], entries: readonly ParsedEntry[]): Promise<void> {
    for (const entry of entries) await assertCategoriesUsable(userId, entry.kind, entry.lines)
    await prisma.$transaction(
        async (tx) => {
            await lockAccountsForWrite(tx, userId, [...records.map((r) => r.accountId), ...entries.flatMap((e) => [e.fromAccountId, e.toAccountId])])
            if (records.length > 0) await loadRecordableAccounts(tx, userId, records)
            for (const record of records) await upsertBalanceRecordInTx(tx, userId, record)
            for (const entry of entries) await createEntryInTx(tx, userId, entry)
        },
        { timeout: 60_000 }
    )
}
