import assert from "node:assert/strict"
import { test } from "node:test"

import { judgeSmartReceipts, parseSmartReceiptTsv } from "./smart-receipt-tsv"

const HEADER = "日付\t企業名\tお店\t電話番号\tカテゴリー\t出金\t入金\t品名\t単価\t数量\tメモ"

function line(date: string, out: number, category: string, name: string, price: number, quantity: number): string {
    return [date, "架空商店", "中央店", "000-000-0000", category, out, 0, name, price, quantity, ""].join("\t")
}

function end(date: string, total: number): string {
    return [date, "架空商店", "中央店", "000-000-0000", "", 0, total, "", "", "", ""].join("\t")
}

function tsv(...rows: string[]): string {
    return [HEADER, ...rows].join("\r\n") + "\r\n"
}

test("値引きは直前の商品へ寄せ、消費税を配って合計を支払額に合わせる", () => {
    const [receipt] = parseSmartReceiptTsv(
        tsv(
            line("2026/01/10", 530, "食費", "りんご", 100, 2),
            line("2026/01/10", 530, "値引等", "割引 10%", -10, 2),
            line("2026/01/10", 530, "日用品", "洗剤", 300, 1),
            end("2026/01/10", 530)
        )
    )
    assert.equal(receipt.date, "2026-01-10")
    assert.equal(receipt.storeName, "架空商店 中央店")
    assert.equal(receipt.items.length, 2)
    assert.equal(receipt.items.reduce((sum, item) => sum + item.amount, 0), 530)
    assert.equal(receipt.items[0].quantity, 2)
    assert.ok(receipt.items[0].discount >= 20)
})

test("カテゴリーを直しても同じレシートのキーは変わらず、内容が同じ2枚は別のキーになる", () => {
    const one = (category: string) => [line("2026/01/10", 108, category, "水", 100, 1), end("2026/01/10", 108)]
    const [a, b] = parseSmartReceiptTsv(tsv(...one("食費"), ...one("食費")))
    assert.notEqual(a.key, b.key)
    assert.equal(parseSmartReceiptTsv(tsv(...one("日用品")))[0].key, a.key)
})

test("列名が違うファイルと、途中で切れたファイルは読まない", () => {
    assert.throws(() => parseSmartReceiptTsv("日付\t金額\r\n"), /列名/)
    assert.throws(() => parseSmartReceiptTsv(tsv(line("2026/01/10", 108, "食費", "水", 100, 1))), /途中で切れて/)
})

const receipts = parseSmartReceiptTsv(
    tsv(
        ...[
            ["2026/01/12", 100],
            ["2026/01/12", 200],
            ["2026/01/12", 400],
            ["2026/01/11", 500],
            ["2026/01/01", 600],
        ].flatMap(([date, total]) => [
            line(String(date), Number(total), "食費", "商品" + total, Number(total), 1),
            end(String(date), Number(total)),
        ])
    )
)

function states(existing: Array<{ date: string; total: number; deleted: boolean }>, known = new Map<string, "imported" | "deleted">()) {
    const result = judgeSmartReceipts(receipts, known, existing, "2026-01-05")
    return receipts.map((receipt) => result.get(receipt.key))
}

test("記録のあるレシートと、開始日より前を分ける", () => {
    assert.deepEqual(states([], new Map([[receipts[0].key, "deleted"]])), ["deleted", "new", "new", "new", "beforeStart"])
})

test("Zaimで合算された取り込みは、合計が一致する組み合わせを取り込み済みにする", () => {
    assert.deepEqual(states([{ date: "2026-01-12", total: 300, deleted: false }]), ["imported", "imported", "new", "new", "beforeStart"])
})

test("合計が一致しない取り込みがある日は、全部を取り込み済みにする", () => {
    assert.deepEqual(states([{ date: "2026-01-12", total: 999, deleted: false }]), ["imported", "imported", "imported", "new", "beforeStart"])
})
