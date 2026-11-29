import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    isFullPointPaymentEntry,
    POINT_PAYMENT_LINE_NAME,
    pointPaymentParts,
    pointPaymentCategory,
    receiptPaidAmount,
    splitPointPaymentLines,
    withPointPaymentLines,
} from "@/lib/ledger-point-payment"

describe("アプリ外のポイント・クーポン（#1692）", () => {
    it("ポイント分のカテゴリは金額が最も大きい品目のカテゴリにする", () => {
        assert.equal(
            pointPaymentCategory([
                { amount: 183, categoryId: 1 },
                { amount: 400, categoryId: 2 },
                { amount: -50, categoryId: 3 },
            ]),
            2
        )
        assert.equal(pointPaymentCategory([{ amount: 765, categoryId: null }]), null)
        assert.equal(pointPaymentCategory([]), null)
    })

    it("ポイント分をマイナスの品目として足すと、品目の合計が支払額になる", () => {
        const lines = withPointPaymentLines([{ name: "ドーナツ", amount: 765, categoryId: 5 }], [100, 0])
        assert.equal(lines.length, 2)
        assert.deepEqual(lines[1], { name: POINT_PAYMENT_LINE_NAME, amount: -100, categoryId: 5, pointPayment: true })
        assert.equal(
            lines.reduce((acc, l) => acc + l.amount, 0),
            665
        )
    })

    it("保存済みの品目からポイント分を取り出し、金額を足し戻す", () => {
        const restored = splitPointPaymentLines(665, [
            { name: "ドーナツ", amount: 765 },
            { name: POINT_PAYMENT_LINE_NAME, amount: -100, pointPayment: true },
            { name: "値引き", amount: -20 },
        ])
        assert.deepEqual(restored.points, [100])
        assert.equal(restored.total, 765)
        assert.deepEqual(
            restored.lines.map((l) => l.name),
            ["ドーナツ", "値引き"]
        )
    })

    it("レシートの支払額は総額からポイント分を引いた額", () => {
        assert.equal(receiptPaidAmount(765, 100), 665)
        assert.equal(receiptPaidAmount(765, null), 765)
        assert.equal(receiptPaidAmount(765, 0), 765)
    })
})

describe("全額ポイント払い（#1693）", () => {
    it("全額をポイントで払ったときは、カテゴリごとの合計を打ち消す行に分ける", () => {
        const lines = [
            { amount: 300, categoryId: 1 },
            { amount: 500, categoryId: 2 },
            { amount: 200, categoryId: 1 },
            { amount: -100, categoryId: 2 },
        ]
        assert.deepEqual(pointPaymentParts(lines, [600, 300]), [
            { amount: -500, categoryId: 1 },
            { amount: -400, categoryId: 2 },
        ])
    })

    it("未分類の品目もまとめて打ち消す", () => {
        assert.deepEqual(
            pointPaymentParts(
                [
                    { amount: 300, categoryId: null },
                    { amount: 200, categoryId: 4 },
                ],
                [500]
            ),
            [
                { amount: -300, categoryId: null },
                { amount: -200, categoryId: 4 },
            ]
        )
    })

    it("一部だけのポイント払いは、ポイント1行ごとに最も大きい品目のカテゴリから引く", () => {
        assert.deepEqual(
            pointPaymentParts(
                [
                    { amount: 300, categoryId: 1 },
                    { amount: 500, categoryId: 2 },
                ],
                [100, 50, 0]
            ),
            [
                { amount: -100, categoryId: 2 },
                { amount: -50, categoryId: 2 },
            ]
        )
    })

    it("合計がマイナスのカテゴリがあると分けられないので、ふだんの形にする", () => {
        assert.deepEqual(
            pointPaymentParts(
                [
                    { amount: 500, categoryId: 1 },
                    { amount: -100, categoryId: 2 },
                ],
                [400]
            ),
            [{ amount: -400, categoryId: 1 }]
        )
    })

    it("全額ポイント払いの取引は、0円・出金元なし・ポイント分の品目ありの支出", () => {
        const lines = [{ pointPayment: false }, { pointPayment: true }]
        assert.equal(isFullPointPaymentEntry({ kind: "EXPENSE", amount: 0, fromAccountId: null, lines }), true)
        assert.equal(isFullPointPaymentEntry({ kind: "EXPENSE", amount: 0, fromAccountId: 3, lines }), false)
        assert.equal(isFullPointPaymentEntry({ kind: "EXPENSE", amount: 100, fromAccountId: null, lines }), false)
        assert.equal(isFullPointPaymentEntry({ kind: "EXPENSE", amount: 0, fromAccountId: null, lines: [{ pointPayment: false }] }), false)
    })
})
