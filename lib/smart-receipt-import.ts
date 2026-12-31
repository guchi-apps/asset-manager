/**
 * スマートレシートのTSVを取り込む（Issue #2206）。重複の判定と記録、分類、`ReceiptImport` の作成まで。
 * 家計簿への登録はZaim経由と同じ `registerLinkedReceipts`（取り込み開始日以降だけ）が行う。
 */

import { prisma } from "@/lib/prisma"
import { Prisma } from "@prisma/client"
import {
    buildLinkedClassifyContext,
    classifyLinkedItems,
    decideStatus,
    DELETED_LINKED_IMPORT_SOURCE,
    parsePurchasedAt,
} from "@/lib/receipt-service"
import { normalizeProductName } from "@/lib/receipt-normalize"
import { verifyReceipt } from "@/lib/receipt-verify"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { representativeSnapshot } from "@/lib/linked-detail"
import {
    judgeSmartReceipts,
    parseSmartReceiptTsv,
    type ExistingSmartReceipt,
    type SmartReceipt,
    type SmartReceiptState,
} from "@/lib/smart-receipt-tsv"
import {
    readRecordMeta,
    SMART_RECEIPT_TSV_KEY_PREFIX,
    SMART_RECEIPT_TSV_SOURCE,
} from "@/lib/smart-receipt-records"

export type SmartReceiptPreviewRow = SmartReceipt & { state: SmartReceiptState }

async function loadKnown(userId: string): Promise<Map<string, "imported" | "deleted">> {
    const records = await prisma.externalPaymentImport.findMany({
        where: { userId, source: SMART_RECEIPT_TSV_SOURCE },
        select: { externalId: true, receiptId: true },
    })
    const alive = await prisma.receiptImport.findMany({
        where: { userId, id: { in: records.map((r) => r.receiptId).filter((id): id is number => id !== null) } },
        select: { id: true },
    })
    const aliveIds = new Set(alive.map((r) => r.id))
    return new Map(
        records.map((r) => [r.externalId, r.receiptId !== null && aliveIds.has(r.receiptId) ? "imported" : "deleted"])
    )
}

async function loadExisting(userId: string): Promise<ExistingSmartReceipt[]> {
    const [receipts, deleted] = await Promise.all([
        prisma.receiptImport.findMany({
            where: { userId, source: "SMART_RECEIPT" },
            select: { sourceKey: true, purchasedAt: true, totalAmount: true },
        }),
        prisma.externalPaymentImport.findMany({
            where: { userId, source: DELETED_LINKED_IMPORT_SOURCE },
            select: { receiptId: true, sourceMetadata: true },
        }),
    ])
    const rows: ExistingSmartReceipt[] = receipts
        .filter((r) => !r.sourceKey?.startsWith(SMART_RECEIPT_TSV_KEY_PREFIX) && r.purchasedAt && r.totalAmount !== null)
        .map((r) => ({ date: getCalendarDayKey(r.purchasedAt as Date), total: r.totalAmount as number, deleted: false }))
    // 削除の記録は明細ごとに1件あるので、取り込み単位へまとめる
    const byReceipt = new Map(deleted.map((r) => [r.receiptId, readRecordMeta(r.sourceMetadata)]))
    for (const meta of byReceipt.values()) if (meta) rows.push({ ...meta, deleted: true })
    return rows
}

/** ファイルの中身を読み、レシートごとに取り込めるかを付けて、新しい順に返す */
export async function previewSmartReceipts(userId: string, text: string): Promise<SmartReceiptPreviewRow[]> {
    const receipts = parseSmartReceiptTsv(text)
    const [known, existing, user] = await Promise.all([
        loadKnown(userId),
        loadExisting(userId),
        prisma.user.findUnique({ where: { id: userId }, select: { ledgerSourceStartDate: true } }),
    ])
    const states = judgeSmartReceipts(receipts, known, existing, user?.ledgerSourceStartDate ?? null)
    return receipts
        .map((receipt) => ({ ...receipt, state: states.get(receipt.key) as SmartReceiptState }))
        .sort((a, b) => b.date.localeCompare(a.date))
}

/** 1件取り込む。取り込み済み・削除済みは何もせず false を返す（画面の状態に頼らずここで確かめる） */
export async function importSmartReceipt(userId: string, text: string, key: string): Promise<boolean> {
    const receipt = (await previewSmartReceipts(userId, text)).find((row) => row.key === key)
    if (!receipt || receipt.state === "imported" || receipt.state === "deleted") return false

    const { context } = await buildLinkedClassifyContext(userId, [])
    const items = await classifyLinkedItems(
        {
            source: "SMART_RECEIPT",
            sourceAccountName: "スマートレシート",
            sourceKey: SMART_RECEIPT_TSV_KEY_PREFIX + receipt.key,
            storeName: receipt.storeName,
            purchasedAt: receipt.date,
            totalAmount: receipt.total,
            detailChecks: [],
            items: receipt.items.map((item) => ({
                sourceZaimMoneyId: 0,
                rawName: item.name,
                normalizedName: normalizeProductName(item.name),
                amount: item.amount,
                sourceCategoryName: item.category,
                sourceGenreName: null,
                ledgerCategoryId: null,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                discount: item.discount,
                detailMissing: false,
                snapshot: representativeSnapshot(item.name, item.amount),
            })),
        },
        context
    )
    const confidence = items.reduce((min, item) => Math.min(min, item.confidence), 1)
    const status = decideStatus(
        verifyReceipt({
            storeName: receipt.storeName,
            purchasedAt: receipt.date,
            totalAmount: receipt.total,
            taxIncludedInItems: true,
            confidence,
            items,
        })
    )

    try {
        await prisma.$transaction(async (tx) => {
            const created = await tx.receiptImport.create({
                data: {
                    userId,
                    source: "SMART_RECEIPT",
                    status,
                    sourceKey: SMART_RECEIPT_TSV_KEY_PREFIX + receipt.key,
                    storeName: receipt.storeName,
                    storePhone: receipt.phone,
                    purchasedAt: parsePurchasedAt(receipt.date),
                    totalAmount: receipt.total,
                    confidence,
                    items: {
                        create: items.map((item, order) => ({
                            order,
                            rawName: item.rawName,
                            normalizedName: item.normalizedName,
                            quantity: item.quantity,
                            unitPrice: item.unitPrice,
                            amount: item.amount,
                            discount: item.discount,
                            ledgerCategoryId: item.ledgerCategoryId,
                            genreName: item.genreName,
                            categoryName: item.categoryName,
                            confidence: item.confidence,
                            classifiedBy: item.classifiedBy,
                        })),
                    },
                },
            })
            await tx.externalPaymentImport.create({
                data: {
                    userId,
                    source: SMART_RECEIPT_TSV_SOURCE,
                    externalId: receipt.key,
                    receiptId: created.id,
                    sourceMetadata: { date: receipt.date, total: receipt.total },
                },
            })
        })
    } catch (error) {
        // 二重に押した・別の端末が先に入れたときは、一意制約で丸ごと取り消される
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false
        throw error
    }
    return true
}
