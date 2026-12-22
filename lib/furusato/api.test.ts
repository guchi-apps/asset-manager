import { describe, it } from "node:test"
import assert from "node:assert/strict"

import { handleCreateDonation, handleGetFurusato, toQuotaJson, type FurusatoApiDeps } from "./api"
import type { Quota } from "@/lib/tax/quota"
import type { FurusatoSummary } from "./summary"

const quota: Quota = {
    donated: 50000.4,
    adjustment: 0,
    limit: 120000.6,
    baseLimit: 120000,
    remaining: 70000.2,
    baseRemaining: 70000,
    excess: 0,
    baseGrossIncome: 5_000_000,
    baseSocialInsuranceTotal: 700_000,
    isWithholdingConfirmed: false,
    status: "estimate",
}

const summary: FurusatoSummary = {
    total: 50000,
    adjustment: 0,
    effectiveTotal: 50000,
    donationCount: 1,
    municipalityCount: 1,
    oneStopPendingCount: 1,
    certificatePendingCount: 1,
    switchedToTaxReturnCount: 0,
    incompleteCount: 1,
    overOneStopLimit: false,
    oneStopInvalidated: false,
    lastDonatedAt: "2026-05-01",
}

const row = {
    id: "d1",
    donatedAt: new Date("2026-05-01T00:00:00.000Z"),
    municipality: "北海道 紋別市",
    amount: "30000",
    returnItem: null,
    category: null,
    portalSite: "さとふる",
    receiveFrom: null,
    receiveTo: new Date("2026-07-31T00:00:00.000Z"),
    oneStopStatus: "notApplied",
    certificateStatus: "notReceived",
    memo: null,
}

function makeDeps(overrides: Partial<FurusatoApiDeps> = {}): FurusatoApiDeps & { created: unknown[]; revalidated: number; years: number[] } {
    const state = { created: [] as unknown[], revalidated: 0, years: [] as number[] }
    const deps: FurusatoApiDeps = {
        isAuthorized: async () => true,
        findUser: async () => ({ id: "u1" }),
        loadYear: async (_userId, year) => {
            state.years.push(year)
            return { quota, isLimitOverridden: false, summary, uncovered: [], rows: [row] }
        },
        createDonation: async (_userId, input) => {
            state.created.push(input)
            return { success: true, data: { id: "d1", year: 2026, result: "created" } }
        },
        findDonation: async () => row,
        revalidate: () => {
            state.revalidated += 1
        },
        closedMessage: () => null,
        currentYear: () => 2026,
        ...overrides,
    }
    return Object.defineProperties(deps, {
        created: { get: () => state.created },
        revalidated: { get: () => state.revalidated },
        years: { get: () => state.years },
    }) as FurusatoApiDeps & { created: unknown[]; revalidated: number; years: number[] }
}

const validBody = { donatedAt: "2026-05-01", municipality: "北海道 紋別市", amount: 30000 }

describe("GET /api/furusato", () => {
    it("シークレットが合わなければ 401", async () => {
        const result = await handleGetFurusato(null, makeDeps({ isAuthorized: async () => false }))
        assert.equal(result.status, 401)
        assert.deepEqual(result.body, { status: "error", reason: "Unauthorized" })
    })

    it("対象ユーザーがいなければ 404", async () => {
        const result = await handleGetFurusato(null, makeDeps({ findUser: async () => null }))
        assert.equal(result.status, 404)
        assert.deepEqual(result.body, { status: "error", reason: "Sync user not found" })
    })

    it("year 省略時は東京時間の今年で、金額は円の整数・日付は YYYY-MM-DD で返す", async () => {
        const deps = makeDeps()
        const result = await handleGetFurusato(null, deps)
        assert.equal(result.status, 200)
        assert.deepEqual(deps.years, [2026])
        assert.deepEqual(result.body, {
            status: "ok",
            year: 2026,
            quota: {
                available: true,
                limit: 120001,
                donated: 50000,
                remaining: 70000,
                excess: 0,
                status: "estimate",
                isWithholdingConfirmed: false,
                isLimitOverridden: false,
                uncovered: [],
            },
            summary: {
                total: 50000,
                adjustment: 0,
                effectiveTotal: 50000,
                donationCount: 1,
                municipalityCount: 1,
                oneStopPendingCount: 1,
                certificatePendingCount: 1,
                overOneStopLimit: false,
                oneStopInvalidated: false,
            },
            donations: [
                {
                    id: "d1",
                    donatedAt: "2026-05-01",
                    municipality: "北海道 紋別市",
                    amount: 30000,
                    returnItem: null,
                    category: null,
                    portalSite: "さとふる",
                    receiveFrom: null,
                    receiveTo: "2026-07-31",
                    oneStopStatus: "notApplied",
                    certificateStatus: "notReceived",
                    memo: null,
                },
            ],
        })
    })

    it("year を指定できる。4桁の西暦以外は 400", async () => {
        const deps = makeDeps()
        assert.equal((await handleGetFurusato("2025", deps)).status, 200)
        assert.deepEqual(deps.years, [2025])
        const bad = await handleGetFurusato("abc", makeDeps())
        assert.equal(bad.status, 400)
    })

    it("年収の根拠が無く上限額の上書きも無い年は available:false で金額を0にする", () => {
        const unavailable = toQuotaJson({ ...quota, baseGrossIncome: 0, limit: 0, excess: 50000 }, false, [])
        assert.equal(unavailable.available, false)
        assert.equal(unavailable.donated, 0)
        assert.equal(unavailable.excess, 0)
        // 上限0円に対する寄付を「超過」とは伝えない
        assert.equal(toQuotaJson({ ...quota, baseGrossIncome: 0, status: "over" }, false, []).status, "estimate")
        assert.equal(toQuotaJson({ ...quota, status: "over" }, false, []).status, "over")
        // 上限額の上書きがあれば年収が無くても使える
        assert.equal(toQuotaJson({ ...quota, baseGrossIncome: 0 }, true, []).available, true)
    })
})

describe("POST /api/furusato/donations", () => {
    it("401・404", async () => {
        const unauthorized = await handleCreateDonation(async () => validBody, makeDeps({ isAuthorized: async () => false }))
        assert.equal(unauthorized.status, 401)
        const notFound = await handleCreateDonation(async () => validBody, makeDeps({ findUser: async () => null }))
        assert.equal(notFound.status, 404)
    })

    it("本文が JSON でなければ 400", async () => {
        const result = await handleCreateDonation(async () => { throw new SyntaxError("bad") }, makeDeps())
        assert.equal(result.status, 400)
        assert.deepEqual(result.body, { status: "error", reason: "入力が正しくありません" })
    })

    it("検証エラーは 400 で日本語の理由を返し、登録しない", async () => {
        const deps = makeDeps()
        const noAmount = await handleCreateDonation(async () => ({ ...validBody, amount: 0 }), deps)
        assert.equal(noAmount.status, 400)
        assert.deepEqual(noAmount.body, { status: "error", reason: "寄付額は0より大きい数値が必須です" })
        const badRange = await handleCreateDonation(
            async () => ({ ...validBody, receiveFrom: "2026-08-01", receiveTo: "2026-07-01" }),
            deps
        )
        assert.equal(badRange.status, 400)
        assert.deepEqual(badRange.body, { status: "error", reason: "受け取り予定の開始日は終了日以前にしてください" })
        const badCombo = await handleCreateDonation(
            async () => ({ ...validBody, oneStopStatus: "switchedToTaxReturn", certificateStatus: "notNeeded" }),
            deps
        )
        assert.equal(badCombo.status, 400)
        assert.equal(deps.created.length, 0)
        assert.equal(deps.revalidated, 0)
    })

    it("欠落・型違い・未知の値でも理由は日本語", async () => {
        const cases: [unknown, string][] = [
            [{ ...validBody, donatedAt: undefined }, "受領日は必須です"],
            [{ ...validBody, donatedAt: 20260501 }, "日付の形式が正しくありません"],
            [{ ...validBody, municipality: undefined }, "自治体名は必須です"],
            [{ ...validBody, returnItem: 1 }, "文字列で入力してください"],
            [{ ...validBody, receiveFrom: 1 }, "日付の形式が正しくありません"],
            [{ ...validBody, receiveTo: "2026-02-30" }, "日付の形式が正しくありません"],
            [{ ...validBody, oneStopStatus: "unknown" }, "ワンストップ特例の状態の指定が正しくありません"],
            [{ ...validBody, certificateStatus: null }, "証明書の状態の指定が正しくありません"],
            [null, "入力が正しくありません"],
        ]
        for (const [body, reason] of cases) {
            const result = await handleCreateDonation(async () => body, makeDeps())
            assert.deepEqual(result, { status: 400, body: { status: "error", reason } }, JSON.stringify(body))
        }
    })

    it("保存後に読み直せなくても 201 で入力どおりの寄付を返し、再検証する", async () => {
        for (const findDonation of [async () => null, async () => { throw new Error("db down") }]) {
            const deps = makeDeps({ findDonation })
            const result = await handleCreateDonation(async () => ({ ...validBody, receiveTo: "2026-07-31" }), deps)
            assert.equal(result.status, 201)
            assert.deepEqual((result.body as { donation: unknown }).donation, {
                id: "d1",
                donatedAt: "2026-05-01",
                municipality: "北海道 紋別市",
                amount: 30000,
                returnItem: null,
                category: null,
                portalSite: null,
                receiveFrom: null,
                receiveTo: "2026-07-31",
                oneStopStatus: "notApplied",
                certificateStatus: "notReceived",
                memo: null,
            })
            assert.equal(deps.revalidated, 1)
        }
    })

    it("保存に失敗したら 500 で再検証しない", async () => {
        const deps = makeDeps({ createDonation: async () => { throw new Error("db down") } })
        const result = await handleCreateDonation(async () => validBody, deps)
        assert.equal(result.status, 500)
        assert.equal(deps.revalidated, 0)
    })

    it("登録に成功すると 201 で寄付1件を返し、/furusato を再検証する", async () => {
        const deps = makeDeps()
        const result = await handleCreateDonation(async () => validBody, deps)
        assert.equal(result.status, 201)
        assert.equal((result.body as { status: string }).status, "ok")
        assert.equal((result.body as { donation: { id: string } }).donation.id, "d1")
        assert.equal(deps.created.length, 1)
        assert.equal(deps.revalidated, 1)
    })

    it("サービスが理由を返したら 400 でそのまま伝える", async () => {
        const result = await handleCreateDonation(
            async () => validBody,
            makeDeps({ createDonation: async () => ({ success: false, error: "受領日の形式が正しくありません" }) })
        )
        assert.equal(result.status, 400)
        assert.deepEqual(result.body, { status: "error", reason: "受領日の形式が正しくありません" })
    })

    it("sourceKey を前後の空白を除いて渡す。省略は null", async () => {
        const keys: (string | null)[] = []
        const deps = makeDeps({
            createDonation: async (_userId, _input, sourceKey) => {
                keys.push(sourceKey)
                return { success: true, data: { id: "d1", year: 2026, result: "created" } }
            },
        })
        const first = await handleCreateDonation(async () => ({ ...validBody, sourceKey: " <a@example.com> " }), deps)
        await handleCreateDonation(async () => validBody, deps)
        assert.equal(first.status, 201)
        assert.equal((first.body as { result: string }).result, "created")
        assert.deepEqual(keys, ["<a@example.com>", null])
    })

    it("sourceKey が空・長すぎる・文字列でないときは 400 で登録しない", async () => {
        const deps = makeDeps()
        for (const sourceKey of ["  ", "a".repeat(192), 1]) {
            const result = await handleCreateDonation(async () => ({ ...validBody, sourceKey }), deps)
            assert.deepEqual(result, {
                status: 400,
                body: { status: "error", reason: "sourceKey は1〜191文字の文字列で指定してください" },
            })
        }
        assert.equal(deps.created.length, 0)
    })

    it("同じ sourceKey の送り直しは 200・unchanged で既存の寄付を返し、再検証しない", async () => {
        const deps = makeDeps({
            createDonation: async () => ({ success: true, data: { id: "d1", year: 2026, result: "unchanged" } }),
        })
        const result = await handleCreateDonation(async () => ({ ...validBody, amount: 1, sourceKey: "k" }), deps)
        assert.equal(result.status, 200)
        const body = result.body as { status: string; result: string; donation: { amount: number } }
        assert.equal(body.status, "ok")
        assert.equal(body.result, "unchanged")
        assert.equal(body.donation.amount, 30000)
        assert.equal(deps.revalidated, 0)
    })

    it("同じ sourceKey の寄付が削除済みなら 409", async () => {
        const deps = makeDeps({
            createDonation: async () => ({ success: true, data: { id: "d1", year: 2026, result: "deleted" } }),
        })
        const result = await handleCreateDonation(async () => ({ ...validBody, sourceKey: "k" }), deps)
        assert.equal(result.status, 409)
        assert.equal((result.body as { status: string }).status, "error")
        assert.equal(deps.revalidated, 0)
    })
})
