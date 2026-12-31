// 自動実行APIの口ごとに、許可した値だけが通ることを実際のルートで確かめる（Issue #2151）。
// DBへは接続しない。`ZAIM_SYNC_USER_EMAIL` を空にすると、認証を通った要求は対象ユーザーなしで終わる。
import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { NextRequest } from "next/server"

import { clearSharedTokenCacheForTests } from "./shared-token"
import * as cardWithdrawals from "../app/api/card-withdrawals/route"
import * as financeAccounts from "../app/api/finance/accounts/route"
import * as financeCreditCards from "../app/api/finance/credit-cards/route"
import * as financeInvestments from "../app/api/finance/investments/route"
import * as financeBreakdown from "../app/api/finance/subscriptions/breakdown/route"
import * as furusato from "../app/api/furusato/route"
import * as furusatoDonations from "../app/api/furusato/donations/route"
import * as receiptsImport from "../app/api/receipts/import/route"
import * as subscriptions from "../app/api/subscriptions/route"
import * as subscription from "../app/api/subscriptions/[id]/route"
import * as subscriptionPrices from "../app/api/subscriptions/[id]/prices/route"
import * as zaimSync from "../app/api/zaim/sync/route"

const VALUES: Record<string, string> = {
    ASSET_MANAGER_ZAIM_SYNC_SECRET: "legacy-value",
    ASSET_MANAGER_AIDE_READ_SECRET: "read-value",
    ASSET_MANAGER_AIDE_WRITE_SECRET: "write-value",
    ASSET_MANAGER_CAR_CARE_IMPORT_SECRET: "import-value",
}

type Handler = (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>
type Scope = "read" | "write" | "receipt-import"

const ROUTES: Array<[method: string, url: string, handler: unknown, scope: Scope]> = [
    ["GET", "/api/card-withdrawals", cardWithdrawals.GET, "read"],
    ["POST", "/api/card-withdrawals", cardWithdrawals.POST, "write"],
    ["DELETE", "/api/card-withdrawals", cardWithdrawals.DELETE, "write"],
    ["GET", "/api/finance/accounts", financeAccounts.GET, "read"],
    ["GET", "/api/finance/credit-cards", financeCreditCards.GET, "read"],
    ["GET", "/api/finance/investments", financeInvestments.GET, "read"],
    ["GET", "/api/finance/subscriptions/breakdown", financeBreakdown.GET, "read"],
    ["GET", "/api/furusato", furusato.GET, "read"],
    ["POST", "/api/furusato/donations", furusatoDonations.POST, "write"],
    ["POST", "/api/receipts/import", receiptsImport.POST, "receipt-import"],
    ["GET", "/api/subscriptions", subscriptions.GET, "read"],
    ["POST", "/api/subscriptions", subscriptions.POST, "write"],
    ["PATCH", "/api/subscriptions/1", subscription.PATCH, "write"],
    ["POST", "/api/subscriptions/1/prices", subscriptionPrices.POST, "write"],
    ["POST", "/api/zaim/sync", zaimSync.POST, "write"],
]

const ALLOWED: Record<string, readonly Scope[]> = {
    // 受け付けを止めた従来の値（Issue #2163）。共有トークンに残っていても通らない
    "legacy-value": [],
    "legacy-env-value": [],
    "read-value": ["read"],
    "write-value": ["write", "receipt-import"],
    "import-value": ["receipt-import"],
    "unknown-value": [],
}

const ENV_KEYS = [
    "ISSUE_DECK_URL",
    "SHARED_TOKEN_API_SECRET",
    "ZAIM_SYNC_SECRET",
    "ZAIM_SYNC_USER_EMAIL",
    "AUTOMATION_DEV_SECRET",
    "NODE_ENV",
] as const
// Next.js の型では NODE_ENV が読み取り専用になるため、書き換えはこちらを通す
const env = process.env as Record<string, string | undefined>
const originalEnv = ENV_KEYS.map((key) => [key, process.env[key]] as const)
const originalFetch = globalThis.fetch
const originalWarn = console.warn

async function status(method: string, url: string, handler: unknown, token: string | null): Promise<number> {
    const request = new NextRequest(`http://localhost${url}`, {
        method,
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
        ...(method === "GET" || method === "DELETE" ? {} : { body: "{}" }),
    })
    const response = await (handler as Handler)(request, { params: Promise.resolve({ id: "1" }) })
    return response.status
}

describe("自動実行APIの認証（口ごと）", () => {
    before(() => {
        process.env.ISSUE_DECK_URL = "http://issue-deck.test"
        process.env.SHARED_TOKEN_API_SECRET = "shared-api-secret"
        process.env.ZAIM_SYNC_SECRET = "legacy-env-value"
        delete process.env.AUTOMATION_DEV_SECRET
        process.env.ZAIM_SYNC_USER_EMAIL = ""
        console.warn = () => {}
        clearSharedTokenCacheForTests()
        globalThis.fetch = async (input) => {
            const name = new URL(String(input)).searchParams.get("name") ?? ""
            return new Response(JSON.stringify({ name, value: VALUES[name] }), { status: VALUES[name] ? 200 : 404 })
        }
    })

    after(() => {
        globalThis.fetch = originalFetch
        console.warn = originalWarn
        for (const [key, value] of originalEnv) {
            if (value === undefined) delete env[key]
            else env[key] = value
        }
        clearSharedTokenCacheForTests()
    })

    for (const [method, url, handler, scope] of ROUTES) {
        it(`${method} ${url} は ${scope} を許可した値だけを通す`, async () => {
            assert.equal(await status(method, url, handler, null), 401)
            for (const [token, scopes] of Object.entries(ALLOWED)) {
                const result = await status(method, url, handler, token)
                if (scopes.includes(scope)) assert.notEqual(result, 401, token)
                else assert.equal(result, 401, token)
            }
        })
    }

    it("ローカル用の値は開発サーバーだけで通る", async () => {
        env.AUTOMATION_DEV_SECRET = "dev-value"
        try {
            for (const [mode, unauthorized] of [["development", false], ["production", true], ["test", true]] as const) {
                env.NODE_ENV = mode
                const result = await status("GET", "/api/subscriptions", subscriptions.GET, "dev-value")
                assert.equal(result === 401, unauthorized, mode)
            }
        } finally {
            delete env.AUTOMATION_DEV_SECRET
            delete env.NODE_ENV
        }
    })

    it("この判定を使う口はすべて上の表に載っている", () => {
        const apiDir = path.join(process.cwd(), "app/api")
        const found = (readdirSync(apiDir, { recursive: true }) as string[])
            .filter((file) => file.endsWith("route.ts"))
            .filter((file) =>
                /isAutomationAuthorizedShared|authorizeFinanceApi|createFurusatoApiDeps/.test(
                    readFileSync(path.join(apiDir, file), "utf8")
                )
            )
            .map((file) => `/api/${path.dirname(file).split(path.sep).join("/").replace("[id]", "1")}`)
        assert.deepEqual(found.sort(), [...new Set(ROUTES.map(([, url]) => url))].sort())
    })
})
