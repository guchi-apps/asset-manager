import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    POINT_PAYMENT_LINE_NAME,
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
