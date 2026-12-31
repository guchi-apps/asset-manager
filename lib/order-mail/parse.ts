/**
 * 通販の注文確認メールの本文を、注文ごとの商品と支払額にする（Issue #2200）。DBに触らない純粋な関数。
 *
 * 対象はAmazonの「注文済み」と、楽天市場の自動配信「注文内容ご確認」の2種類。書式は `docs/receipt-import.md`。
 * 読み違えるより止める方針で、注文番号・商品・支払額のどれかが読めない注文は返さず `unreadable` を立てる。
 */

export type OrderShop = "amazon" | "rakuten"

export interface OrderMailMessage {
    /** AIDEのメールid（Morrowが `gmailMessageId` に使う値と同じ） */
    id: string
    threadId: string | null
    from: string
    subject: string
    /** 受信日時（エポックミリ秒） */
    receivedAt: number
    text: string | null
}

export interface OrderLine {
    name: string
    quantity: number
    /** 数量ぶんの金額（円）。値引き・ポイント利用の行はマイナス */
    amount: number
    /** 商品ではなく、支払額に合わせるために足した行 */
    adjustment: boolean
}

export interface ParsedOrder {
    shop: OrderShop
    orderNumber: string
    storeName: string
    /** 購入日時（JST）。`YYYY-MM-DD` か `YYYY-MM-DDTHH:mm`。読めなければ null（受信日で補う） */
    purchasedAt: string | null
    /** 実際の支払額（円）。全額ポイント払いは 0 */
    total: number
    lines: OrderLine[]
}

export interface ParsedOrderMail {
    orders: ParsedOrder[]
    /** 読めない注文が1件でもあった */
    unreadable: boolean
}

const SHIPPING_LINE = "送料"
const EXTRA_LINE = "送料・手数料"
const DISCOUNT_LINE = "値引き・ポイント利用"

function senderAddress(from: string): string {
    return (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()
}

/** 注文確認メールか。発送・配達・店からのメールは null（AIDE側でも絞るが、ここでも確かめる） */
export function orderShopOf(mail: Pick<OrderMailMessage, "from" | "subject">): OrderShop | null {
    const address = senderAddress(mail.from)
    if (address === "auto-confirm@amazon.co.jp" && mail.subject.trim().startsWith("注文済み")) return "amazon"
    if (address === "order@rakuten.co.jp" && mail.subject.includes("注文内容ご確認")) return "rakuten"
    return null
}

function yen(value: string): number {
    return Number(value.replace(/,/g, ""))
}

function sumAmounts(lines: readonly { amount: number }[]): number {
    return lines.reduce((sum, line) => sum + line.amount, 0)
}

/** 商品の合計と支払額の差を行にして、合計を支払額に合わせる */
function withAdjustments(products: OrderLine[], total: number, shipping = 0): OrderLine[] {
    const lines = [...products]
    const add = (name: string, amount: number) => {
        if (amount !== 0) lines.push({ name, quantity: 1, amount, adjustment: true })
    }
    add(SHIPPING_LINE, shipping)
    const gap = total - sumAmounts(lines)
    add(gap > 0 ? EXTRA_LINE : DISCOUNT_LINE, gap)
    return lines
}

const AMAZON_ITEM = /^\* (.+)\n\s*数量:\s*(\d+)\s*\n\s*([\d,]+)\s*JPY\s*$/gm

function parseAmazonOrder(block: string): ParsedOrder | null {
    const orderNumber = /^\s*([\dD]\d{2}-\d{7}-\d{7})/.exec(block)?.[1]
    const totalText = /^\s*合計\s*\n\s*([\d,]+)\s*JPY\s*$/m.exec(block)?.[1]
    if (!orderNumber || totalText === undefined) return null
    const total = yen(totalText)
    const items = [...block.matchAll(AMAZON_ITEM)].map((m) => ({ name: m[1].trim(), quantity: Number(m[2]), price: yen(m[3]) }))
    // 商品の行（`* `）の数と読めた数が違うときは、読み落としを値引き・送料と取り違えるので止める
    const marked = block.match(/^\* /gm)?.length ?? 0
    if (items.length === 0 || items.length !== marked || items.some((item) => item.quantity < 1)) return null
    // 数量が2以上の実物が無く、印字が1個ぶんか数量ぶんか分からない。支払額に近くなる方で読む
    const printed = items.reduce((sum, item) => sum + item.price, 0)
    const multiplied = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    const perUnit = Math.abs(total - multiplied) < Math.abs(total - printed)
    const products = items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        amount: perUnit ? item.price * item.quantity : item.price,
        adjustment: false,
    }))
    return { shop: "amazon", orderNumber, storeName: "Amazon.co.jp", purchasedAt: null, total, lines: withAdjustments(products, total) }
}

function parseAmazon(text: string): ParsedOrderMail {
    const blocks = text.split(/^\s*注文番号\s*$/m).slice(1)
    const orders = blocks.map(parseAmazonOrder)
    return {
        orders: orders.filter((order): order is ParsedOrder => order !== null),
        unreadable: blocks.length === 0 || orders.includes(null),
    }
}

const RAKUTEN_PRICE = /^\s*価格\s*([\d,]+)\(円\)\s*x\s*([\d,]+)\(個\)\s*=\s*([\d,]+)\(円\)/
const RAKUTEN_SEPARATOR = /^[-*=\s]*$/

/** `[商品]` から `****` までの商品。商品名は価格の行までの最初の行で、続く選択肢の行は捨てる */
function parseRakutenProducts(section: string): OrderLine[] | null {
    const products: OrderLine[] = []
    let name: string | null = null
    for (const line of section.split("\n")) {
        if (/^\*{5,}/.test(line)) break
        const price = RAKUTEN_PRICE.exec(line)
        if (price) {
            if (!name) return null
            products.push({ name, quantity: yen(price[2]), amount: yen(price[3]), adjustment: false })
            name = null
        } else if (/^\s*価格/.test(line)) {
            return null
        } else if (name === null && !RAKUTEN_SEPARATOR.test(line) && !line.trim().startsWith("※")) {
            name = line.trim()
        }
    }
    return products.length > 0 ? products : null
}

function parseRakuten(text: string): ParsedOrderMail {
    const unreadable: ParsedOrderMail = { orders: [], unreadable: true }
    const orderNumber = /^\[受注番号\]\s*(\d+-\d+-\d+)/m.exec(text)?.[1]
    const shopName = /^\[ショップ名\]\s*(.+?)(?:\s*\(39ショップ\))?\s*$/m.exec(text)?.[1]
    const totals = [...text.matchAll(/^\s*支払い金額\s*([\d,]+)\(円\)/gm)].map((m) => yen(m[1]))
    if (!orderNumber || !shopName || totals.length !== 1) return unreadable
    // 届け先が複数なら `[商品]` も複数ある
    const sections = text.split(/^\[商品\]\s*$/m).slice(1).map(parseRakutenProducts)
    if (sections.length === 0 || sections.includes(null)) return unreadable
    const shipping = [...text.matchAll(/^\s*送料計\s*([\d,]+)\(円\)/gm)].reduce((sum, m) => sum + yen(m[1]), 0)
    const ordered = /^\[日時\]\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/m.exec(text)
    return {
        orders: [
            {
                shop: "rakuten",
                orderNumber,
                // カード明細の店名が「楽天市場」でもショップ名でも、同じ店とみなせる形にする（`isSameStore`）
                storeName: `楽天市場 ${shopName}`,
                purchasedAt: ordered ? `${ordered[1]}T${ordered[2]}` : null,
                total: totals[0],
                lines: withAdjustments(sections.flatMap((section) => section ?? []), totals[0], shipping),
            },
        ],
        unreadable: false,
    }
}

/** 注文確認メールを読む。対象外のメールは null */
export function parseOrderMail(mail: OrderMailMessage): ParsedOrderMail | null {
    const shop = orderShopOf(mail)
    if (!shop) return null
    const text = mail.text?.replace(/\r\n?/g, "\n")
    if (!text) return { orders: [], unreadable: true }
    switch (shop) {
        case "amazon":
            return parseAmazon(text)
        case "rakuten":
            return parseRakuten(text)
    }
}
