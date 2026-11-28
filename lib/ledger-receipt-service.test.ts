import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { absorbPendingIntoStatement, inheritSubscriptionLink, receiptLines, receiptRegisterBlocker, rewardOverrideCarryOver } from "@/lib/ledger-receipt-service"

type Item = Parameters<typeof receiptLines>[0]["items"][number]

function item(overrides: Partial<Item>): Item {
    return {
        id: 1,
        receiptId: 1,
        order: 0,
        rawName: "牛乳",
        normalizedName: "牛乳",
        quantity: 1,
        unitPrice: null,
        amount: 200,
        discount: 0,
        ledgerCategoryId: null,
        zaimCategoryId: null,
        zaimGenreId: null,
        categoryName: null,
        genreName: null,
        confidence: 1,
        classifiedBy: "AI",
        zaimMoneyId: null,
        zaimRegisteredAt: null,
        sourceZaimMoneyId: null,
        detailMissing: false,
        sourceSnapshot: null,
        ...overrides,
    }
}

/** 対応表：Zaimの「食費 / 食料品」→ 家計簿の 11 */
const resolver = {
    category: (category: string | null, genre: string | null) => (category === "食費" && genre === "食料品" ? 11 : null),
}

describe("receiptLines（Issue #843）", () => {
    it("商品に付いた家計簿のカテゴリをそのまま使い、分類の出どころを引き継ぐ", () => {
        const lines = receiptLines(
            {
                items: [
                    item({ order: 1, rawName: "パン", ledgerCategoryId: 12, categoryName: "食費", genreName: "外食", classifiedBy: "MANUAL" }),
                    item({ order: 0, ledgerCategoryId: 11, categoryName: "食費", genreName: "食料品", classifiedBy: "HISTORY" }),
                    item({ order: 2, rawName: "茶", ledgerCategoryId: 11, classifiedBy: "AI" }),
                ],
            },
            resolver,
            new Set([11, 12])
        )
        assert.deepEqual(
            lines.map((line) => [line.name, line.categoryId, line.classifiedBy]),
            [
                ["牛乳", 11, "HISTORY"],
                ["パン", 12, "MANUAL"],
                ["茶", 11, "AI"],
            ]
        )
        assert.equal(lines[1].sourceCategoryName, "食費")
        assert.equal(lines[1].sourceGenreName, "外食")
    })

    it("カテゴリが付く前の旧い行だけ、Zaimの分類名を対応表で寄せる", () => {
        const [line] = receiptLines(
            { items: [item({ categoryName: "食費", genreName: "食料品", zaimGenreId: 10101 })] },
            resolver,
            new Set([11])
        )
        assert.equal(line.categoryId, 11)
        assert.equal(line.classifiedBy, "SOURCE")
    })

    it("消した・支出でないカテゴリは付けない（分類名で寄せ直しもしない）", () => {
        const [line] = receiptLines(
            { items: [item({ ledgerCategoryId: 99, categoryName: "食費", genreName: "食料品" })] },
            resolver,
            new Set([11])
        )
        assert.equal(line.categoryId, null)
        assert.equal(line.classifiedBy, null)
    })
})

describe("absorbPendingIntoStatement（確定済みのカード明細へ反映待ちをまとめる。Issue #912）", () => {
    const line = (name: string, amount: number, categoryId: number | null = null) => ({
        name,
        amount,
        quantity: 1,
        categoryId,
        sourceCategoryName: null,
        sourceGenreName: null,
        classifiedBy: categoryId == null ? null : ("MANUAL" as const),
        suggestedCategoryId: null,
    })
    const statement = { amount: 1280, memo: null, special: false, excludeFromTotals: false, editedFields: ["place"], sourceProvider: "zaim" }
    const pending = { memo: "会社の分", special: false, excludeFromTotals: false, lines: [line("おにぎり", 300, 11), line("緑茶", 980)] }

    it("品目は反映待ちの内容にし、カテゴリを引き継ぐ。合計が同じなら差額の行は足さない", () => {
        const { lines } = absorbPendingIntoStatement(statement, pending)
        assert.deepEqual(lines.map((l) => [l.order, l.name, l.amount]), [[0, "おにぎり", 300], [1, "緑茶", 980]])
        assert.equal(lines[0].categoryId, 11)
        assert.equal(lines[1].categoryId, null)
    })

    it("合計がカード明細の金額と違えば、差額の行で合わせる（金額はカード明細のまま）", () => {
        const { lines, data } = absorbPendingIntoStatement({ ...statement, amount: 1300 }, pending)
        assert.deepEqual(lines.at(-1), { order: 2, name: "カード明細との差額", amount: 20, categoryId: null, classifiedBy: null })
        assert.equal("amount" in data, false)
    })

    it("品目が1つなら差額の行を足さず、その品目がカード明細の金額になる（#1515）", () => {
        const { lines } = absorbPendingIntoStatement({ ...statement, amount: 18246 }, { ...pending, lines: [line("Claude Max", 17600, 11)] })
        assert.deepEqual(lines.map((l) => [l.name, l.amount, l.categoryId]), [["Claude Max", 18246, 11]])
    })

    it("メモはカード明細に無いときだけ移し、取り込んだ取引なら手直し済みの項目に品目とメモを足す", () => {
        assert.deepEqual(absorbPendingIntoStatement(statement, pending).data, {
            memo: "会社の分",
            special: false,
            excludeFromTotals: false,
            editedFields: ["place", "lines", "memo"],
        })
        assert.deepEqual(absorbPendingIntoStatement({ ...statement, memo: "元のメモ" }, pending).data, {
            special: false,
            excludeFromTotals: false,
            editedFields: ["place", "lines"],
        })
    })

    it("特別・集計に含めないの印は、どちらかに付いていれば残す。手入力の取引なら手直しの記録は持たない", () => {
        const { data } = absorbPendingIntoStatement({ ...statement, sourceProvider: null }, { ...pending, special: true })
        assert.equal(data.special, true)
        assert.equal("editedFields" in data, false)
    })
})

describe("inheritSubscriptionLink（まとめるときに定期払いの紐付けを引き継ぐ。Issue #1330）", () => {
    it("残る側に紐付けが無く、消える側にあれば引き継ぐ", () => {
        assert.deepEqual(inheritSubscriptionLink({ subscriptionId: null }, { subscriptionId: 7 }), { subscriptionId: 7 })
    })

    it("残る側にすでに紐付けがあれば、そちらを残す", () => {
        assert.deepEqual(inheritSubscriptionLink({ subscriptionId: 3 }, { subscriptionId: 7 }), {})
    })

    it("消える側に紐付けが無ければ何もしない", () => {
        assert.deepEqual(inheritSubscriptionLink({ subscriptionId: null }, { subscriptionId: null }), {})
        assert.deepEqual(inheritSubscriptionLink({ subscriptionId: 3 }, { subscriptionId: null }), {})
    })
})

describe("rewardOverrideCarryOver（取引をまとめるときのカード特典の上書き。Issue #1532）", () => {
    it("残す側に無ければ、消す側の上書きを引き継ぐ", () => {
        assert.deepEqual(rewardOverrideCarryOver(null, true), { rewardOverride: true })
        assert.deepEqual(rewardOverrideCarryOver(undefined, false), { rewardOverride: false })
    })
    it("残す側にあれば、そちらを優先する（何も書かない）", () => {
        assert.deepEqual(rewardOverrideCarryOver(false, true), {})
        assert.deepEqual(rewardOverrideCarryOver(true, null), {})
    })
    it("どちらも無ければ何も書かない", () => assert.deepEqual(rewardOverrideCarryOver(null, null), {}))
    it("消す側の理由（#1544）も一緒に引き継ぐ。残す側に上書きがあれば理由も引き継がない", () => {
        assert.deepEqual(rewardOverrideCarryOver(null, false, "海外決済"), { rewardOverride: false, rewardOverrideNote: "海外決済" })
        assert.deepEqual(rewardOverrideCarryOver(true, false, "海外決済"), {})
    })
    it("カード明細へ反映待ちをまとめるとき、反映待ちの上書きがカード明細に無ければ移る", () => {
        const statement = { amount: 1000, memo: null, special: false, excludeFromTotals: false, editedFields: null, sourceProvider: null, rewardOverride: null }
        const pending = { memo: null, special: false, excludeFromTotals: false, rewardOverride: true, lines: [] }
        assert.equal(absorbPendingIntoStatement(statement, pending).data.rewardOverride, true)
        assert.equal(absorbPendingIntoStatement({ ...statement, rewardOverride: false }, pending).data.rewardOverride, undefined)
    })
})

describe("receiptLines のアプリ外ポイント（#1692）", () => {
    it("ポイント分を目印付きのマイナスの品目として末尾に足す", () => {
        const lines = receiptLines(
            {
                items: [item({ amount: 500, ledgerCategoryId: 11 }), item({ order: 1, rawName: "パン", amount: 265, ledgerCategoryId: 12 })],
                pointPaymentAmount: 100,
            },
            resolver,
            new Set([11, 12])
        )
        assert.equal(lines.length, 3)
        assert.equal(lines[2].amount, -100)
        assert.equal(lines[2].categoryId, 11)
        assert.equal((lines[2] as { pointPayment?: boolean }).pointPayment, true)
        assert.equal(
            lines.reduce((acc, l) => acc + l.amount, 0),
            665
        )
    })
})

describe("receiptRegisterBlocker のアプリ外ポイント（#1692）", () => {
    const base = { status: "CONFIRMED", ledgerEntryId: null, totalAmount: 765, purchasedAt: new Date(), items: [{ amount: 765, detailMissing: false }] }
    it("ポイント分を引いても支払いが残れば登録できる", () => {
        assert.equal(receiptRegisterBlocker({ ...base, pointPaymentAmount: 100 }), null)
    })
    it("全額をポイントで払ったレシート（支払0円）も登録できる（#1693）", () => {
        assert.equal(receiptRegisterBlocker({ ...base, pointPaymentAmount: 765 }), null)
    })
    it("ポイント分が総額を超えるレシートは登録できない", () => {
        assert.match(receiptRegisterBlocker({ ...base, pointPaymentAmount: 800 }) ?? "", /超えて/)
    })
})

describe("receiptLines の全額ポイント払い（#1693）", () => {
    it("ポイント分をカテゴリごとに分け、どのカテゴリの合計も0円にする", () => {
        const lines = receiptLines(
            {
                items: [item({ amount: 500, ledgerCategoryId: 11 }), item({ order: 1, rawName: "パン", amount: 265, ledgerCategoryId: 12 })],
                pointPaymentAmount: 765,
            },
            resolver,
            new Set([11, 12])
        )
        const points = lines.filter((l) => (l as { pointPayment?: boolean }).pointPayment)
        assert.deepEqual(
            points.map((l) => [l.categoryId, l.amount]),
            [
                [11, -500],
                [12, -265],
            ]
        )
        assert.deepEqual(
            points.map((l) => l.order),
            [2, 3]
        )
        assert.equal(
            lines.reduce((acc, l) => acc + l.amount, 0),
            0
        )
    })
})
