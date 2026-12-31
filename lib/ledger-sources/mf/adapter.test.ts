import assert from "node:assert/strict"
import { test } from "node:test"

import { findAccountMapping } from "@/lib/ledger-sources/mapping"
import { parseMfInstitutionBalances, pickMfBalanceSources, withoutPointMappings } from "@/lib/ledger-sources/mf/balances"
import { isSameAccountDetailChange } from "@/lib/ledger-sources/sync-plan"
import { parseMfTransactions } from "@/lib/ledger-sources/mf/adapter"
import { matchMfOnlineAccounts } from "@/lib/ledger-sources/mf/online-accounts"
import { acceptsRecord } from "@/lib/ledger-sources/routing"

const entry = (over: Record<string, unknown>) => ({
    id: 1,
    date: "2027-01-05",
    amount: 1200,
    category: "食費",
    genre: "外食",
    account: "サンプル銀行",
    toAccount: "",
    place: "",
    name: "テスト食堂",
    comment: "",
    mode: "payment",
    ...over,
})

test("内容をお店にし、未分類は分類なし、計算対象外は集計に含めない", () => {
    const snapshot = parseMfTransactions({
        fetchedAt: "2027-01-06T08:10:00+09:00",
        months: ["202612"],
        entries: [entry({}), entry({ id: 2, category: "未分類", genre: "未分類", excluded: true })],
    })
    assert.equal(snapshot.provider, "mf")
    assert.equal(snapshot.records[0].place, "テスト食堂")
    assert.equal(snapshot.records[0].excluded, null)
    assert.equal(snapshot.records[1].category, null)
    assert.equal(snapshot.records[1].excluded, true)
})

test("19桁の文字列のidは桁を落とさず、桁落ちした数値のidは取り込まない", () => {
    const snapshot = parseMfTransactions({
        entries: [
            entry({ id: "1234567890123456789" }),
            entry({ id: "1234567890123456788" }),
            entry({ id: Number("1234567890123456789") }),
            entry({ id: "abc" }),
        ],
    })
    assert.deepEqual(snapshot.records.map((r) => r.externalId), ["1234567890123456789", "1234567890123456788"])
    assert.equal(snapshot.skippedNoId, 2)
})

test("読めた月が無ければ、当月を推定せず「見当たらない」の対象にしない", () => {
    const snapshot = parseMfTransactions({ fetchedAt: "2027-01-06T08:10:00+09:00", months: [], entries: [] })
    assert.deepEqual(snapshot.coveredMonths, [])
})

test("振替は先の口座を出金元にする", () => {
    const [record] = parseMfTransactions({ entries: [entry({ mode: "transfer", toAccount: "テスト電子マネー" })] }).records
    assert.equal(record.kind, "TRANSFER")
    assert.equal(record.fromName, "サンプル銀行")
    assert.equal(record.toName, "テスト電子マネー")
})

test("残高は金融機関ごとに預金と負債を分けて合算し、銘柄は含めない", () => {
    const result = parseMfInstitutionBalances({
        balances: [
            { name: "普通", account: "サンプル銀行", amount: 1000, kind: "deposit", lastUpdatedAt: "2027-01-06T08:00:00+09:00" },
            { name: "定期", account: "サンプル銀行", amount: 500, kind: "deposit", lastUpdatedAt: "2027-01-05T08:00:00+09:00" },
            { name: "借入", account: "サンプル銀行", amount: -300, kind: "liability" },
        ],
        holdings: [{ name: "テスト投信", account: "サンプル銀行", amount: 9999 }],
    })
    assert.deepEqual(result.deposits, [{ name: "サンプル銀行", amount: 1500, lastUpdatedAt: "2027-01-05T08:00:00+09:00" }])
    assert.deepEqual(result.liabilities.map((l) => l.amount), [-300])
})

test("内訳があれば口座名を「連携先／内訳」にする。振替は両側", () => {
    const [expense, income, transfer] = parseMfTransactions({
        entries: [
            entry({ id: 1, account: "架空カード", accountDetail: "本人 架空ゴールド" }),
            entry({ id: 2, mode: "income", account: "", toAccount: "架空銀行", accountDetail: "架空の目的別" }),
            entry({ id: 3, mode: "transfer", account: "架空銀行", toAccount: "架空銀行", accountDetail: "代表", toAccountDetail: "旅行" }),
        ],
    }).records
    assert.equal(expense.fromName, "架空カード／本人 架空ゴールド")
    assert.equal(income.toName, "架空銀行／架空の目的別")
    assert.deepEqual([transfer.fromName, transfer.toName], ["架空銀行／代表", "架空銀行／旅行"])
})

test("内訳の行に対応が無ければ連携先の対応に従う。Zaimの名前は分けない", () => {
    const byName = new Map([["架空カード", 1], ["架空カード／本人 A", 2]])
    assert.equal(findAccountMapping("mf", "架空カード／本人 A", byName), 2)
    assert.equal(findAccountMapping("mf", "架空カード／家族 B", byName), 1)
    assert.equal(findAccountMapping("zaim", "架空カード／家族 B", byName), undefined)
})

test("口座名の違いが内訳だけで対応先が同じなら、同じ口座とみなす", () => {
    const accountIdOf = (name: string) => (name === "架空カード／本人 A" ? 2 : 1)
    const prev = { fromName: "架空カード", toName: null }
    assert.equal(isSameAccountDetailChange(prev, { fromName: "架空カード／家族 B", toName: null }, accountIdOf), true)
    assert.equal(isSameAccountDetailChange(prev, { fromName: "架空カード／本人 A", toName: null }, accountIdOf), false)
    assert.equal(isSameAccountDetailChange(prev, { fromName: "別のカード", toName: null }, accountIdOf), false)
})

test("内訳の行を別の口座へ対応付けた金融機関は、合計でなく行ごとの残高を使う", () => {
    const { deposits, depositRows } = parseMfInstitutionBalances({
        balances: [
            { name: "代表", account: "架空銀行", amount: 1000, kind: "deposit" },
            { name: "旅行", account: "架空銀行", amount: 500, kind: "deposit" },
        ],
    })
    const names = (mappings: { externalName: string; accountId: number }[]) => pickMfBalanceSources(deposits, depositRows, mappings).map((s) => s.name)
    assert.deepEqual(names([{ externalName: "架空銀行", accountId: 1 }]), ["架空銀行"])
    assert.deepEqual(names([{ externalName: "架空銀行", accountId: 1 }, { externalName: "架空銀行／明細の内訳", accountId: 1 }]), ["架空銀行"])
    assert.deepEqual(names([{ externalName: "架空銀行", accountId: 1 }, { externalName: "架空銀行／旅行", accountId: 2 }]), ["架空銀行／代表", "架空銀行／旅行"])
})

const balanceNames = (result: { name: string; amount: number }[]) => result.map((s) => [s.name, s.amount])

test("同じ口座へ対応付けた内訳の行は足し合わせる。もう一方の側の行の対応では分けない", () => {
    const { deposits, depositRows, liabilities, liabilityRows } = parseMfInstitutionBalances({
        balances: [
            { name: "代表", account: "架空銀行", amount: 1000, kind: "deposit" },
            { name: "旅行", account: "架空銀行", amount: 500, kind: "deposit" },
            { name: "貯蓄", account: "架空銀行", amount: 300, kind: "deposit" },
            { name: "借入", account: "架空銀行", amount: -200, kind: "liability" },
        ],
    })
    const mappings = [
        { externalName: "架空銀行", accountId: 1 },
        { externalName: "架空銀行／旅行", accountId: 2 },
        { externalName: "架空銀行／貯蓄", accountId: 2 },
    ]
    assert.deepEqual(balanceNames(pickMfBalanceSources(deposits, depositRows, mappings, { otherRows: liabilityRows })), [
        ["架空銀行／代表", 1000],
        ["架空銀行／旅行", 800],
    ])
    assert.deepEqual(balanceNames(pickMfBalanceSources(liabilities, liabilityRows, mappings, { otherRows: depositRows })), [["架空銀行", -200]])
})

test("証券の口座は、連携先も同じ口座でも内訳の行の残高を使う", () => {
    const { deposits, depositRows } = parseMfInstitutionBalances({
        balances: [{ name: "預り金", account: "架空証券", amount: 700, kind: "deposit" }],
    })
    const mappings = [
        { externalName: "架空証券", accountId: 3 },
        { externalName: "架空証券／預り金", accountId: 3 },
    ]
    assert.deepEqual(balanceNames(pickMfBalanceSources(deposits, depositRows, mappings, { rowOnlyAccountIds: new Set([3]) })), [["架空証券／預り金", 700]])
})

test("相手の口座が「未設定」の振替は、口座名なしにして取り込む（#2155）", () => {
    const [transfer, expense] = parseMfTransactions({
        entries: [
            entry({ id: 1, mode: "transfer", account: "架空カード", toAccount: "未設定", accountDetail: "A" }),
            entry({ id: 2, account: "未設定" }),
        ],
    }).records
    assert.deepEqual([transfer.fromName, transfer.toName], ["架空カード／A", null])
    const accounts = new Map([[1, { id: 1, importProvider: "mf", importSwitchDate: "2027-01-01" }]])
    const accountIdOf = (name: string) => (name === "架空カード／A" ? 1 : null)
    assert.equal(acceptsRecord("mf", transfer, accountIdOf, accounts), true)
    assert.equal(acceptsRecord("mf", expense, accountIdOf, accounts), false)
})

test("連携口座の一覧は、表記が違っても前方一致で当て、当たらないものだけを足す（#2155）", () => {
    const { updatedAt, missing } = matchMfOnlineAccounts(
        ["架空カード", "架空カード (ID連携)", "架空銀行"],
        [
            { name: "架空カード", lastUpdatedAt: "2027-01-01T00:00:00+09:00" },
            { name: "架空銀行 (法人)", lastUpdatedAt: "2027-01-02T00:00:00+09:00" },
            { name: "架空電子マネー", lastUpdatedAt: null },
        ]
    )
    assert.equal(updatedAt.get("架空カード"), "2027-01-01T00:00:00+09:00")
    assert.equal(updatedAt.get("架空カード (ID連携)"), undefined)
    assert.equal(updatedAt.get("架空銀行"), "2027-01-02T00:00:00+09:00")
    assert.deepEqual(missing, ["架空電子マネー"])
})

test("残高の応答から、読んだ時刻と停止・遅れの理由を取り出す", () => {
    const fetchedAt = "2027-01-06T08:10:00+09:00"
    const normal = parseMfInstitutionBalances({ fetchedAt, stale: false, stopped: null, balances: [] })
    assert.deepEqual([normal.fetchedAt, normal.warning], [fetchedAt, null])
    assert.match(parseMfInstitutionBalances({ fetchedAt, stale: true }).warning ?? "", /18時間以上.*読み取りの失敗/)
    assert.match(parseMfInstitutionBalances({ fetchedAt, stopped: { since: fetchedAt, reason: "ログイン切れ" } }).warning ?? "", /停止しています（ログイン切れ）/)
    assert.match(parseMfInstitutionBalances({ empty: true, stale: true }).warning ?? "", /まだありません/)
})

test("「取らない」の口座の新しい明細は取り込まず、Zaimの口座との振替は取り込む（#2193）", () => {
    const accounts = new Map([
        [1, { id: 1, importProvider: "none", importSwitchDate: null }],
        [2, { id: 2, importProvider: null, importSwitchDate: null }],
    ])
    const accountIdOf = (name: string) => (name === "架空の財布" ? 1 : name === "架空銀行" ? 2 : null)
    const date = "2027-02-01"
    assert.equal(acceptsRecord("zaim", { kind: "EXPENSE", date, fromName: "架空の財布", toName: null }, accountIdOf, accounts), false)
    assert.equal(acceptsRecord("zaim", { kind: "TRANSFER", date, fromName: "架空銀行", toName: "架空の財布" }, accountIdOf, accounts), true)
    assert.equal(acceptsRecord("zaim", { kind: "EXPENSE", date, fromName: "未対応の名前", toName: null }, accountIdOf, accounts), true)
})

test("MEのポイントは数量で読み、対応付けてもカードの合計を分けない（#2195）", () => {
    const parsed = parseMfInstitutionBalances({
        balances: [{ name: "カードA", account: "カード会社", amount: -5000, kind: "liability", lastUpdatedAt: null }],
        points: [
            { name: "Aポイント", account: "カード会社", amount: 1200, unit: "point", value: 600, lastUpdatedAt: null },
            { name: "壊れた行", account: "カード会社", amount: null },
        ],
    })
    assert.deepEqual(parsed.pointRows, [{ name: "カード会社／Aポイント", amount: 1200, lastUpdatedAt: null }])
    const mappings = [
        { externalName: "カード会社", accountId: 1 },
        { externalName: "カード会社／Aポイント", accountId: 2 },
    ]
    const picked = (rows: typeof mappings) => pickMfBalanceSources(parsed.liabilities, parsed.liabilityRows, rows).map((b) => b.name)
    assert.deepEqual(picked(withoutPointMappings(mappings, new Set([2]), parsed)), ["カード会社"])
    // その回MEがポイントを返さなくても、カードの合計は使える
    assert.deepEqual(picked(withoutPointMappings(mappings, new Set([2]), { ...parsed, pointRows: [] })), ["カード会社"])
})
