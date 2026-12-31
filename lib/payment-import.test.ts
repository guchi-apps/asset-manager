import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
    applyYenConversion,
    decidePaymentImport,
    describeAmountNote,
    isApproximateAmount,
    isOrphanedImportRecord,
    ITEMS_TOTAL_MISMATCH_REASON,
    REVIEW_REQUESTED_REASON,
    pickFuelRule,
    validatePaymentImportInput,
    registrationFailureReason,
    finishPaymentImport,
    judgeExistingImports,
    holdForDuplicateCheck,
    AMOUNT_DIFFERS_FROM_IMPORTED_REASON,
    type ExistingImport,
} from "@/lib/payment-import"
import { describeConversion, formatRate, needsYenConversion } from "@/lib/foreign-amount"

const rule = {
    normalizedName: "netflix",
    storeName: "Netflix",
    ledgerCategoryId: 2,
    categoryName: "通信費",
    genreName: "インターネット接続料",
    correctionCount: 2,
}

describe("payment import", () => {
    it("明確な入力を自動反映対象にする", () => {
        assert.equal(decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.95 }, rule).status, "imported")
    })

    it("分類が不明・信頼度が低いなら確認待ちにする", () => {
        assert.equal(decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.95 }, null).status, "pendingReview")
        assert.equal(decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.5 }, rule).status, "pendingReview")
    })

    it("口座の手がかりが無くても止めず、口座未定で登録する対象にする（Issue #859）", () => {
        const decision = decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.95 }, rule)
        assert.equal(decision.status, "imported")
        assert.equal(decision.ledgerCategoryId, 2)
        assert.equal(decision.genreName, "インターネット接続料")
    })

    it("家計簿のカテゴリへ移せなかった旧い規則は、規則が無いのと同じに扱う（Issue #843）", () => {
        const legacy = { ...rule, ledgerCategoryId: null }
        const decision = decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.95 }, legacy)
        assert.equal(decision.status, "pendingReview")
        assert.equal(decision.ledgerCategoryId, null)
        assert.equal(decision.categoryName, null)
    })

    it("信頼度が低いときも、規則のカテゴリは下書きとして残す", () => {
        const decision = decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.5 }, rule)
        assert.equal(decision.status, "pendingReview")
        assert.equal(decision.ledgerCategoryId, 2)
    })

    it("中分類を持たない大分類の規則は、中分類名を null にする", () => {
        const decision = decidePaymentImport({ amount: 1490, date: "2026-08-30", place: "Netflix", name: "Netflix", confidence: 0.95 }, { ...rule, genreName: "" })
        assert.equal(decision.status, "imported")
        assert.equal(decision.genreName, null)
    })

    it("使用量を受け取り、省略もできる", () => {
        const base = { source: "gmail", gmailMessageId: "m1", date: "2026-08-30", amount: 7842, place: "関西電力", name: "電気料金" }
        assert.equal(validatePaymentImportInput({ ...base, usage: " 258 kWh " }).usage, "258 kWh")
        assert.equal(validatePaymentImportInput(base).usage, null)
        assert.equal(validatePaymentImportInput({ ...base, usage: "" }).usage, null)
    })

    it("使用量が文字列でない・長すぎる場合は弾く", () => {
        const base = { source: "gmail", gmailMessageId: "m1", date: "2026-08-30", amount: 7842, place: "関西電力", name: "電気料金" }
        assert.throws(() => validatePaymentImportInput({ ...base, usage: 258 }))
        assert.throws(() => validatePaymentImportInput({ ...base, usage: "k".repeat(33) }))
    })

    it("入力形式を検証する", () => {
        assert.throws(() => validatePaymentImportInput({ source: "gmail", gmailMessageId: "m1", date: "2026-02-30", amount: 100, place: "店", name: "商品" }))
        assert.equal(validatePaymentImportInput({ source: "gmail", gmailMessageId: "m1", date: "2026-08-30", amount: 100, place: "店", name: "商品" }).amount, 100)
    })

    it("時刻付きの購入日時を受け取る（Issue #323）", () => {
        const base = { source: "gmail", gmailMessageId: "m1", amount: 100, place: "店", name: "商品" }
        assert.equal(validatePaymentImportInput({ ...base, date: "2026-08-30T14:23" }).date, "2026-08-30T14:23")
        assert.equal(validatePaymentImportInput({ ...base, date: " 2026-08-30T14:23:45 " }).date, "2026-08-30T14:23:45")
        assert.equal(validatePaymentImportInput({ ...base, date: "2026-08-30T05:23:00Z" }).date, "2026-08-30T05:23:00Z")
        // 日付だけの従来の入力も引き続き受け付ける
        assert.equal(validatePaymentImportInput({ ...base, date: "2026-08-30" }).date, "2026-08-30")
    })

    it("時刻の形が不正なものは弾く（Issue #323）", () => {
        const base = { source: "gmail", gmailMessageId: "m1", amount: 100, place: "店", name: "商品" }
        assert.throws(() => validatePaymentImportInput({ ...base, date: "2026-08-30T14" }))
        assert.throws(() => validatePaymentImportInput({ ...base, date: "2026-08-30 14:23" }))
        assert.throws(() => validatePaymentImportInput({ ...base, date: "2026-08-30T25:00" }))
    })

    it("car-careからの取り込みはexternalIdを一意キーとして受け付ける（Issue #373）", () => {
        const input = validatePaymentImportInput({
            source: "car-care",
            externalId: "fuel:clfuel0001",
            date: "2026-09-05",
            amount: 6480,
            place: "エネオス 西新井店",
            name: "ガソリン",
            usage: "35.2L",
            confidence: 1,
            accountHint: "楽天カード",
            sourceMetadata: { app: "car-care", fuelLogId: "clfuel0001" },
        })
        assert.equal(input.source, "car-care")
        assert.equal(input.externalId, "fuel:clfuel0001")
    })

    it("car-careはexternalIdが無ければ弾く（Issue #373）", () => {
        assert.throws(() => validatePaymentImportInput({ source: "car-care", date: "2026-09-05", amount: 6480, place: "エネオス", name: "ガソリン" }))
    })

    it("許可されていないsourceは弾く（Issue #373）", () => {
        assert.throws(() => validatePaymentImportInput({ source: "unknown-app", externalId: "1", date: "2026-09-05", amount: 100, place: "店", name: "商品" }))
    })

    describe("金額の精度（Issue #483）", () => {
        const base = { source: "gmail", gmailMessageId: "m1", date: "2026-09-14", amount: 1500, place: "Apple", name: "Apple" }

        it("外貨建てなら指定が無くても概算にする", () => {
            const input = validatePaymentImportInput({ ...base, originalAmount: 9.99, originalCurrency: "usd" })
            assert.equal(input.originalCurrency, "USD")
            assert.equal(input.originalAmount, 9.99)
            assert.equal(isApproximateAmount(input), true)
            assert.equal(describeAmountNote(input), "USD 9.99 を円に換算した金額")
        })

        it("明示の指定を優先し、円建てだけなら概算にしない", () => {
            assert.equal(isApproximateAmount(validatePaymentImportInput(base)), false)
            assert.equal(isApproximateAmount(validatePaymentImportInput({ ...base, originalCurrency: "JPY" })), false)
            assert.equal(isApproximateAmount(validatePaymentImportInput({ ...base, amountApproximate: true })), true)
            assert.equal(isApproximateAmount(validatePaymentImportInput({ ...base, amountApproximate: false, originalCurrency: "USD" })), false)
        })

        it("送られてきた理由はそのまま使う", () => {
            const input = validatePaymentImportInput({ ...base, originalCurrency: "USD", amountNote: " 1ドル=150.2円で換算 " })
            assert.equal(describeAmountNote(input), "1ドル=150.2円で換算")
        })

        it("不正な値は弾く", () => {
            assert.throws(() => validatePaymentImportInput({ ...base, amountApproximate: "yes" }))
            assert.throws(() => validatePaymentImportInput({ ...base, originalAmount: -1 }))
            assert.throws(() => validatePaymentImportInput({ ...base, originalAmount: "9.99" }))
            assert.throws(() => validatePaymentImportInput({ ...base, originalCurrency: "US" }))
            assert.throws(() => validatePaymentImportInput({ ...base, amountNote: "x".repeat(192) }))
        })

        it("概算は分類が決まっても自動登録せず、確定までにとどめる", () => {
            const input = { amount: 1500, date: "2026-09-14", place: "Apple", name: "Apple", confidence: 0.95 }
            const decision = decidePaymentImport(input, rule, true)
            assert.equal(decision.status, "confirmed")
            assert.equal(decision.ledgerCategoryId, 2)
            // 分類が決まらなければ、概算でも従来どおり確認待ち
            assert.equal(decidePaymentImport(input, null, true).status, "pendingReview")
        })
    })

    describe("確認待ちの指定と品目ごとの明細（Issue #1216）", () => {
        const base = { source: "gmail", gmailMessageId: "m1", date: "2026-08-30", amount: 1490, place: "Netflix", name: "Netflix" }

        it("review: true は分類・信頼度が高くても確認待ちで止める", () => {
            const input = validatePaymentImportInput({ ...base, review: true, confidence: 0.95 })
            assert.equal(input.review, true)
            const decision = decidePaymentImport(input, rule)
            assert.equal(decision.status, "pendingReview")
            // 分類履歴に当たったカテゴリは品目へ入れておく（画面で直す前提）
            assert.equal(decision.ledgerCategoryId, 2)
        })

        it("review を渡さなければ従来どおり自動反映する", () => {
            const input = validatePaymentImportInput({ ...base, confidence: 0.95 })
            assert.equal(input.review, false)
            assert.equal(decidePaymentImport(input, rule).status, "imported")
        })

        it("review: true なら place・amount が無くても受け付ける", () => {
            const input = validatePaymentImportInput({ source: "gmail", gmailMessageId: "m1", date: "2026-08-30", name: "メール", review: true })
            assert.equal(input.amount, null)
            assert.equal(input.place, null)
            assert.equal(decidePaymentImport(input, null).status, "pendingReview")
        })

        it("review なしでは place・amount を必須のままにする", () => {
            assert.throws(() => validatePaymentImportInput({ ...base, amount: undefined }))
            assert.throws(() => validatePaymentImportInput({ ...base, place: undefined }))
        })

        it("items があれば name を省略でき、amount を省くと品目の合計になる", () => {
            const input = validatePaymentImportInput({
                source: "gmail",
                gmailMessageId: "m1",
                date: "2026-08-30",
                place: "店",
                items: [{ name: "牛乳", amount: 200, quantity: 2 }, { name: "パン", amount: 150 }],
            })
            assert.equal(input.amount, 350)
            assert.equal(input.name, "牛乳")
            assert.equal(input.items?.length, 2)
            assert.equal(input.items?.[0].quantity, 2)
        })

        it("items の不正な行を断る", () => {
            const make = (items: unknown) => () => validatePaymentImportInput({ ...base, items })
            assert.throws(make([]))
            assert.throws(make("牛乳"))
            assert.throws(make([{ name: "", amount: 100 }]))
            assert.throws(make([{ name: "牛乳", amount: 0 }]))
            assert.throws(make([{ name: "牛乳", amount: 10.5 }]))
            assert.throws(make([{ name: "牛乳", amount: 100, quantity: 0 }]))
        })

        it("品目の合計が合わなければ確認待ちに倒す", () => {
            const input = validatePaymentImportInput({ ...base, confidence: 0.95 })
            const decision = decidePaymentImport(input, rule, false, true)
            assert.equal(decision.status, "pendingReview")
            assert.equal(decision.reason, ITEMS_TOTAL_MISMATCH_REASON)
        })
    })
})

describe("外貨建ての円換算（Issue #1415）", () => {
    const base = validatePaymentImportInput({
        source: "gmail",
        gmailMessageId: "m-usd",
        date: "2026-11-14",
        place: "Anthropic, PBC",
        name: "Claude Max",
        review: true,
        originalAmount: 110,
        originalCurrency: "usd",
    })
    const rate = { rate: 154.1, date: "2026-11-13" }

    it("品目も円の金額も無い外貨建ては、換算した金額と注記を補う（review の有無によらない）", () => {
        const converted = applyYenConversion(base, rate)
        assert.equal(converted.amount, 16951)
        assert.equal(converted.amountNote, "USD 110 を 1ドル=154.1円で換算（2026-11-13のレート）")
        const notReview = applyYenConversion({ ...base, review: false }, rate)
        assert.equal(notReview.amount, 16951)
    })

    it("円の金額がある・品目がある・JPY・元の金額が無い・レートが取れないときは換算しない", () => {
        assert.equal(applyYenConversion({ ...base, amount: 17000 }, rate).amount, 17000)
        const withItems = { ...base, items: [{ name: "Claude Max", amount: 17000 }], amount: null }
        assert.equal(applyYenConversion(withItems, rate).amount, null)
        assert.equal(applyYenConversion({ ...base, originalCurrency: "JPY" }, rate).amount, null)
        assert.equal(applyYenConversion({ ...base, originalAmount: null }, rate).amount, null)
        assert.equal(applyYenConversion(base, null).amount, null)
        assert.equal(needsYenConversion({ amount: null, items: [], originalAmount: 9.99, originalCurrency: "EUR" }), true)
    })

    it("レートの表示は小数2桁まで・USD以外は通貨コードで書く", () => {
        assert.equal(formatRate(160), "160")
        assert.equal(formatRate(154.1234), "154.12")
        assert.equal(describeConversion("EUR", 9.99, { rate: 170.5, date: "" }), "EUR 9.99 を 1EUR=170.5円で換算")
    })
})

describe("isOrphanedImportRecord（Issue #1440）", () => {
    it("削除済みのレシートを指す記録は、取り込み直してよい古い記録として扱う", () => {
        assert.equal(isOrphanedImportRecord(42, false), true)
    })
    it("レシートが残っていれば取り込み済みのまま", () => {
        assert.equal(isOrphanedImportRecord(42, true), false)
    })
    it("明細にならなかった（receiptId が null の）記録は取り込み済みのまま", () => {
        assert.equal(isOrphanedImportRecord(null, false), false)
    })
})

describe("car-careの給油をガソリンに決め打ちする（Issue #1542）", () => {
    it("中分類名がガソリンのカテゴリを選ぶ", () => {
        const found = pickFuelRule(new Map([
            [1, { categoryName: "交通・車", genreName: "通勤" }],
            [3, { categoryName: "交通・車", genreName: "ガソリン" }],
        ]))
        assert.equal(found?.ledgerCategoryId, 3)
        assert.equal(found?.categoryName, "交通・車")
        assert.equal(found?.genreName, "ガソリン")
    })

    it("中分類が無ければ大分類名がガソリンのカテゴリを選ぶ", () => {
        const found = pickFuelRule(new Map([[5, { categoryName: "ガソリン", genreName: null }]]))
        assert.equal(found?.ledgerCategoryId, 5)
        assert.equal(found?.genreName, "")
    })

    it("無い・同名が複数あるときは決め打ちしない", () => {
        assert.equal(pickFuelRule(new Map([[1, { categoryName: "食費", genreName: null }]])), null)
        assert.equal(pickFuelRule(new Map([
            [1, { categoryName: "交通・車", genreName: "ガソリン" }],
            [2, { categoryName: "趣味", genreName: "ガソリン" }],
        ])), null)
    })

    it("決め打ちしたルールなら自動反映（imported）になる", () => {
        const fuel = pickFuelRule(new Map([[3, { categoryName: "交通・車", genreName: "ガソリン" }]]))
        const input = { amount: 2903, date: "2026-11-22", place: "ENEOS", name: "ガソリン", confidence: 1 }
        assert.equal(decidePaymentImport(input, fuel).status, "imported")
    })
})

describe("registrationFailureReason", () => {
    it("業務上の理由はそのまま返す", () => {
        assert.equal(registrationFailureReason(new Error("口座が見つかりません")), "口座が見つかりません")
    })

    it("派生クラスや Error 以外の文面は返さない", () => {
        class PrismaClientKnownRequestError extends Error {}
        assert.equal(registrationFailureReason(new PrismaClientKnownRequestError("column `x`")), "家計簿への登録に失敗しました")
        assert.equal(registrationFailureReason(new TypeError("x is undefined")), "家計簿への登録に失敗しました")
        assert.equal(registrationFailureReason("boom"), "家計簿への登録に失敗しました")
    })
})

describe("finishPaymentImport", () => {
    const registerImportedReceipt = async () => ({ result: "created" as const, entryId: 5, heldStatements: 0 })

    it("確定に失敗しても例外にせず、保存済みのレシートを確認待ちで返す（#1924）", async (t) => {
        t.mock.method(console, "error", () => {})
        for (const status of ["imported", "confirmed"] as const) {
            let registered = false
            const result = await finishPaymentImport("u", 1, { status }, {
                confirmReceipt: async () => {
                    throw new Error("確定できません")
                },
                registerImportedReceipt: async () => {
                    registered = true
                    return registerImportedReceipt()
                },
            })
            assert.deepEqual(result, { status: "pendingReview", receiptId: 1, reason: "確定できません" })
            assert.equal(registered, false)
        }
    })

    it("確定できたら家計簿へ登録する", async () => {
        const result = await finishPaymentImport("u", 1, { status: "imported" }, {
            confirmReceipt: async () => {},
            registerImportedReceipt,
        })
        assert.deepEqual(result, { status: "imported", receiptId: 1, zaimMoneyId: null, ledgerEntryId: 5 })
    })
})

describe("1通のメールの複数明細（Issue #2178）", () => {
    const base = { source: "gmail", gmailMessageId: "m-multi", date: "2026-08-30", amount: 590, place: "店", name: "商品" }
    const yen = (totalAmount: number | null) => ({ totalAmount, originalAmount: null, originalCurrency: null })
    const usd = (originalAmount: number) => ({ totalAmount: 1500, originalAmount, originalCurrency: "USD" })
    const row = (id: number, lineKey: string, receipt: ExistingImport["receipt"], receiptId: number | null = id * 10): ExistingImport =>
        ({ id, lineKey, receiptId, receipt })
    const judge = (extra: Record<string, unknown>, rows: ExistingImport[]) =>
        judgeExistingImports(validatePaymentImportInput({ ...base, ...extra }), rows)

    it("lineKey は任意で、形が違えば弾く", () => {
        assert.equal(validatePaymentImportInput(base).lineKey, "")
        assert.equal(validatePaymentImportInput({ ...base, lineKey: null }).lineKey, "")
        assert.equal(validatePaymentImportInput({ ...base, lineKey: "USD:9.99:1" }).lineKey, "USD:9.99:1")
        for (const lineKey of ["", " JPY:590:1", "JPY/590", "x".repeat(65), 1]) {
            assert.throws(() => validatePaymentImportInput({ ...base, lineKey }))
        }
    })

    it("lineKey が違えば別の明細（金額が違う2件・同じ2件）、同じ lineKey は重複", () => {
        const rows = [row(1, "JPY:590:1", yen(590))]
        assert.equal(judge({ lineKey: "JPY:980:1", amount: 980 }, rows).duplicate, null)
        assert.equal(judge({ lineKey: "JPY:590:2" }, rows).duplicate, null)
        assert.equal(judge({ lineKey: "JPY:590:1" }, rows).duplicate?.receiptId, 10)
    })

    it("lineKey なしの再送は、同じメールの記録が1件でもあれば重複", () => {
        assert.equal(judge({}, [row(1, "JPY:980:1", yen(980))]).duplicate?.receiptId, 10)
        assert.equal(judge({ amount: 1200 }, [row(1, "JPY:980:1", yen(980)), row(2, "", yen(590))]).duplicate?.receiptId, 20)
        assert.equal(judge({}, []).duplicate, null)
    })

    it("lineKey の無い既存の行とは金額で比べる", () => {
        const rows = [row(1, "", yen(590))]
        assert.equal(judge({ lineKey: "JPY:590:1" }, rows).duplicate?.receiptId, 10)
        assert.equal(judge({ lineKey: "JPY:980:1", amount: 980 }, rows).duplicate, null)
    })

    it("lineKey の無い記録と金額が違う明細は、自動で登録せず確認待ちにする（#2182）", () => {
        const legacy = [row(1, "", yen(600))]
        assert.equal(judge({ lineKey: "JPY:590:1" }, legacy).needsCheck, true)
        assert.equal(judge({ lineKey: "JPY:590:2" }, [row(1, "JPY:590:1", yen(590))]).needsCheck, false)
        assert.equal(judge({ lineKey: "k" }, [row(1, "", null)]).needsCheck, false)
        const decision = { status: "imported" as const, ledgerCategoryId: 1, categoryName: "通信", genreName: null }
        assert.equal(holdForDuplicateCheck(decision, false).status, "imported")
        for (const status of ["imported", "confirmed"] as const) {
            const held = holdForDuplicateCheck({ ...decision, status }, true)
            assert.equal(held.status, "pendingReview")
            assert.equal(held.reason, AMOUNT_DIFFERS_FROM_IMPORTED_REASON)
        }
        // 別の理由の確認待ちにも二重の疑いを残す。列は VarChar(191) なので収まることも確かめる
        for (const reason of [ITEMS_TOTAL_MISMATCH_REASON, REVIEW_REQUESTED_REASON]) {
            const held = holdForDuplicateCheck({ ...decision, status: "pendingReview", reason }, true)
            assert.equal(held.reason, `${AMOUNT_DIFFERS_FROM_IMPORTED_REASON}。${reason}`)
            assert.ok([...held.reason!].length <= 191)
        }
    })

    it("外貨建ては元の金額と通貨で比べる", () => {
        const rows = [row(1, "", usd(9.99))]
        const send = (originalAmount: number, originalCurrency: string) =>
            judge({ lineKey: "k", originalAmount, originalCurrency }, rows).duplicate
        assert.notEqual(send(9.99, "usd"), null)
        assert.equal(send(4.99, "USD"), null)
        assert.equal(send(9.99, "EUR"), null)
    })

    it("比べられないときは重複に倒す", () => {
        const dup = (extra: Record<string, unknown>, existing: ExistingImport) =>
            assert.notEqual(judge({ lineKey: "k", ...extra }, [existing]).duplicate, null)
        dup({}, row(1, "", null, null))
        dup({}, row(1, "", yen(null)))
        dup({}, row(1, "", usd(9.99)))
        dup({ originalAmount: 9.99, originalCurrency: "USD" }, row(1, "", yen(590)))
        dup({ originalCurrency: "USD" }, row(1, "", usd(9.99)))
        dup({ amount: null, review: true }, row(1, "", yen(590)))
    })

    it("削除済みのレシートを指す記録は数えず、消す対象にする", () => {
        for (const lineKey of ["", "k"]) {
            const result = judge({ lineKey: "k" }, [row(1, lineKey, null)])
            assert.equal(result.duplicate, null)
            assert.deepEqual(result.orphans.map((r) => r.id), [1])
        }
    })
})
