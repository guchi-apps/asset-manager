import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { parseCsvDate, readBalanceCsv, statementNature } from "./balance-csv"
import { parseBalanceImage, resolveImageDate } from "./balance-image-analysis"
import { planAccountMerge } from "./ledger-account-merge"
import { computeBalance, computeBalanceSeries, type BalanceEntry } from "./ledger-balance"
import { dayEndBalances, mergeReadRows, parseBalanceRecords } from "./ledger-balance-record"
import { cardWithdrawals } from "./ledger-card-withdrawal"
import { adjustsByRecord, canRecordBalance, prefersBalanceRecord } from "./ledger-external-balance"
import { manualFitsStatement, manualMergeMode, pickUncountedStatements, type MatchSides } from "./ledger-match"

const BANK = 1
const CARD = 2
const OTHER = 3

function entry(date: string, amount: number, from: number | null, to: number | null): BalanceEntry {
    return { date, amount, fromAccountId: from, toAccountId: to }
}

describe("残高の記録からの計算（#2077）", () => {
    const account = { id: BANK, openingBalance: 1000, openingDate: "2026-11-01" }
    const recorded = { ...account, balanceRecords: [{ date: "2026-11-20", balance: 5000 }, { date: "2026-11-10", balance: 3000 }] }

    it("最も新しい記録から、記録の日より後の取引だけを積む", () => {
        const entries = [entry("2026-11-20", 100, BANK, null), entry("2026-11-21", 200, BANK, null)]
        assert.equal(computeBalance(recorded, entries), 4800)
    })

    it("記録の日までの明細が後から届いても、残高は変わらない", () => {
        const before = [entry("2026-11-22", 300, null, BANK)]
        const late = [entry("2026-11-12", 700, BANK, null), entry("2026-11-20", 900, null, BANK)]
        assert.equal(computeBalance(recorded, [...before, ...late]), computeBalance(recorded, before))
    })

    it("過去の時点は、その日以前の記録か初期残高から積み、後の記録から逆算しない", () => {
        const entries = [entry("2026-11-05", 100, BANK, null), entry("2026-11-15", 50, BANK, null)]
        assert.equal(computeBalance(recorded, entries, "2026-11-09"), 900)
        assert.equal(computeBalance(recorded, entries, "2026-11-15"), 2950)
        assert.equal(computeBalance(recorded, entries, "2026-11-20"), 5000)
    })

    it("初期残高の基準日より前の記録は使わない", () => {
        assert.equal(computeBalance({ ...account, balanceRecords: [{ date: "2026-10-31", balance: 9 }] }, []), 1000)
    })

    it("推移は記録の日に記録の残高へ置き換わり、どの日も computeBalance と一致する", () => {
        const entries = [entry("2026-11-05", 100, BANK, null), entry("2026-11-11", 50, BANK, null)]
        const series = computeBalanceSeries(recorded, entries, "2026-11-22")
        assert.deepEqual(series.recordOffsets, [9, 19])
        series.balances.forEach((balance, i) => {
            const day = `2026-11-${String(i + 1).padStart(2, "0")}`
            assert.equal(balance, computeBalance(recorded, entries, day), day)
        })
    })

    it("数えない印の付いた明細は残高を動かさない", () => {
        assert.equal(computeBalance(account, [{ ...entry("2026-11-05", 100, BANK, null), uncounted: true }]), 1000)
    })

    it("カードの締め日より後の記録は、締め日時点の未払い額に混ざらない", () => {
        const card = { id: CARD, name: "架空カード", openingBalance: 0, openingDate: "2026-10-01", closingDay: 15, paymentDay: 10, paymentMonthOffset: 1, withdrawalAccountId: BANK }
        const entries = [
            { ...entry("2026-11-10", 4000, CARD, null), kind: "EXPENSE", status: "CONFIRMED" },
            { ...entry("2026-11-18", 2500, CARD, null), kind: "EXPENSE", status: "CONFIRMED" },
        ]
        const closing = (balanceRecords: { date: string; balance: number }[]) =>
            cardWithdrawals({ ...card, balanceRecords } as Parameters<typeof cardWithdrawals>[0], entries as Parameters<typeof cardWithdrawals>[1], "2026-11-20", 30)[0].amount
        assert.equal(closing([]), 4000)
        assert.equal(closing([{ date: "2026-11-20", balance: -6500 }]), 4000)
    })
})

describe("口座の結合と残高の記録（#2077）", () => {
    const source = { id: BANK, openingBalance: 100, openingDate: "2026-11-01", balanceRecords: [{ date: "2026-11-10", balance: 1000 }] }
    const target = { id: OTHER, openingBalance: 200, openingDate: "2026-11-01", balanceRecords: [{ date: "2026-11-20", balance: 2000 }] }
    const entries = [entry("2026-11-05", 30, BANK, null), entry("2026-11-12", 40, null, BANK), entry("2026-11-22", 50, OTHER, null), entry("2026-11-21", 10, BANK, OTHER)]

    it("どちらかに記録のある日ごとに2口座の残高を足し、現在の合計を変えない", () => {
        const plan = planAccountMerge(source, target, entries)
        assert.deepEqual(plan.records, [{ date: "2026-11-10", balance: 1200 }, { date: "2026-11-20", balance: 3040 }])
        assert.equal(plan.mergedBalance, computeBalance(source, entries) + computeBalance(target, entries))
        const after = [entry("2026-11-05", 30, OTHER, null), entry("2026-11-12", 40, null, OTHER), entry("2026-11-22", 50, OTHER, null)]
        const merged = { ...target, openingBalance: plan.newOpeningBalance, balanceRecords: plan.records }
        assert.equal(computeBalance(merged, after), plan.mergedBalance)
        assert.equal(computeBalance(merged, after, "2026-11-08"), 270)
    })

    it("基準日が違って数える取引が変わっても、現在の合計を変えない", () => {
        const late = { ...source, openingDate: "2026-11-25", balanceRecords: [] }
        const plan = planAccountMerge(late, target, entries)
        const after = [entry("2026-11-05", 30, OTHER, null), entry("2026-11-12", 40, null, OTHER), entry("2026-11-22", 50, OTHER, null)]
        assert.equal(computeBalance({ ...target, openingBalance: plan.newOpeningBalance, balanceRecords: plan.records }, after), plan.mergedBalance)
    })

    it("結合先が記録できない口座なら、記録を作らず初期残高で合計を保つ", () => {
        const plan = planAccountMerge(source, { ...target, balanceRecords: [] }, entries, false)
        assert.deepEqual(plan.records, [])
        const after = [entry("2026-11-05", 30, OTHER, null), entry("2026-11-12", 40, null, OTHER), entry("2026-11-22", 50, OTHER, null)]
        assert.equal(computeBalance({ ...target, openingBalance: plan.newOpeningBalance, balanceRecords: [] }, after), plan.mergedBalance)
    })

    it("記録が無ければ従来どおり初期残高だけで合わせる", () => {
        assert.deepEqual(planAccountMerge({ ...source, balanceRecords: [] }, { ...target, balanceRecords: [] }, entries).records, [])
    })
})

describe("片側をまとめた手入力の振替（#2082）", () => {
    const manual: MatchSides = { kind: "TRANSFER", amount: 500, date: "2026-12-01", fromAccountId: BANK, toAccountId: OTHER, matchedSides: ["EXPENSE"] }

    it("まとめた側の別の明細と、両側を持つ振替の明細は候補にしない。反対側は候補のまま", () => {
        const base = { amount: 500, date: "2026-12-02" }
        assert.equal(manualFitsStatement({ ...base, kind: "EXPENSE", fromAccountId: BANK, toAccountId: null }, manual), false)
        assert.equal(manualFitsStatement({ ...base, kind: "TRANSFER", fromAccountId: BANK, toAccountId: OTHER }, manual), false)
        assert.equal(manualFitsStatement({ ...base, kind: "INCOME", fromAccountId: null, toAccountId: OTHER }, manual), true)
    })
})

describe("記録とZaimの残高のどちらを出すか（#2077）", () => {
    const record = { date: "2026-12-20", balance: 100, updatedAt: "2026-12-20T03:00:00.000Z", zaimAmount: null }

    it("新しいほうを出し、Zaimが更新されたら戻る", () => {
        assert.equal(prefersBalanceRecord(record, { amount: 90, lastUpdatedAt: "2026-12-10T00:00:00Z" }), true)
        assert.equal(prefersBalanceRecord(record, { amount: 90, lastUpdatedAt: "2026-12-21T00:00:00Z" }), false)
        assert.equal(prefersBalanceRecord(null, { amount: 90, lastUpdatedAt: "2026-12-10T00:00:00Z" }), false)
    })

    it("同じ日（JST）なら、保存した時刻と比べる", () => {
        assert.equal(prefersBalanceRecord(record, { amount: 90, lastUpdatedAt: "2026-12-20T01:00:00Z" }), true)
        assert.equal(prefersBalanceRecord(record, { amount: 90, lastUpdatedAt: "2026-12-20T05:00:00Z" }), false)
    })

    it("更新時刻が取れない口座は、控えたZaimの残高から変わるまで記録を出す", () => {
        assert.equal(prefersBalanceRecord({ ...record, zaimAmount: 90 }, { amount: 90, lastUpdatedAt: null }), true)
        assert.equal(prefersBalanceRecord({ ...record, zaimAmount: 90 }, { amount: 95, lastUpdatedAt: null }), false)
        assert.equal(prefersBalanceRecord(record, { amount: 90, lastUpdatedAt: null }), false)
    })

    it("証券・投資とポイントの口座は対象外。残高を直すが記録になるのは、明細が届くか記録のある口座", () => {
        assert.equal(canRecordBalance({ kind: "SECURITIES", purpose: null }), false)
        assert.equal(canRecordBalance({ kind: "BANK", purpose: "INVESTMENT" }), false)
        assert.equal(canRecordBalance({ kind: "POINT", purpose: null }), false)
        assert.equal(adjustsByRecord({ kind: "BANK", purpose: null, hasStatementFeed: true }, false), true)
        assert.equal(adjustsByRecord({ kind: "CASH", purpose: null, hasStatementFeed: false }, false), false)
        assert.equal(adjustsByRecord({ kind: "CASH", purpose: null, hasStatementFeed: false }, true), true)
    })
})

describe("手入力の取引と、後から届いた明細（#2077）", () => {
    const sides = (kind: string, from: number | null, to: number | null, over: Partial<MatchSides> = {}): MatchSides => ({
        kind, amount: 5000, date: "2026-12-10", fromAccountId: from, toAccountId: to, ...over,
    })

    it("同じ口座・同じ向き・同じ金額で、前後3日以内なら候補にする", () => {
        assert.equal(manualFitsStatement(sides("INCOME", null, BANK), sides("INCOME", null, BANK, { date: "2026-12-13" })), true)
        assert.equal(manualFitsStatement(sides("INCOME", null, BANK), sides("INCOME", null, BANK, { date: "2026-12-14" })), false)
        assert.equal(manualFitsStatement(sides("INCOME", null, BANK), sides("INCOME", null, OTHER)), false)
        assert.equal(manualFitsStatement(sides("EXPENSE", BANK, null), sides("EXPENSE", BANK, null, { amount: 5001 })), false)
    })

    it("片側の入出金は、その口座を含む手入力の振替と合う。向きが逆なら合わない", () => {
        const transfer = sides("TRANSFER", BANK, OTHER)
        assert.equal(manualFitsStatement(sides("EXPENSE", BANK, null), transfer), true)
        assert.equal(manualFitsStatement(sides("INCOME", null, OTHER), transfer), true)
        assert.equal(manualFitsStatement(sides("INCOME", null, BANK), transfer), false)
        assert.equal(manualFitsStatement(sides("TRANSFER", BANK, OTHER), transfer), true)
        assert.equal(manualFitsStatement(sides("TRANSFER", BANK, CARD), transfer), false)
        assert.equal(manualFitsStatement(transfer, sides("EXPENSE", BANK, null)), false)
    })

    it("分けた支払いは、その口座の分の金額で比べる", () => {
        const split = sides("EXPENSE", BANK, null, { amount: 8000, payments: [{ accountId: BANK, amount: 5000 }, { accountId: CARD, amount: 3000 }] })
        assert.equal(manualFitsStatement(sides("EXPENSE", BANK, null), split), true)
        assert.equal(manualFitsStatement(sides("EXPENSE", BANK, null, { amount: 8000 }), split), false)
    })

    it("まとめ方", () => {
        assert.equal(manualMergeMode("INCOME", "INCOME"), "same")
        assert.equal(manualMergeMode("INCOME", "TRANSFER"), "side")
        assert.equal(manualMergeMode("INCOME", "EXPENSE"), null)
        assert.equal(manualMergeMode("ADJUSTMENT", "ADJUSTMENT"), null)
    })

    it("候補1件が残高から外せる明細は1件だけ。候補の無い明細（口座未定だけのものを含む）は外さない", () => {
        assert.equal(pickUncountedStatements([{ id: 1, accountIds: [BANK], candidateIds: [9] }, { id: 2, accountIds: [BANK], candidateIds: [9] }]).size, 1)
        assert.deepEqual([...pickUncountedStatements([{ id: 1, accountIds: [BANK], candidateIds: [] }])], [])
        // 1 が 8 を先に取っても、8 しか候補の無い 2 のために組み替える
        assert.deepEqual([...pickUncountedStatements([{ id: 1, accountIds: [BANK], candidateIds: [8, 9] }, { id: 2, accountIds: [BANK], candidateIds: [8] }])].sort(), [1, 2])
    })

    it("手入力の振替1件に出金側・入金側の明細が届いたら、口座が違うので両方外す", () => {
        const out = { id: 1, accountIds: [BANK], candidateIds: [9] }
        const into = { id: 2, accountIds: [OTHER], candidateIds: [9] }
        assert.deepEqual([...pickUncountedStatements([out, into])].sort(), [1, 2])
        // 両側を持つ振替の明細が候補を使い切ったら、片側の明細は外さない
        assert.deepEqual([...pickUncountedStatements([out, into, { id: 3, accountIds: [BANK, OTHER], candidateIds: [9] }])], [3])
    })
})

describe("残高の読み取り（#2077）", () => {
    const encode = (text: string) => new TextEncoder().encode(text)

    it("新しい順のCSVから、日付ごとの最後の残高を取る（見出しの引用符が1つ多いファイルも読む）", () => {
        const csv = [
            '""日付","内容","出金金額(円)","入金金額(円)","残高(円)","メモ"',
            '"2026/12/03","架空ストア","1,000","","9,500","-"',
            '"2026/12/03","振込","","500","10,500","-"',
            '"2026/12/01","架空食堂","2,000","","10,000","-"',
        ].join("\r\n")
        const read = readBalanceCsv(encode(csv))
        assert.deepEqual(read.rows, [{ date: "2026-12-01", balance: 10000 }, { date: "2026-12-03", balance: 9500 }])
        assert.equal(read.skipped, 0)
    })

    it("古い順・前置きの行・マイナス残高・読めない行に対応する", () => {
        const csv = "口座番号,0000000\n取引日,摘要,お支払金額,お預り金額,差引残高\n20261201,A,300,,-300\n20261201,B,,1000,700\n合計,,300,1000,\n"
        const read = readBalanceCsv(encode(csv))
        assert.deepEqual([read.rows, read.skipped], [[{ date: "2026-12-01", balance: 700 }], 1])
        assert.deepEqual(read.entries.map((e) => [e.change, e.description, e.nature]), [[-300, "A", "expense"], [1000, "B", "income"]])
    })

    it("入出金が符号付きの1列なら、値の符号のまま入金と出金にする", () => {
        for (const name of ["入出金(円)", "出入金額", "お支払・お預り金額"]) {
            const csv = `日付,内容,${name},残高(円)\n2026/12/01,A,-300,700\n2026/12/02,B,"+1,000",1700\n`
            const read = readBalanceCsv(encode(csv))
            assert.deepEqual(read.entries.map((e) => [e.change, e.nature]), [[-300, "expense"], [1000, "income"]], name)
        }
    })

    it("入出金の言葉を含む金額でない列は、金額の列にしない", () => {
        const csv = "日付,入出金区分,お支払先,お支払金額,お預り残高,お預り金額\n2026/12/01,出金,A,300,700,\n2026/12/02,入金,B,,1700,1000\n"
        assert.deepEqual(readBalanceCsv(encode(csv)).entries.map((e) => e.change), [-300, 1000])
    })

    it("「明細」を含んでいても、金額だと分かる見出しは金額の列にする（#2237）", () => {
        for (const name of ["入出金明細金額", "入出金明細(円)"]) {
            const read = readBalanceCsv(encode(`日付,${name},摘要,残高\n2026/12/01,-300,A,700\n`))
            assert.deepEqual(read.entries.map((e) => [e.change, e.description]), [[-300, "A"]], name)
        }
        const read = readBalanceCsv(encode("日付,出金明細,出金明細金額,入金明細金額,残高\n2026/12/01,A,300,,700\n"))
        assert.deepEqual(read.entries.map((e) => [e.change, e.description]), [[-300, "A"]])
    })

    it("出金か入金の片方の列だけなら、その列の向きにする", () => {
        const change = (name: string) => readBalanceCsv(encode(`日付,${name},残高\n2026/12/01,300,700\n`)).entries[0].change
        assert.deepEqual([change("出金金額"), change("入金金額")], [-300, 300])
    })

    it("摘要から動きの種類を推定する（#2231）", () => {
        assert.equal(statementNature("ATM 架空銀行", -1000), "cash_withdrawal")
        assert.equal(statementNature("ＡＴＭ　架空銀行", 1000), "cash_deposit")
        assert.equal(statementNature("口座振替 架空カードサービス", -1000), "card_payment")
        assert.equal(statementNature("普通　円　旅行", -1000), "transfer")
        assert.equal(statementNature("口座振替 架空水道", -1000), "expense")
        assert.equal(statementNature("利息", 5), "income")
    })

    it("残高の列が無ければ理由を出す", () => {
        assert.throws(() => readBalanceCsv(encode("日付,金額\n2026/12/01,100\n")), /残高の列/)
    })

    it("日付の表記", () => {
        assert.equal(parseCsvDate("2026年1月2日"), "2026-01-02")
        assert.equal(parseCsvDate("2026/12/25 10:30"), "2026-12-25")
        assert.equal(parseCsvDate("2026/13/01"), null)
    })

    it("つながりで決まらなければ日付の並び、それでも決まらなければ既定の向き", () => {
        const row = (date: string, balance: number) => ({ date, change: null, balance })
        assert.deepEqual(dayEndBalances([row("2026-12-02", 5), row("2026-12-01", 4), row("2026-12-01", 3)]), [{ date: "2026-12-01", balance: 4 }, { date: "2026-12-02", balance: 5 }])
        assert.equal(dayEndBalances([row("2026-12-01", 4), row("2026-12-01", 3)], "desc")[0].balance, 4)
        assert.equal(dayEndBalances([row("2026-12-01", 4), row("2026-12-01", 3)], "asc")[0].balance, 3)
    })

    it("画像の日付: 年なしは直近の過去、日付なしは今日、先の日付は使わない", () => {
        assert.equal(resolveImageDate("12-31", "2027-01-05"), "2026-12-31")
        assert.equal(resolveImageDate("01-05", "2027-01-05"), "2027-01-05")
        assert.equal(resolveImageDate(null, "2027-01-05"), "2027-01-05")
        assert.equal(resolveImageDate("2027-01-06", "2027-01-05"), null)
        assert.equal(resolveImageDate("不明", "2027-01-05"), null)
    })

    it("画像の結果を口座ごと・日付ごとにまとめ、カードの未払いはマイナスにする", () => {
        const accounts = [{ id: BANK, name: "架空銀行", kind: "BANK" }, { id: CARD, name: "架空カード", kind: "CARD" }]
        const row = (accountId: number | null, date: string | null, change: number | null, balance: number, accountLabel = "") => ({ accountId, date, change, balance, accountLabel })
        const text = JSON.stringify({
            rows: [row(BANK, "12-03", -100, 900), row(BANK, "12-03", 200, 1000), row(CARD, null, null, 4000), row(99, null, null, 7, "知らない銀行"), row(BANK, "2099-01-01", null, 1)],
        })
        const result = parseBalanceImage({ text, refused: false }, accounts, "2026-12-10")
        const entry = (change: number, balance: number, nature: string) => ({
            date: "2026-12-03", change, balance, description: "", nature, counterAccountId: null, categoryId: null,
        })
        assert.deepEqual(result, {
            groups: [
                { accountId: BANK, label: "", rows: [{ date: "2026-12-03", balance: 900 }], entries: [entry(-100, 900, "expense"), entry(200, 1000, "income")] },
                { accountId: CARD, label: "", rows: [{ date: "2026-12-10", balance: -4000 }], entries: [] },
                { accountId: null, label: "知らない銀行", rows: [{ date: "2026-12-10", balance: 7 }], entries: [] },
            ],
            skipped: 1,
        })
        assert.throws(() => parseBalanceImage({ text: '{"rows":[]}', refused: false }, accounts, "2026-12-10"), /読み取れません/)
    })

    it("残高の無い明細の行は取引だけを返し、日付の無い行は取引にしない", () => {
        const accounts = [{ id: CARD, name: "架空カード", kind: "CARD" }]
        const text = JSON.stringify({
            rows: [
                { accountId: CARD, date: "12-05", change: -500, balance: null, description: " 架空商店 ", nature: "expense", counterAccountId: 99, categoryId: 3 },
                { accountId: CARD, date: null, change: -500, balance: null },
            ],
        })
        const result = parseBalanceImage({ text, refused: false }, accounts, "2026-12-10")
        assert.equal(result.skipped, 1)
        assert.deepEqual(result.groups[0].rows, [])
        assert.deepEqual(result.groups[0].entries, [
            { date: "2026-12-05", change: -500, balance: null, description: "架空商店", nature: "expense", counterAccountId: null, categoryId: 3 },
        ])
    })

    it("保存する前の検証", () => {
        const ok = { accountId: 1, date: "2026-12-01", balance: "-1,200" }
        assert.deepEqual(parseBalanceRecords([ok], "2026-12-10"), { ok: true, value: [{ accountId: 1, date: "2026-12-01", balance: -1200, source: "MANUAL", zaimAmount: null }] })
        for (const bad of [[], [ok, ok], [{ ...ok, date: "2026-12-11" }], [{ ...ok, balance: "" }], [{ ...ok, accountId: 0 }]]) {
            assert.equal(parseBalanceRecords(bad, "2026-12-10").ok, false)
        }
    })
})

describe("複数の画像の読み取り結果をまとめる", () => {
    const row = (date: string, balance: string) => ({ date, balance, checked: true })

    it("同じ日付・金額は1行にし、日付の新しい順に並べる", () => {
        const merged = mergeReadRows([row("2026-12-10", "100")], [row("2026-12-11", "200"), row("2026-12-10", "100")])
        assert.deepEqual(merged, [row("2026-12-11", "200"), row("2026-12-10", "100")])
    })

    it("同じ日付で金額が違う行は、チェックを外して残す", () => {
        const merged = mergeReadRows([row("2026-12-10", "100")], [row("2026-12-10", "300")])
        assert.deepEqual(merged, [row("2026-12-10", "100"), { ...row("2026-12-10", "300"), checked: false }])
    })
})
