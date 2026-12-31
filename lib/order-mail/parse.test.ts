import assert from "node:assert/strict"
import { test } from "node:test"

import { orderShopOf, parseOrderMail, type OrderMailMessage } from "./parse"

const AMAZON = { from: '"Amazon.co.jp" <auto-confirm@amazon.co.jp>', subject: "注文済み: 「架空のノート...」" }
const RAKUTEN = { from: '"楽天市場" <order@rakuten.co.jp>', subject: "【楽天市場】注文内容ご確認（自動配信メール）" }

function mail(base: { from: string; subject: string }, text: string | null): OrderMailMessage {
    return { id: "main~abc", threadId: null, receivedAt: Date.UTC(2026, 0, 5), text, ...base }
}

function amazonOrder(number: string, items: [string, number, string][], total: string, note = ""): string {
    const lines = items.map(([name, quantity, price]) => `* ${name}\n  数量: ${quantity}\n  ${price} JPY\n`).join("\n")
    return `1月9日に到着予定\n\n架空 - 東京都\n\n注文番号\n${number}\n\n\n注文内容の表示と変更\nhttps://example.com/?orderID=${number}\n\n${lines}\n\n\n合計\n${total} JPY\n\n${note}\n`
}

function rakuten(options: { products?: string; shipping?: string; total?: string; extra?: string } = {}): string {
    const products = options.products ?? "架空のケーブル 1m\n色：黒\n価格  500(円) x 2(個) = 1,000(円) ※10%税込"
    return [
        "[ショップ名]   架空商店 (39ショップ)",
        "※39ショップの表示は購入時点での情報です。",
        "==========",
        "[お届け先]   架空 太郎 様",
        "[商品]",
        products,
        "*********************************************************************",
        `送料計      ${options.shipping ?? "0"}(円) `,
        ...(options.extra ? [options.extra] : []),
        `支払い金額     ${options.total ?? "1,000"}(円)`,
        "---------------------------------------------------------------------",
        "[受注番号] 123456-20260105-0000000001",
        "[日時]     2026-01-05 17:56:04",
    ].join("\r\n")
}

test("注文確認メールだけを対象にする", () => {
    assert.equal(orderShopOf(AMAZON), "amazon")
    assert.equal(orderShopOf(RAKUTEN), "rakuten")
    for (const other of [
        { from: "shipment-tracking@amazon.co.jp", subject: "発送済み：「架空のノート...」" },
        { from: "auto-confirm@amazon.co.jp", subject: "配達済み: 「架空のノート...」" },
        { from: "架空商店 <kaku@shop.rakuten.co.jp>", subject: "ご注文ありがとうございます 注文内容ご確認" },
        { from: '"auto-confirm@amazon.co.jp" <x@example.com>', subject: "注文済み" },
    ]) {
        assert.equal(orderShopOf(other), null)
        assert.equal(parseOrderMail(mail(other, "本文")), null)
    }
})

test("Amazon: 1通の複数の注文を、注文番号ごとに分ける", () => {
    const text =
        amazonOrder("111-1111111-1111111", [["架空のノート", 1, "590"], ["架空のペン", 1, "1,410"]], "2,000") +
        amazonOrder("222-2222222-2222222", [["架空の椅子", 1, "8000"]], "8000")
    const parsed = parseOrderMail(mail(AMAZON, text))
    assert.equal(parsed?.unreadable, false)
    assert.deepEqual(parsed?.orders.map((o) => [o.orderNumber, o.total, o.lines.map((l) => [l.name, l.amount])]), [
        ["111-1111111-1111111", 2000, [["架空のノート", 590], ["架空のペン", 1410]]],
        ["222-2222222-2222222", 8000, [["架空の椅子", 8000]]],
    ])
})

test("Amazon: 支払額との差は、値引き・ポイント利用か送料・手数料の行にする", () => {
    const note = "Amazonポイントを支払いに使用した場合、これらは注文時にAmazonポイント残高から差し引かれます。"
    const less = parseOrderMail(mail(AMAZON, amazonOrder("111-1111111-1111111", [["架空のノート", 1, "1000"]], "920", note)))
    assert.deepEqual(less?.orders[0].lines[1], { name: "値引き・ポイント利用", quantity: 1, amount: -80, adjustment: true })
    const more = parseOrderMail(mail(AMAZON, amazonOrder("111-1111111-1111111", [["架空のノート", 1, "1000"]], "1410")))
    assert.deepEqual(more?.orders[0].lines[1], { name: "送料・手数料", quantity: 1, amount: 410, adjustment: true })
})

test("Amazon: 数量が2以上なら、支払額に近くなる方で読む", () => {
    const perUnit = parseOrderMail(mail(AMAZON, amazonOrder("111-1111111-1111111", [["架空のノート", 2, "500"]], "1000")))
    assert.deepEqual(perUnit?.orders[0].lines, [{ name: "架空のノート", quantity: 2, amount: 1000, adjustment: false }])
    const whole = parseOrderMail(mail(AMAZON, amazonOrder("111-1111111-1111111", [["架空のノート", 2, "1000"]], "1000")))
    assert.deepEqual(whole?.orders[0].lines, [{ name: "架空のノート", quantity: 2, amount: 1000, adjustment: false }])
})

test("Amazon: 読めない注文だけを落とし、読めなかったことを返す", () => {
    const broken = amazonOrder("222-2222222-2222222", [["架空の椅子", 1, "8000"]], "8000").replace("数量: 1", "個数 1")
    const text = amazonOrder("111-1111111-1111111", [["架空のノート", 1, "590"]], "590") + broken
    const parsed = parseOrderMail(mail(AMAZON, text))
    assert.deepEqual(parsed?.orders.map((o) => o.orderNumber), ["111-1111111-1111111"])
    assert.equal(parsed?.unreadable, true)
    assert.deepEqual(parseOrderMail(mail(AMAZON, "書式が変わった本文")), { orders: [], unreadable: true })
    assert.deepEqual(parseOrderMail(mail(AMAZON, null)), { orders: [], unreadable: true })
})

test("楽天: 店名・購入日時・商品を読み、選択肢の行は商品にしない", () => {
    const parsed = parseOrderMail(mail(RAKUTEN, rakuten()))
    assert.deepEqual(parsed, {
        orders: [
            {
                shop: "rakuten",
                orderNumber: "123456-20260105-0000000001",
                storeName: "楽天市場 架空商店",
                purchasedAt: "2026-01-05T17:56",
                total: 1000,
                lines: [{ name: "架空のケーブル 1m", quantity: 2, amount: 1000, adjustment: false }],
            },
        ],
        unreadable: false,
    })
})

test("楽天: 複数の商品・送料・ポイント利用があっても、合計が支払額になる", () => {
    const products = [
        "架空のケーブル",
        "価格  500(円) x 1(個) = 500(円) ※10%税込",
        "---------------------------------------------------------------------",
        "架空の封筒",
        "価格  300(円) x 1(個) = 300(円) ※10%税込",
    ].join("\n")
    const parsed = parseOrderMail(mail(RAKUTEN, rakuten({ products, shipping: "250", extra: "ポイント利用 -100(円)", total: "950" })))
    const lines = parsed?.orders[0].lines ?? []
    assert.deepEqual(lines.map((l) => [l.name, l.amount, l.adjustment]), [
        ["架空のケーブル", 500, false],
        ["架空の封筒", 300, false],
        ["送料", 250, true],
        ["値引き・ポイント利用", -100, true],
    ])
    assert.equal(lines.reduce((sum, l) => sum + l.amount, 0), 950)
})

test("楽天: 価格の行が読めなければ取り込まない", () => {
    assert.deepEqual(parseOrderMail(mail(RAKUTEN, rakuten({ products: "架空の封筒\n価格 300円" }))), { orders: [], unreadable: true })
})
