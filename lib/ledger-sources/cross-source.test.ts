import assert from "node:assert/strict"
import { test } from "node:test"

import { decideCrossSource, mergedTransfer, relateAcrossSources, type CrossSourceFacet } from "@/lib/ledger-sources/cross-source"
import { acceptsRecord, earliestMfSwitchDate, usesCrossSource, type AccountImportSetting } from "@/lib/ledger-sources/routing"

const facet = (over: Partial<CrossSourceFacet>): CrossSourceFacet => ({
    kind: "EXPENSE",
    date: "2027-01-05",
    amount: 3000,
    fromAccountId: null,
    toAccountId: null,
    ...over,
})
const transfer = (from: number | null, to: number | null, over: Partial<CrossSourceFacet> = {}) =>
    facet({ kind: "TRANSFER", fromAccountId: from, toAccountId: to, ...over })

test("振替どうしは向きを問わず同じ", () => {
    assert.equal(relateAcrossSources(transfer(2, 1), transfer(1, 2)), "exact")
    assert.equal(relateAcrossSources(transfer(1, 3), transfer(1, 2)), null)
})

test("振替と片側の支出・収入は同じ", () => {
    assert.equal(relateAcrossSources(facet({ fromAccountId: 1 }), transfer(1, 2)), "exact")
    assert.equal(relateAcrossSources(transfer(1, 2), facet({ kind: "INCOME", toAccountId: 2 })), "exact")
    assert.equal(relateAcrossSources(facet({ fromAccountId: 9 }), transfer(1, 2)), null)
})

test("金額違い・4日以上のずれは別のもの", () => {
    assert.equal(relateAcrossSources(facet({ fromAccountId: 1, amount: 1 }), transfer(1, 2)), null)
    assert.equal(relateAcrossSources(facet({ fromAccountId: 1, date: "2027-01-09" }), transfer(1, 2)), null)
})

test("候補が1件で日付も同じならまとめ、ずれ・複数・支出と収入の分かれ方は人に確かめる", () => {
    const incoming = facet({ fromAccountId: 1 })
    assert.equal(decideCrossSource(incoming, [transfer(1, 2)]).action, "merge")
    assert.equal(decideCrossSource(incoming, [transfer(1, 2, { date: "2027-01-06" })]).action, "hold")
    assert.equal(decideCrossSource(incoming, [transfer(1, 2), transfer(1, 3)]).action, "hold")
    assert.equal(decideCrossSource(incoming, [facet({ kind: "INCOME", toAccountId: 2 })]).action, "hold")
    assert.equal(decideCrossSource(incoming, [transfer(4, 5)]).action, "create")
})

test("残す振替の口座は、届いた振替・分かれた支出と収入から決める", () => {
    assert.deepEqual(mergedTransfer(transfer(1, 2), facet({ fromAccountId: 1 })), { fromAccountId: 1, toAccountId: 2 })
    assert.deepEqual(mergedTransfer(facet({ kind: "INCOME", toAccountId: 2 }), facet({ fromAccountId: 1 })), { fromAccountId: 1, toAccountId: 2 })
})

const accounts = new Map<number, AccountImportSetting>([
    [1, { id: 1, importProvider: "mf", importSwitchDate: "2027-01-01" }],
    [2, { id: 2, importProvider: null, importSwitchDate: null }],
    [3, { id: 3, importProvider: "mf", importSwitchDate: "2027-02-01" }],
])
const ids: Record<string, number> = { mf: 1, zaim: 2, later: 3 }
const accountIdOf = (name: string) => ids[name] ?? null
const expense = (from: string, date = "2027-01-10") => ({ kind: "EXPENSE" as const, date, fromName: from, toName: null })
const move = (from: string, to: string) => ({ kind: "TRANSFER" as const, date: "2027-01-10", fromName: from, toName: to })

test("切り替え日以降はMEだけ、それより前はZaimだけ取り込む", () => {
    assert.equal(acceptsRecord("zaim", expense("mf"), accountIdOf, accounts), false)
    assert.equal(acceptsRecord("mf", expense("mf"), accountIdOf, accounts), true)
    assert.equal(acceptsRecord("zaim", expense("mf", "2026-12-31"), accountIdOf, accounts), true)
    assert.equal(acceptsRecord("mf", expense("mf", "2026-12-31"), accountIdOf, accounts), false)
    assert.equal(acceptsRecord("mf", expense("later"), accountIdOf, accounts), false)
})

test("片側だけがMEの振替は両方から受け、対応の無いME口座名は取り込まない", () => {
    assert.equal(acceptsRecord("zaim", move("zaim", "mf"), accountIdOf, accounts), true)
    assert.equal(acceptsRecord("mf", move("zaim", "mf"), accountIdOf, accounts), true)
    assert.equal(acceptsRecord("mf", move("mf", "unknown"), accountIdOf, accounts), false)
    assert.equal(acceptsRecord("zaim", move("mf", "unknown"), accountIdOf, accounts), true)
    assert.equal(acceptsRecord("mf", expense("unknown"), accountIdOf, accounts), false)
})

test("MEの口座をすべてZaimへ戻しても、MEの記録があれば重複を突き合わせる", () => {
    const reverted = [accounts.get(2)!]
    assert.equal(usesCrossSource(accounts.values(), false), true)
    assert.equal(usesCrossSource(reverted, true), true)
    assert.equal(usesCrossSource(reverted, false), false)
    // 戻した後に届くMEの期間のZaim明細は取り込み対象で、MEで作った取引とまとまる
    assert.equal(acceptsRecord("zaim", expense("mf"), accountIdOf, new Map()), true)
    assert.equal(decideCrossSource(facet({ fromAccountId: 1 }), [facet({ fromAccountId: 1 })]).action, "merge")
})

test("最も早い切り替え日。MEの口座が無ければ null", () => {
    assert.equal(earliestMfSwitchDate(accounts.values()), "2027-01-01")
    assert.equal(earliestMfSwitchDate([accounts.get(2)!]), null)
})
