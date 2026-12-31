/**
 * TSVで取り込んだスマートレシートの記録（Issue #2206）。`ReceiptImport` を消しても残し、
 * TSVの読み直しとZaim側の取り込みの両方が「もう入れた」の判定に使う。
 */

import { prisma } from "@/lib/prisma"

export const SMART_RECEIPT_TSV_SOURCE = "smart-receipt-tsv"
export const SMART_RECEIPT_TSV_KEY_PREFIX = "srtsv:"

/** 記録の `sourceMetadata` */
export interface SmartReceiptRecordMeta {
    date: string
    total: number
}

export function readRecordMeta(value: unknown): SmartReceiptRecordMeta | null {
    const meta = value as Partial<SmartReceiptRecordMeta> | null
    return meta && typeof meta.date === "string" && typeof meta.total === "number"
        ? { date: meta.date, total: meta.total }
        : null
}

/** TSVで取り込んだことのある日（YYYY-MM-DD） */
export async function loadSmartReceiptTsvDates(userId: string): Promise<Set<string>> {
    const rows = await prisma.externalPaymentImport.findMany({
        where: { userId, source: SMART_RECEIPT_TSV_SOURCE },
        select: { sourceMetadata: true },
    })
    return new Set(rows.map((row) => readRecordMeta(row.sourceMetadata)?.date).filter((date): date is string => Boolean(date)))
}
