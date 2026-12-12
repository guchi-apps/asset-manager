import assert from "node:assert/strict"
import { test } from "node:test"

import { AIDE_DATA_TOKEN_NAME } from "@/lib/aide-data/auth"
import { SOURCES } from "@/lib/aide-data/catalog"
import { handleCatalog, handleQuery, type AideDataDeps } from "@/lib/aide-data/handlers"
import type { AideData } from "@/lib/aide-data/query"

// DB の行には、出してはいけない列も一緒に載ってくる。目録の項目だけが返ることを確かめるため混ぜる。
const secret = { userId: "user-id", memo: "明細のメモ", email: "owner@example.com" }

function category(id: number, name: string, extra: Record<string, unknown> = {}) {
    return {
        ...secret,
        id,
        name,
        color: "#000000",
        order: id,
        currentValue: 120000,
        ownValue: 120000,
        costBasis: 100000,
        realizedGain: 0,
        parentId: null,
        isCash: false,
        isLiability: false,
        hidden: false,
        purpose: "INVESTMENT",
        lastUpdated: new Date("2026-03-20T03:00:00Z"),
        tagSettings: [{ groupId: 1, groupName: "資産クラス", optionId: 11, optionName: "株式" }],
        ...extra,
    }
}

function point(date: string, totalAssets: number) {
    return { date, totalAssets, totalCost: 100000, asset_1: totalAssets, cost_1: 100000 }
}

const data = {
    snapshot: async () => ({
        categories: [category(1, "架空ファンド"), category(2, "架空の借入", { isLiability: true, purpose: "LIABILITY", currentValue: -5000, ownValue: -5000 })],
        investmentHistoryPoints: [point("2026-02-10", 105000), point("2026-02-27", 110000), point("2026-03-20", 120000)],
    }),
    accounts: async () => ({
        accounts: [
            {
                id: 1,
                name: "架空銀行",
                groupName: null,
                kind: "BANK",
                purpose: "LIVING",
                purposeLabel: "生活資金",
                amountJpy: 3000,
                ledgerBalanceJpy: 3000,
                valuationRecordedOn: null,
            },
        ],
        pointAccounts: [{ id: 2, name: "架空ポイント", groupName: null, points: 500 }],
        byPurpose: [],
    }),
    tagGroups: async () => [{ id: 1, key: "ASSET_CLASS", name: "資産クラス", options: [{ id: 11, name: "株式" }] }],
    targets: async () => [{ categoryId: 1, tagGroupId: null, tagOptionId: null, ratio: 100, excluded: false }],
    deposits: async () => ({
        rules: [{ categoryId: 1, amount: 30000, expectedDay: 10, enabled: true, ...secret }],
        months: [{ categoryId: 1, month: "2026-03", status: "REGISTERED", transactionId: 9 }],
    }),
    indices: async () => [
        {
            ...secret,
            name: "架空指数",
            symbol: "TEST",
            values: [
                { value: 110, recordedAt: new Date("2026-03-20T03:00:00Z") },
                { value: 100, recordedAt: new Date("2026-02-10T03:00:00Z") },
            ],
        },
    ],
} as unknown as AideData

const deps: AideDataDeps = {
    loadToken: async () => "test-token",
    loadData: async () => data,
}

function request(body?: unknown, token: string | null = "test-token"): Request {
    return new Request("http://asset.example/api/aide-data", {
        method: body === undefined ? "GET" : "POST",
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    })
}

async function items(body: unknown) {
    const response = await handleQuery(request(body), deps)
    assert.equal(response.status, 200)
    return (await response.json()).items as Record<string, unknown>[]
}

test("認証なし・違うトークンでは目録も取得も 401 で、データを読まない", async () => {
    const strict: AideDataDeps = { loadToken: deps.loadToken, loadData: async () => assert.fail("認証前にデータを読んだ") }
    for (const token of [null, "wrong-token"]) {
        assert.equal((await handleCatalog(request(undefined, token), strict)).status, 401)
        assert.equal((await handleQuery(request({ source: "assets" }, token), strict)).status, 401)
    }
})

test("認証なしでは共有トークンを取りに行かず、取れないときは通さない", async () => {
    const none = await handleCatalog(request(undefined, null), { loadToken: async () => assert.fail("取りに行った") })
    assert.equal(none.status, 401)

    let asked = ""
    const unavailable = await handleCatalog(request(), {
        loadToken: async (name) => {
            asked = name
            return null
        },
    })
    assert.equal(unavailable.status, 503)
    assert.equal(asked, AIDE_DATA_TOKEN_NAME)
})

test("目録は契約の形で返る", async () => {
    const body = await (await handleCatalog(request(), deps)).json()
    assert.equal(body.version, 1)
    const names: string[] = body.sources.map((s: { name: string }) => s.name)
    assert.equal(new Set(names).size, names.length)
    for (const source of body.sources) {
        assert.match(source.name, /^[a-z0-9_-]{1,64}$/)
        assert.ok(source.description && source.fields.length > 0 && Array.isArray(source.params))
    }
})

test("どの情報も、目録に挙げた項目だけが返る", async () => {
    for (const source of SOURCES) {
        const result = await items({ source: source.name })
        assert.ok(result.length > 0, source.name)
        const expected = source.fields.map((f) => f.name).sort()
        for (const item of result) assert.deepEqual(Object.keys(item).sort(), expected, source.name)
        assert.doesNotMatch(JSON.stringify(result), /user-id|明細のメモ|owner@example\.com/, source.name)
    }
})

test("集計の値を返す", async () => {
    const [asset, debt] = await items({ source: "assets" })
    assert.equal(asset.profitJpy, 20000)
    assert.equal(asset.assetClass, "株式")
    assert.equal(debt.costJpy, null)

    const history = await items({ source: "asset_history" })
    assert.deepEqual(
        history.map((h) => [h.date, h.valueJpy]),
        [
            ["2026-03-20", 120000],
            ["2026-02-27", 110000],
        ]
    )

    const [deposit] = await items({ source: "recurring_deposits" })
    assert.equal(deposit.latestStatus, "入金あり")

    const [index] = await items({ source: "indices" })
    assert.equal(index.change30DaysPercent, 10)
})

test("条件で絞れて、該当なしは空配列になる", async () => {
    assert.deepEqual(await items({ source: "assets", params: { name: "存在しない" } }), [])
    assert.deepEqual(
        (await items({ source: "accounts", params: { purpose: "生活資金" } })).map((a) => a.name),
        ["架空銀行"]
    )
    assert.ok((await items({ source: "allocation_targets", params: { axis: "資産クラス" } })).every((r) => r.axis === "資産クラス"))
})

test("目録に無い情報は 404、条件や件数の誤りは 400", async () => {
    const status = async (body: unknown) => (await handleQuery(request(body), deps)).status
    assert.equal(await status({ source: "transactions" }), 404)
    assert.equal(await status({ source: "assets", params: { memo: "x" } }), 400)
    assert.equal(await status({ source: "assets", params: { purpose: "不明" } }), 400)
    assert.equal(await status({ source: "recurring_deposits", params: { enabled: "yes" } }), 400)
    assert.equal(await status({ source: "assets", limit: 51 }), 400)
})

test("limit で切ったら hasMore を立てる", async () => {
    const body = await (await handleQuery(request({ source: "assets", limit: 1 }), deps)).json()
    assert.equal(body.items.length, 1)
    assert.equal(body.hasMore, true)
})

test("対象の利用者が決まらなければ 503、読み出しの失敗は中身を返さず 500", async () => {
    const noUser = await handleQuery(request({ source: "assets" }), { ...deps, loadData: async () => null })
    assert.equal(noUser.status, 503)

    const original = console.error
    console.error = () => {}
    try {
        const failed = await handleQuery(request({ source: "assets" }), {
            ...deps,
            loadData: async () => {
                throw new Error("DBの接続先")
            },
        })
        assert.equal(failed.status, 500)
        assert.doesNotMatch(await failed.text(), /DBの接続先/)
    } finally {
        console.error = original
    }
})
