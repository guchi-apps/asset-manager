"use server"

/**
 * 家計簿の明細と取得元の設定をCSVで書き出す（Issue #2211）。**読み取りだけで、書き込みはしない。**
 */
import { getCurrentUserId } from "@/lib/auth"
import { buildLedgerCsv, buildSettingsCsv, type ExportRecord } from "@/lib/ledger-export"
import { prisma } from "@/lib/prisma"
import { getCalendarDayKey } from "@/lib/valuation-day"

export type CsvExportResult = { success: true; csv: string; rows: number } | { success: false; error: string }

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

/** `from`・`to` はJSTの `YYYY-MM-DD`。空文字はその側を区切らない */
export async function exportLedgerCsvAction(from: string, to: string): Promise<CsvExportResult> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if ((from && !DAY_KEY.test(from)) || (to && !DAY_KEY.test(to))) return { success: false, error: "日付が正しくありません" }
        if (from && to && from > to) return { success: false, error: "開始日が終了日より後になっています" }
        const date = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) }

        const [entries, accounts] = await Promise.all([
            prisma.ledgerEntry.findMany({
                where: { userId, date },
                include: { payments: { orderBy: { order: "asc" } } },
                orderBy: [{ date: "asc" }, { id: "asc" }],
            }),
            prisma.ledgerAccount.findMany({ where: { userId }, select: { id: true, name: true } }),
        ])
        const ids = entries.map((e) => e.id)
        const records = await prisma.ledgerSourceRecord.findMany({
            // 期間の指定が無いときは全件。PrismaはORの中の空の条件を落とす（#2221）
            where: from || to ? { userId, OR: [{ date }, { entryId: { in: ids } }, { duplicateOfEntryId: { in: ids } }] } : { userId },
            orderBy: [{ date: "asc" }, { id: "asc" }],
        })
        const accountName = new Map(accounts.map((a) => [a.id, a.name]))
        const nameOf = (id: number | null) => (id === null ? null : (accountName.get(id) ?? null))

        const csv = buildLedgerCsv(
            entries.map((e) => ({
                ...e,
                // 支払いを分けた支出は、口座を並べる
                fromAccount:
                    e.payments.length > 0
                        ? e.payments.map((p) => `${nameOf(p.accountId) ?? "?"}（${p.amount}）`).join(" + ")
                        : nameOf(e.fromAccountId),
                toAccount: nameOf(e.toAccountId),
            })),
            records.map((r): ExportRecord => {
                const payload = (r.payload ?? {}) as { kind?: string; fromName?: string; toName?: string; place?: string }
                return {
                    provider: r.provider,
                    externalId: r.externalId,
                    date: r.date,
                    amount: r.amount,
                    kind: payload.kind ?? null,
                    fromName: payload.fromName ?? null,
                    toName: payload.toName ?? null,
                    place: payload.place ?? null,
                    state: r.state,
                    entryId: r.entryId,
                    duplicateOfEntryId: r.duplicateOfEntryId,
                    ignored: r.ignoredAt !== null,
                }
            })
        )
        return { success: true, csv, rows: entries.length }
    } catch (error) {
        console.error("[ledger-export:ledger]", error)
        return { success: false, error: "明細を書き出せませんでした" }
    }
}

export async function exportSettingsCsvAction(): Promise<CsvExportResult> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const [accounts, mappings, categories, latest] = await Promise.all([
            prisma.ledgerAccount.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }),
            prisma.ledgerSourceAccountMapping.findMany({ where: { userId, target: "ACCOUNT" }, orderBy: { id: "asc" } }),
            prisma.category.findMany({ where: { userId }, orderBy: [{ order: "asc" }, { id: "asc" }] }),
            prisma.asset.groupBy({ by: ["categoryId"], where: { userId }, _max: { recordedAt: true } }),
        ])
        const categoryName = new Map(categories.map((c) => [c.id, c.name]))
        const recorded = new Map(latest.map((row) => [row.categoryId, row._max.recordedAt]))

        const csv = buildSettingsCsv(
            accounts.map((a) => ({
                ...a,
                mappedNames: mappings.filter((m) => m.accountId === a.id).map((m) => ({ provider: m.provider, name: m.externalName })),
            })),
            categories.map((c) => {
                const recordedAt = recorded.get(c.id)
                return {
                    name: c.name,
                    parentName: c.parentId === null ? null : (categoryName.get(c.parentId) ?? null),
                    hidden: c.hidden,
                    isValuationTarget: c.isValuationTarget,
                    valuationSource: c.valuationSource,
                    zaimAlias: c.valuationAlias,
                    moneyForwardAlias: c.moneyForwardAlias,
                    recordedOn: recordedAt ? getCalendarDayKey(recordedAt) : null,
                }
            }),
            getCalendarDayKey(new Date())
        )
        return { success: true, csv, rows: accounts.length + categories.length }
    } catch (error) {
        console.error("[ledger-export:settings]", error)
        return { success: false, error: "取得元の一覧を書き出せませんでした" }
    }
}
