import assert from "node:assert/strict"
import test from "node:test"

import { buildLedgerCsv, buildSettingsCsv, toCsv, type ExportEntry, type ExportRecord } from "@/lib/ledger-export"

const lines = (csv: string) => csv.slice(1).trimEnd().split("\r\n")

const entry: ExportEntry = {
    id: 1,
    date: "2030-01-05",
    time: null,
    kind: "EXPENSE",
    status: "CONFIRMED",
    amount: 500,
    fromAccount: "架空カード",
    toAccount: null,
    place: "架空商店",
    memo: null,
    excludeFromTotals: false,
    origin: "SOURCE",
    sourceProvider: "mf",
    sourceFromName: "架空カード会社",
    sourceToName: null,
}

const record = (over: Partial<ExportRecord>): ExportRecord => ({
    provider: "mf",
    externalId: "100",
    date: "2030-01-05",
    amount: 500,
    kind: "expense",
    fromName: "架空カード会社",
    toName: null,
    place: null,
    state: "ACTIVE",
    entryId: 1,
    duplicateOfEntryId: null,
    ignored: false,
    ...over,
})

test("toCsv は区切り文字を引用し、数式として動く文字列を無効にする", () => {
    assert.equal(toCsv([['a,"b"', "=1+1", "-abc", -500, "-500", null]]), '\uFEFF"a,""b""",\'=1+1,\'-abc,-500,-500,\r\n')
})

test("取引には結び付く明細idと、まとめた明細idが付く", () => {
    const csv = buildLedgerCsv(
        [entry],
        [record({}), record({ provider: "zaim", externalId: "200", entryId: null, duplicateOfEntryId: 1, ignored: true })]
    )
    const rows = lines(csv)
    assert.equal(rows.length, 2)
    assert.ok(rows[1].startsWith("取引,1,2030-01-05,,支出,確定,500,架空カード,"))
    assert.ok(rows[1].endsWith(",ME,架空カード会社,,ME:100,Zaim:200"))
})

test("取引にしていない明細は、理由を付けた行になる", () => {
    const rows = lines(
        buildLedgerCsv(
            [entry],
            [
                record({ externalId: "101", entryId: null, duplicateOfEntryId: 1 }),
                record({ externalId: "102", entryId: null, ignored: true }),
                record({ externalId: "103", entryId: null }),
                record({ externalId: "104", entryId: 9 }),
            ]
        )
    ).slice(2)
    assert.deepEqual(
        rows.map((row) => row.split(",")[5]),
        ["重複の確認待ち", "削除・対象外", "取引なし（一致）", "期間外の取引に反映"]
    )
})

test("取得元の一覧は、口座と投資資産の今の取得元を出す", () => {
    const account = {
        id: 1,
        name: "架空銀行",
        hidden: false,
        hasStatementFeed: true,
        importProvider: "mf",
        importSwitchDate: "2030-01-01",
        balanceProvider: null,
        mappedNames: [
            { provider: "zaim", name: "架空銀行Z" },
            { provider: "mf", name: "架空銀行M" },
        ],
    }
    const asset = {
        name: "架空ファンド",
        parentName: null,
        hidden: false,
        isValuationTarget: true,
        valuationSource: "ZAIM" as const,
        zaimAlias: "架空",
        moneyForwardAlias: null,
        recordedOn: "2029-12-28",
    }
    const rows = lines(buildSettingsCsv([account], [asset], "2030-02-01"))
    assert.equal(rows[1], "口座,架空銀行,,,ME,2030-01-01,ME,架空銀行Z,架空銀行M,")
    assert.equal(rows[2], "投資資産,架空ファンド,,,Zaim,,,架空,,2029-12-28")
})
