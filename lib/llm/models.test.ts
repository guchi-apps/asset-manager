import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    estimateLlmCostUsd,
    findLlmModel,
    listLlmModels,
    LLM_MODELS,
    LLM_PROVIDERS,
    LLM_PURPOSES,
    resolveLlmModel,
    type LlmCapability,
} from "./models"

describe("LLM registry", () => {
    it("keeps the models each purpose used before the registry", () => {
        assert.deepEqual(
            Object.fromEntries(
                (Object.keys(LLM_PURPOSES) as (keyof typeof LLM_PURPOSES)[]).map((purpose) => [
                    purpose,
                    resolveLlmModel(purpose, {}),
                ])
            ),
            {
                receipt: { model: "claude-opus-5-6", provider: "anthropic" },
                advice: { model: "claude-opus-5-6", provider: "anthropic" },
                "rule-suggest": { model: "claude-opus-5-6", provider: "anthropic" },
                classify: { model: "jev-latest", provider: "typesafe" },
            }
        )
    })

    it("lists only models whose provider supports that way of calling", () => {
        for (const model of Object.values(LLM_MODELS)) {
            const capabilities: readonly LlmCapability[] = LLM_PROVIDERS[model.provider].capabilities
            assert.ok(capabilities.includes(model.capability), model.label)
        }
    })

    it("takes the override from the environment, passing unknown IDs to the default provider", () => {
        assert.deepEqual(resolveLlmModel("advice", { ANTHROPIC_ADVICE_MODEL: "claude-unlisted" }), {
            model: "claude-unlisted",
            provider: "anthropic",
        })
        assert.equal(resolveLlmModel("advice", { ANTHROPIC_ADVICE_MODEL: "" }).model, "claude-opus-5-6")
        assert.throws(() => resolveLlmModel("advice", { ANTHROPIC_ADVICE_MODEL: "jev-latest" }), /使えません/)
    })

    it("finds dated snapshots, and nothing that only looks like an object key", () => {
        assert.equal(findLlmModel("claude-opus-5-20260101"), LLM_MODELS["claude-opus-5"])
        assert.equal(findLlmModel("claude-opus-5-6-20260101"), LLM_MODELS["claude-opus-5-6"])
        assert.equal(findLlmModel("toString"), null)
    })

    it("offers the models of one capability as choices", () => {
        assert.deepEqual(listLlmModels("choice"), [
            { id: "jev-latest", label: "Jev", providerLabel: "TypeSafe System One" },
        ])
    })

    it("estimates the cost from the listed price, and returns null when it is unknown", () => {
        const tokens = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 }
        assert.equal(estimateLlmCostUsd("claude-opus-5", tokens), 8)
        assert.equal(estimateLlmCostUsd("claude-opus-5-6", tokens), 6.2)
        assert.equal(estimateLlmCostUsd("jev-latest", tokens), null)
        assert.equal(estimateLlmCostUsd("unknown", tokens), null)
    })
})
