/**
 * Amazon・楽天市場の注文確認メールを、注文ごとの明細として取り込む（Issue #2200）。定期実行（`scripts/ledger-sync.ts`）から呼ぶ。
 *
 * 1. AIDEから注文確認メールを読む（下限日以降。Zaimからの切り替えならAmazonは31日前から。1度最後まで終えたあとは直近だけ）
 * 2. 取り込み済みの注文・先に手で取り込まれたメール・Zaim経由のAmazonの明細と照らす（`lib/order-mail/records.ts`）
 * 3. 分類して `ReceiptImport` を作り、口座未定の反映待ちで家計簿へ登録する。二重の疑いがあるものは確認待ちで止める
 */
import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { registerImportedReceipt } from "@/lib/ledger-receipt-service"
import { ORDER_MAIL_KEY_PREFIX } from "@/lib/ledger-receipt-status"
import { representativeSnapshot } from "@/lib/linked-detail"
import { fetchOrderMails } from "@/lib/order-mail/fetch"
import { orderShopOf, parseOrderMail, type OrderMailMessage, type ParsedOrder } from "@/lib/order-mail/parse"
import {
    isNearSameAmount,
    judgeAgainstManual,
    loadOrderMailStart,
    mailIdVariants,
    normalizeMailId,
    ORDER_BEFORE_START_REASON,
    ORDER_MAIL_SOURCE,
    ORDER_MAIL_START_SOURCE,
    ORDER_MAIL_UNREADABLE_SOURCE,
    ORDER_NEAR_AMOUNT_REASON,
    orderKey,
    readZaimUsage,
    replayZaimUsage,
    takeZaimMatch,
    type OrderRecordMeta,
    type ZaimAmazonReceipt,
    type ZaimUsage,
} from "@/lib/order-mail/records"
import { BILLING_LAG_DAYS } from "@/lib/ledger-match"
import { inheritDiscountCategory } from "@/lib/receipt-classify"
import { normalizeProductName } from "@/lib/receipt-normalize"
import { buildLinkedClassifyContext, classifyLinkedItems, decideStatus, parsePurchasedAt } from "@/lib/receipt-service"
import { verifyReceipt } from "@/lib/receipt-verify"
import { getCalendarDayKey } from "@/lib/valuation-day"

/** さかのぼりを終えたあとに読む日数。定期実行がしばらく止まっても拾える幅にする */
const LOOKBACK_DAYS = 30
const DAY_MS = 86_400_000

export interface OrderMailSyncResult {
    status: "ok" | "unavailable"
    reason?: string
    created: number
    /** 家計簿へ登録せず、確認待ちで止めた件数 */
    held: number
    /** ほかの経路で取り込み済みなので飛ばした件数 */
    skipped: number
    /** 保存か家計簿への登録に失敗した件数 */
    failed: number
    /** 今回初めて見つけた、読めないメールの件数 */
    newlyUnreadable: number
    /** AIDEが一部のメールを読めなかった */
    partial: boolean
}

/** 下限日。Zaimから最後に取り込んだAmazonの明細の日（無ければ今日）。家計簿の取り込み開始日より前にはしない */
async function decideStart(userId: string, today: string): Promise<string> {
    const [last, user] = await Promise.all([
        prisma.receiptImport.findFirst({
            where: { userId, source: "AMAZON", purchasedAt: { not: null } },
            orderBy: { purchasedAt: "desc" },
            select: { purchasedAt: true },
        }),
        prisma.user.findUnique({ where: { id: userId }, select: { ledgerSourceStartDate: true } }),
    ])
    const start = last?.purchasedAt ? getCalendarDayKey(last.purchasedAt) : today
    const ledgerStart = user?.ledgerSourceStartDate
    return ledgerStart && ledgerStart > start ? ledgerStart : start
}

async function loadZaimAmazon(userId: string, start: string): Promise<ZaimAmazonReceipt[]> {
    const rows = await prisma.receiptImport.findMany({
        where: { userId, source: "AMAZON", purchasedAt: { gte: new Date(new Date(`${start}T00:00:00+09:00`).getTime() - 7 * DAY_MS) } },
        orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
        select: { id: true, purchasedAt: true, totalAmount: true, items: { select: { amount: true } } },
    })
    return rows.map((row) => ({
        id: row.id,
        date: getCalendarDayKey(row.purchasedAt as Date),
        total: row.totalAmount,
        amounts: row.items.map((item) => item.amount),
    }))
}

/** 同じメールを、Morrow・ChatGPTの定期タスクが先に取り込んだ記録 */
async function loadManualImports(userId: string, mailId: string) {
    const records = await prisma.externalPaymentImport.findMany({
        where: { userId, source: "gmail", externalId: { in: mailIdVariants(mailId) } },
        select: { receiptId: true },
    })
    const receipts = await prisma.receiptImport.findMany({
        where: { userId, id: { in: records.map((row) => row.receiptId).filter((id): id is number => id !== null) } },
        select: { id: true, totalAmount: true },
    })
    const totals = new Map(receipts.map((row) => [row.id, row.totalAmount]))
    return records.map((row) => ({ total: row.receiptId === null ? null : (totals.get(row.receiptId) ?? null) }))
}

/** 別のメール（店からの確認など）から手で取り込まれた、金額が同じで日付の近い明細があるか */
async function hasNearManualReceipt(userId: string, date: string, total: number): Promise<boolean> {
    const base = new Date(`${date}T00:00:00+09:00`).getTime()
    const rows = await prisma.receiptImport.findMany({
        where: {
            userId,
            source: "GMAIL",
            totalAmount: total,
            setAsideAt: null,
            purchasedAt: { gte: new Date(base - 4 * DAY_MS), lte: new Date(base + 5 * DAY_MS) },
            // 自動で取り込んだ別の注文は、注文番号が違うので同じ支払いではない
            OR: [{ sourceKey: null }, { NOT: { sourceKey: { startsWith: ORDER_MAIL_KEY_PREFIX } } }],
        },
        select: { purchasedAt: true, totalAmount: true },
    })
    return rows.some((row) => isNearSameAmount({ date, total }, { date: getCalendarDayKey(row.purchasedAt as Date), total: row.totalAmount }))
}

type ClassifyContext = Awaited<ReturnType<typeof buildLinkedClassifyContext>>["context"]

async function classifyOrder(order: ParsedOrder, date: string, context: ClassifyContext) {
    const products = await classifyLinkedItems(
        {
            source: "AMAZON",
            sourceAccountName: order.storeName,
            sourceKey: "",
            storeName: order.storeName,
            purchasedAt: date,
            totalAmount: order.total,
            detailChecks: [],
            items: order.lines
                .filter((line) => !line.adjustment)
                .map((line) => ({
                    sourceZaimMoneyId: 0,
                    rawName: line.name,
                    normalizedName: normalizeProductName(line.name),
                    amount: line.amount,
                    sourceCategoryName: null,
                    sourceGenreName: null,
                    ledgerCategoryId: null,
                    quantity: line.quantity,
                    unitPrice: Math.round(line.amount / line.quantity),
                    discount: 0,
                    detailMissing: false,
                    snapshot: representativeSnapshot(line.name, line.amount),
                })),
        },
        context
    )
    const adjustments = order.lines
        .filter((line) => line.adjustment)
        .map((line) => ({
            ...products[0],
            rawName: line.name,
            normalizedName: normalizeProductName(line.name),
            amount: line.amount,
            quantity: 1,
            unitPrice: line.amount,
            ledgerCategoryId: null,
            categoryName: null,
            genreName: null,
            confidence: 1,
            classifiedBy: "AI" as const,
            receiptDiscount: true,
        }))
    // 送料・値引きの行は、商品のカテゴリがすべて同じときだけ引き継ぐ（混ざっていれば未分類のまま）
    return inheritDiscountCategory([...products.map((item) => ({ ...item, receiptDiscount: false })), ...adjustments])
}

async function saveOrder(
    userId: string,
    mail: OrderMailMessage,
    order: ParsedOrder,
    meta: OrderRecordMeta,
    context: ClassifyContext,
    holdReason: string | null
): Promise<number | null> {
    const purchasedAt = order.purchasedAt ?? meta.date
    const items = await classifyOrder(order, meta.date, context)
    const confidence = items.reduce((min, item) => Math.min(min, item.confidence), 1)
    const verified = verifyReceipt({
        storeName: order.storeName,
        purchasedAt,
        totalAmount: order.total,
        taxIncludedInItems: true,
        confidence,
        items,
    })
    try {
        return await prisma.$transaction(async (tx) => {
            const receipt = await tx.receiptImport.create({
                data: {
                    userId,
                    source: "GMAIL",
                    sourceKey: ORDER_MAIL_KEY_PREFIX + orderKey(order),
                    status: holdReason ? "REVIEW_REQUIRED" : decideStatus(verified),
                    storeName: order.storeName.slice(0, 191),
                    purchasedAt: parsePurchasedAt(purchasedAt),
                    totalAmount: order.total,
                    confidence,
                    memo: `注文番号 ${order.orderNumber}`,
                    items: {
                        create: items.map((item, index) => ({
                            order: index,
                            rawName: item.rawName,
                            normalizedName: item.normalizedName,
                            quantity: item.quantity,
                            unitPrice: item.unitPrice,
                            amount: item.amount,
                            discount: item.discount,
                            ledgerCategoryId: item.ledgerCategoryId,
                            categoryName: item.categoryName,
                            genreName: item.genreName,
                            confidence: item.confidence,
                            classifiedBy: item.classifiedBy,
                        })),
                    },
                },
                select: { id: true },
            })
            await tx.externalPaymentImport.create({
                data: {
                    userId,
                    source: ORDER_MAIL_SOURCE,
                    externalId: orderKey(order),
                    receiptId: receipt.id,
                    threadId: mail.threadId,
                    subject: mail.subject,
                    rawSender: mail.from.slice(0, 191),
                    // messageId は接頭辞つきのまま残す（「Morrowでメールを開く」に使う）
                    sourceMetadata: { ...meta, messageId: mail.id },
                    skipReason: holdReason,
                },
            })
            return receipt.id
        })
    } catch (error) {
        // 同時に走ったもう一方が先に入れたときは、一意制約で丸ごと取り消される
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null
        throw error
    }
}

/** 入れないと決めた注文も記録し、次から判定し直さない */
async function recordSkipped(
    userId: string,
    order: ParsedOrder,
    meta: OrderRecordMeta,
    reason: string,
    zaim: ZaimUsage | null
): Promise<void> {
    await prisma.externalPaymentImport.createMany({
        data: [{ userId, source: ORDER_MAIL_SOURCE, externalId: orderKey(order), sourceMetadata: { ...meta, ...(zaim ? { zaim: { ...zaim } } : {}) }, skipReason: reason }],
        skipDuplicates: true,
    })
}

export async function syncOrderMails(userId: string, now = new Date()): Promise<OrderMailSyncResult> {
    const result: OrderMailSyncResult = { status: "ok", created: 0, held: 0, skipped: 0, failed: 0, newlyUnreadable: 0, partial: false }
    const today = getCalendarDayKey(now)
    const startRow = await prisma.externalPaymentImport.findFirst({
        where: { userId, source: ORDER_MAIL_START_SOURCE },
        select: { sourceMetadata: true },
    })
    const savedStart = await loadOrderMailStart(prisma, userId)
    const start = savedStart ?? (await decideStart(userId, today))
    const caughtUp = (startRow?.sourceMetadata as { caughtUp?: boolean } | null)?.caughtUp === true
    // Amazonは下限日より前に注文して、まだZaimに届いていない分があるので、請求の遅れの幅だけ前から読む
    const lookback = getCalendarDayKey(new Date(new Date(`${start}T00:00:00+09:00`).getTime() - BILLING_LAG_DAYS * DAY_MS))
    const zaimAmazon = await loadZaimAmazon(userId, lookback)
    // Zaim経由のAmazonが無ければ切り替えではないので、前にはさかのぼらない
    const floor = zaimAmazon.length > 0 ? lookback : start
    const recent = getCalendarDayKey(new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS))
    const fetched = await fetchOrderMails(caughtUp && recent > floor ? recent : floor)
    if (fetched.status === "unavailable") return { ...result, status: "unavailable", reason: fetched.reason }
    result.partial = fetched.partial
    // 実際に読めたので、ここから先はZaim経由のAmazonを取り込まない（`importLinkedReceipts` がこの記録を見る）
    if (savedStart === null) {
        await prisma.externalPaymentImport.create({ data: { userId, source: ORDER_MAIL_START_SOURCE, externalId: start } })
    }

    const mails = fetched.messages
        .filter((mail) => {
            const shop = orderShopOf(mail)
            return shop !== null && getCalendarDayKey(new Date(mail.receivedAt)) >= (shop === "amazon" ? floor : start)
        })
        .sort((a, b) => a.receivedAt - b.receivedAt)
    const records = await prisma.externalPaymentImport.findMany({
        where: { userId, source: ORDER_MAIL_SOURCE },
        orderBy: { id: "asc" },
        select: { externalId: true, sourceMetadata: true },
    })
    const known = new Set(records.map((row) => row.externalId))
    replayZaimUsage(
        zaimAmazon,
        records.flatMap((row) => readZaimUsage(row.sourceMetadata) ?? [])
    )
    let context: ClassifyContext | null = null

    for (const mail of mails) {
        const parsed = parseOrderMail(mail)
        if (!parsed) continue
        const mailId = normalizeMailId(mail.id)
        if (parsed.unreadable) {
            const added = await prisma.externalPaymentImport.createMany({
                data: [{ userId, source: ORDER_MAIL_UNREADABLE_SOURCE, externalId: mailId.slice(0, 191), skipReason: "注文メールを読み取れませんでした" }],
                skipDuplicates: true,
            })
            result.newlyUnreadable += added.count
        }
        if (parsed.orders.every((order) => known.has(orderKey(order)))) continue
        // 照合はメールの注文全体で行う（取り込み済みの注文が、手で取り込まれた記録を1件使っていることがある）
        const manual = judgeAgainstManual(
            parsed.orders.map((order) => order.total),
            await loadManualImports(userId, mailId)
        )
        for (const [index, order] of parsed.orders.entries()) {
            const key = orderKey(order)
            if (known.has(key)) continue
            const date = order.purchasedAt?.slice(0, 10) ?? getCalendarDayKey(new Date(mail.receivedAt))
            const meta: OrderRecordMeta = { mailId, date, total: order.total }
            try {
                let zaim: ZaimUsage | null = null
                const skipReason =
                    order.total <= 0
                        ? "支払額が0円の注文"
                        : manual[index] === "skip"
                          ? "同じメールから取り込み済み"
                          : order.shop === "amazon" && (zaim = takeZaimMatch(order, date, zaimAmazon))
                            ? "Zaim経由で取り込み済み"
                            : null
                if (skipReason) {
                    await recordSkipped(userId, order, meta, skipReason, zaim)
                    known.add(key)
                    result.skipped += 1
                    continue
                }
                const holdReason =
                    manual[index] === "hold" || (await hasNearManualReceipt(userId, date, order.total))
                        ? ORDER_NEAR_AMOUNT_REASON
                        : getCalendarDayKey(new Date(mail.receivedAt)) < start
                          ? ORDER_BEFORE_START_REASON
                          : null
                context ??= (await buildLinkedClassifyContext(userId, [])).context
                const receiptId = await saveOrder(userId, mail, order, meta, context, holdReason)
                known.add(key)
                if (receiptId === null) continue
                result.created += 1
                if (holdReason) {
                    result.held += 1
                    continue
                }
                const registered = await registerImportedReceipt(userId, receiptId, { leaveUnreviewed: true })
                // 付け先の候補が複数あるものは未登録のまま残り、レシート一覧から人が選ぶ
                if (registered.result === "choose") result.held += 1
            } catch (error) {
                console.error("注文メールの明細の保存・登録に失敗しました", error instanceof Error ? error.name : "unknown")
                result.failed += 1
            }
        }
    }

    if (!caughtUp && !fetched.partial && result.failed === 0) {
        await prisma.externalPaymentImport.updateMany({
            where: { userId, source: ORDER_MAIL_START_SOURCE },
            data: { sourceMetadata: { caughtUp: true } },
        })
    }
    return result
}

/** 定期実行のログに出す1行。品名・金額・注文番号は載せない */
export function describeOrderMailSync(result: OrderMailSyncResult): string {
    if (result.status === "unavailable") return `注文メール: 見送り（${result.reason}）`
    const parts = [
        result.created > 0 ? `新しく ${result.created}件` : null,
        result.held > 0 ? `うち確認待ち ${result.held}件` : null,
        result.skipped > 0 ? `取り込み済みなどで飛ばした ${result.skipped}件` : null,
        result.failed > 0 ? `失敗 ${result.failed}件` : null,
        result.newlyUnreadable > 0 ? `読めないメール ${result.newlyUnreadable}通` : null,
        result.partial ? "一部のメールを読めませんでした" : null,
    ].filter((part): part is string => part !== null)
    return `注文メール: ${parts.length ? parts.join("・") : "新しい注文はありません"}`
}
