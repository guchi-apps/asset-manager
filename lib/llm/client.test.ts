import { afterEach, beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    chooseOne,
    generateStructured,
    isLlmConfigured,
    llmCredentialName,
    LlmRequestError,
    setAiUsageRecorder,
    type LlmGenerateInput,
} from "./client"
import type { AiUsageRecord } from "@/lib/ai-usage"

const ENV_KEYS = ["ANTHROPIC_API_KEY", "TYPESAFE_API_KEY", "TYPESAFE_BASE_URL", "ANTHROPIC_RECEIPT_MODEL"] as const

const input: LlmGenerateInput = {
    system: "sys",
    maxOutputTokens: 100,
    jsonSchema: { type: "object" },
    messages: [
        {
            role: "user",
            content: [
                { type: "image", mimeType: "image/png", base64: "AAAA" },
                { type: "text", text: "読んで" },
            ],
        },
        { role: "assistant", content: "{}" },
    ],
}

const okResponse = () =>
    new Response(
        JSON.stringify({
            model: "claude-opus-5-20260101",
            content: [
                { type: "thinking", text: "ignored" },
                { type: "text", text: "{}" },
            ],
            usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 3 },
        }),
        { status: 200 }
    )

let originalFetch: typeof fetch
let originalError: typeof console.error
let originalEnv: Record<string, string | undefined>
let recorded: AiUsageRecord[]
let logged: unknown[][]
let requests: { url: string; body: Record<string, unknown> }[]

function stubFetch(response: () => Response) {
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body)) })
        return response()
    }) as typeof fetch
}

beforeEach(() => {
    originalFetch = globalThis.fetch
    originalError = console.error
    originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
    for (const key of ENV_KEYS) delete process.env[key]
    process.env.ANTHROPIC_API_KEY = "key"
    recorded = []
    logged = []
    requests = []
    console.error = (...args: unknown[]) => {
        logged.push(args)
    }
    setAiUsageRecorder(async (record) => {
        recorded.push(record)
    })
})

afterEach(() => {
    setAiUsageRecorder(null)
    globalThis.fetch = originalFetch
    console.error = originalError
    for (const key of ENV_KEYS) {
        if (originalEnv[key] === undefined) delete process.env[key]
        else process.env[key] = originalEnv[key]
    }
})

describe("generateStructured", () => {
    it("translates the neutral input into the Anthropic request and reads the text back", async () => {
        stubFetch(okResponse)

        const result = await generateStructured("receipt", input, { label: "t", feature: "receipt-image" })

        assert.deepEqual(result, { text: "{}", refused: false })
        assert.deepEqual(requests[0].body, {
            model: "claude-opus-5-6",
            max_tokens: 100,
            system: "sys",
            output_config: { format: { type: "json_schema", schema: { type: "object" } }, effort: "medium" },
            messages: [
                {
                    role: "user",
                    content: [
                        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
                        { type: "text", text: "読んで" },
                    ],
                },
                { role: "assistant", content: "{}" },
            ],
        })
    })

    it("reports a refusal", async () => {
        stubFetch(() => new Response(JSON.stringify({ stop_reason: "refusal", content: [] }), { status: 200 }))
        const result = await generateStructured("advice", input, { label: "t", feature: "rebalance-advice" })
        assert.deepEqual(result, { text: "", refused: true })
    })

    it("discards the text of a response that failed schema enforcement, but still records it", async () => {
        stubFetch(
            () =>
                new Response(
                    JSON.stringify({ stop_reason: "schema_enforcement_failed", content: [{ type: "text", text: "{" }] }),
                    { status: 200 }
                )
        )
        const result = await generateStructured("advice", input, { label: "t", feature: "rebalance-advice" })
        assert.deepEqual(result, { text: "", refused: false })
        assert.equal(recorded.length, 1)
    })

    it("sends no effort to a model that does not declare one", async () => {
        process.env.ANTHROPIC_RECEIPT_MODEL = "claude-opus-5"
        stubFetch(okResponse)
        await generateStructured("receipt", input, { label: "t", feature: "receipt-image" })
        assert.deepEqual(requests[0].body.output_config, {
            format: { type: "json_schema", schema: { type: "object" } },
        })
    })

    it("records the model the API answered with, not the one that was asked for", async () => {
        stubFetch(okResponse)

        await generateStructured("receipt", input, { label: "t", feature: "receipt-classify" })

        assert.deepEqual(recorded, [
            {
                feature: "receipt-classify",
                model: "claude-opus-5-20260101",
                inputTokens: 10,
                outputTokens: 2,
                cacheReadTokens: 3,
                cacheWriteTokens: 0,
            },
        ])
    })

    it("falls back to the requested model when the response has no model", async () => {
        process.env.ANTHROPIC_RECEIPT_MODEL = "claude-something-new"
        stubFetch(() => new Response(JSON.stringify({ content: [] }), { status: 200 }))

        await generateStructured("receipt", input, { label: "t", feature: "receipt-mail" })

        assert.equal(requests[0].body.model, "claude-something-new")
        assert.deepEqual(
            recorded.map((record) => [record.model, record.inputTokens, record.outputTokens]),
            [["claude-something-new", 0, 0]]
        )
    })

    it("does not record a call that failed with an HTTP error", async () => {
        stubFetch(() => new Response("overloaded", { status: 529 }))

        await assert.rejects(
            () => generateStructured("receipt", input, { label: "t", feature: "receipt-image" }),
            (error: unknown) =>
                error instanceof LlmRequestError && error.failure.kind === "http" && error.failure.status === 529
        )

        assert.equal(recorded.length, 0)
    })

    it("still returns the AI result when the usage cannot be saved", async () => {
        setAiUsageRecorder(async () => {
            throw new Error("database is down")
        })
        stubFetch(okResponse)

        const result = await generateStructured("advice", input, { label: "t", feature: "rebalance-advice" })

        assert.equal(result.text, "{}")
        assert.equal(logged.length, 1)
        assert.match(String(logged[0][0]), /AI usage log failed/)
    })
})

describe("chooseOne", () => {
    const question = { type: "choice" as const, criteria: { a: null, b: null } }

    it("returns null without calling anything when the key is missing", async () => {
        stubFetch(okResponse)
        assert.equal(isLlmConfigured("classify"), false)
        assert.equal(llmCredentialName("classify"), "TYPESAFE_API_KEY")
        assert.equal(await chooseOne({ feature: "ledger-category", state: "s", question }), null)
        assert.equal(requests.length, 0)
    })

    it("asks the classifier and records the call", async () => {
        process.env.TYPESAFE_API_KEY = "ts-key"
        process.env.TYPESAFE_BASE_URL = "http://typesafe.test/"
        stubFetch(
            () =>
                new Response(
                    JSON.stringify({
                        model: "jev-1",
                        answers: { choice: { type: "choice", choice: "a", confidence: 0.9 } },
                        usage: { input_tokens: 5, output_tokens: 1 },
                    }),
                    { status: 200 }
                )
        )

        const result = await chooseOne({ feature: "ledger-category", state: "s", question })

        assert.deepEqual(result, { choice: "a", confidence: 0.9, model: "jev-1" })
        assert.equal(requests[0].url, "http://typesafe.test/v1/systemone")
        assert.deepEqual(requests[0].body, { model: "jev-latest", state: "s", questions: { choice: question } })
        assert.deepEqual(recorded.map((r) => [r.feature, r.model, r.inputTokens]), [["ledger-category", "jev-1", 5]])
    })

    it("records an unreadable answer but not a failed request", async () => {
        process.env.TYPESAFE_API_KEY = "ts-key"
        stubFetch(() => new Response("{}", { status: 200 }))
        assert.equal(await chooseOne({ feature: "ledger-category", state: "s", question }), null)
        assert.deepEqual(recorded.map((r) => r.model), ["jev-latest"])

        stubFetch(() => new Response("bad", { status: 500 }))
        assert.equal(await chooseOne({ feature: "ledger-category", state: "s", question }), null)
        assert.equal(recorded.length, 1)
    })
})
