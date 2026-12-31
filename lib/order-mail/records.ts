/**
 * 注文メールの取り込みの記録と、二重に入れないための照合（Issue #2200）。
 *
 * 記録は `ExternalPaymentImport` に持つ。`gmail` の記録とは `source` を分ける。`gmail` の側は、レシートを消すと
 * 取り込み直せる（#1440）が、こちらは自動で毎回読むので、**消した注文も取り込み済みとして扱う**。
 */
import type { Prisma, PrismaClient } from "@prisma/client"
import { BILLING_LAG_DAYS, daysAfter, EMAIL_DATE_TOLERANCE_DAYS } from "@/lib/ledger-match"
import type { ParsedOrder } from "@/lib/order-mail/parse"

/** 注文1件の記録。`externalId` は `<通販>:<注文番号>` */
export const ORDER_MAIL_SOURCE = "order-mail"
/** さかのぼる下限日の記録（1件だけ）。初めてメールを読めたときに保存し、以後は動かさない */
export const ORDER_MAIL_START_SOURCE = "order-mail-start"
/** 読めなかったメールの記録。同じメールを何度も通知しないために使う */
export const ORDER_MAIL_UNREADABLE_SOURCE = "order-mail-unreadable"

export const ORDER_NEAR_AMOUNT_REASON = "金額が同じで日付の近い取り込みがあります。同じ注文でないか確認してください"
export const ORDER_BEFORE_START_REASON = "注文メールへ切り替える前の注文です。Zaimから取り込んだ明細と同じでないか確認してください"

type Db = PrismaClient | Prisma.TransactionClient

/** 注文の記録の `sourceMetadata` */
export interface OrderRecordMeta {
    /** 接頭辞を外したメールid */
    mailId: string
    date: string
    total: number
}

export function readOrderMeta(value: unknown): OrderRecordMeta | null {
    const meta = value as Partial<OrderRecordMeta> | null
    return meta && typeof meta.mailId === "string" && typeof meta.date === "string" && typeof meta.total === "number"
        ? { mailId: meta.mailId, date: meta.date, total: meta.total }
        : null
}

/** メールidを比べる形にする。AIDEは主アカウントのidに `main~` を付け、ChatGPTのGmail連携は付けない */
export function normalizeMailId(id: string): string {
    return id.trim().replace(/^main~/, "")
}

/** 取り込みの記録から、Morrowで開くメールのidを返す。メール以外から取り込んだなら undefined */
export function sourceMailId(record: { source: string; externalId: string; sourceMetadata: unknown }): string | undefined {
    if (record.source === "gmail") return record.externalId
    if (record.source !== ORDER_MAIL_SOURCE) return undefined
    const messageId = (record.sourceMetadata as { messageId?: unknown } | null)?.messageId
    return typeof messageId === "string" ? messageId : undefined
}

/** 同じメールが `gmail` の記録で取りうるid */
export function mailIdVariants(id: string): string[] {
    const plain = normalizeMailId(id)
    return [plain, `main~${plain}`]
}

export function orderKey(order: Pick<ParsedOrder, "shop" | "orderNumber">): string {
    return `${order.shop}:${order.orderNumber}`
}

/** 初めてメールを読めたあとは下限日を返す。まだなら null */
export async function loadOrderMailStart(db: Db, userId: string): Promise<string | null> {
    const row = await db.externalPaymentImport.findFirst({
        where: { userId, source: ORDER_MAIL_START_SOURCE },
        orderBy: { id: "asc" },
        select: { externalId: true },
    })
    return row?.externalId ?? null
}

/* ───────────── 自動の取り込みの側 ───────────── */

/** 同じメールから、Morrow・ChatGPTの定期タスクが先に取り込んだ記録 */
export interface ManualImport {
    /** 取り込んだ明細の金額。明細を消した・作らなかったなら null */
    total: number | null
}

/**
 * 先に取り込まれた同じメールと照らし、注文ごとの扱いを決める。
 * - 合計が全注文の合計と同じなら、1件にまとめて取り込み済み
 * - 金額が同じ記録があれば、その注文は取り込み済み（記録1件につき注文1件）
 * - 消した記録があるか分からない残りは入れない。金額の違う記録だけなら確認待ちにする
 */
export function judgeAgainstManual(orderTotals: readonly number[], imports: readonly ManualImport[]): ("new" | "skip" | "hold")[] {
    if (imports.length === 0) return orderTotals.map(() => "new")
    const rest = imports.map((row) => row.total)
    const whole = orderTotals.reduce((sum, total) => sum + total, 0)
    if (rest.includes(whole)) return orderTotals.map(() => "skip")
    const leftover = rest.includes(null) ? "skip" : "hold"
    return orderTotals.map((total) => {
        const index = rest.indexOf(total)
        if (index < 0) return leftover
        rest.splice(index, 1)
        return "skip"
    })
}

/** Zaim経由で取り込み済みのAmazonの明細 */
export interface ZaimAmazonReceipt {
    id: number
    date: string
    total: number | null
    amounts: number[]
}

/**
 * Zaim経由で取り込み済みの注文か。明細の日付は決済日なので、注文の3日前〜31日後を見る。
 * 同じ日の注文は1件にまとまっていることがあるため、合計のほか、商品の金額がすべて含まれているかでも照らす。
 * 当たった分は `receipts` から取り除き、同じ金額の別の注文に二度使わない。
 * 使った分を返すので、注文の記録へ残して次の実行で `replayZaimUsage` に渡す。当たらなければ null。
 */
export function takeZaimMatch(order: Pick<ParsedOrder, "total" | "lines">, date: string, receipts: ZaimAmazonReceipt[]): ZaimUsage | null {
    const products = order.lines.filter((line) => !line.adjustment).map((line) => line.amount)
    for (const receipt of receipts) {
        const lag = daysAfter(date, receipt.date)
        if (lag < -EMAIL_DATE_TOLERANCE_DAYS || lag > BILLING_LAG_DAYS) continue
        if (receipt.total === order.total) {
            const usage = { receiptId: receipt.id, amounts: null }
            consumeZaim(receipts, usage)
            return usage
        }
        const rest = [...receipt.amounts]
        const contained = products.every((amount) => {
            const index = rest.indexOf(amount)
            if (index < 0) return false
            rest.splice(index, 1)
            return true
        })
        if (contained) {
            const usage = { receiptId: receipt.id, amounts: products }
            consumeZaim(receipts, usage)
            return usage
        }
    }
    return null
}

/** 注文がZaimの明細のどこを使ったか。`amounts` が null なら明細まるごと */
export interface ZaimUsage {
    receiptId: number
    amounts: number[] | null
}

/** 注文の記録の `sourceMetadata.zaim` を読む */
export function readZaimUsage(value: unknown): ZaimUsage | null {
    const usage = (value as { zaim?: Partial<ZaimUsage> } | null)?.zaim
    if (!usage || typeof usage.receiptId !== "number") return null
    const amounts = Array.isArray(usage.amounts) ? usage.amounts.filter((amount) => typeof amount === "number") : null
    return { receiptId: usage.receiptId, amounts }
}

function consumeZaim(receipts: ZaimAmazonReceipt[], usage: ZaimUsage): void {
    const index = receipts.findIndex((receipt) => receipt.id === usage.receiptId)
    if (index < 0) return
    if (usage.amounts === null) {
        receipts.splice(index, 1)
        return
    }
    const receipt = receipts[index]
    const rest = [...receipt.amounts]
    for (const amount of usage.amounts) {
        const at = rest.indexOf(amount)
        if (at >= 0) rest.splice(at, 1)
    }
    receipt.amounts = rest
    receipt.total = null
}

/** 前の実行までに注文が使った分を、Zaimの明細の候補から取り除く */
export function replayZaimUsage(receipts: ZaimAmazonReceipt[], usages: readonly ZaimUsage[]): void {
    for (const usage of usages) consumeZaim(receipts, usage)
}

/** 金額が同じで、日付が前後3日以内か */
export function isNearSameAmount(a: { date: string; total: number | null }, b: { date: string; total: number | null }): boolean {
    return a.total !== null && a.total === b.total && Math.abs(daysAfter(a.date, b.date)) <= EMAIL_DATE_TOLERANCE_DAYS
}

/* ───────────── Morrow・ChatGPTの定期タスクの側（`importPayment`） ───────────── */

export interface ImportedOrder extends OrderRecordMeta {
    receiptId: number
}

/**
 * `importPayment` に届いたメールの明細を、自動で取り込んだ注文と照らす。`orders` は明細が残っている注文だけ
 * （消した注文は、人がMorrowから取り込み直せる）。
 */
export function judgeAgainstOrders(
    input: { mailId: string; date: string; amount: number | null },
    orders: readonly ImportedOrder[]
): { duplicate: number | null; needsCheck: boolean } {
    const mailId = normalizeMailId(input.mailId)
    const sameMail = orders.filter((order) => order.mailId === mailId)
    if (sameMail.length > 0) {
        const same = sameMail.find((order) => order.total === input.amount)
        const whole = sameMail.reduce((sum, order) => sum + order.total, 0)
        if (same || input.amount === null || input.amount === whole) return { duplicate: (same ?? sameMail[0]).receiptId, needsCheck: false }
        // 自動で読めなかった残りの注文かもしれないので、断らずに確かめてもらう
        return { duplicate: null, needsCheck: true }
    }
    return { duplicate: null, needsCheck: orders.some((order) => isNearSameAmount(order, { date: input.date, total: input.amount })) }
}

/** 自動で取り込み、明細が残っている注文 */
export async function loadImportedOrders(db: Db, userId: string): Promise<ImportedOrder[]> {
    const records = await db.externalPaymentImport.findMany({
        where: { userId, source: ORDER_MAIL_SOURCE, receiptId: { not: null } },
        select: { receiptId: true, sourceMetadata: true },
    })
    const alive = await db.receiptImport.findMany({
        where: { userId, id: { in: records.map((row) => row.receiptId as number) } },
        select: { id: true },
    })
    const aliveIds = new Set(alive.map((row) => row.id))
    return records.flatMap((row) => {
        const meta = readOrderMeta(row.sourceMetadata)
        return meta && aliveIds.has(row.receiptId as number) ? [{ ...meta, receiptId: row.receiptId as number }] : []
    })
}
