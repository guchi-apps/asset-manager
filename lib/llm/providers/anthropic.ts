/**
 * Anthropic の Messages API を呼ぶ実装（Issue #397・#1715）。呼び出し側はこのファイルを直接使わず、
 * `lib/llm/client.ts` を通す。
 *
 * SDK（`@anthropic-ai/sdk`）を入れずに `fetch` で直接呼ぶ。呼ぶのはこの1エンドポイントだけで、
 * 依存を増やす価値が無いため。
 */
import { extractUsageTokens, type AnthropicUsage } from "@/lib/ai-usage"
import { llmModelEffort } from "@/lib/llm/models"
import {
    LlmRequestError,
    type GenerateAdapter,
    type LlmContentPart,
    type LlmGenerateInput,
} from "@/lib/llm/types"

export const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages"
export const ANTHROPIC_API_VERSION = "2023-06-01"

interface AnthropicMessageResponse {
    content?: { type: string; text?: string }[]
    stop_reason?: string
    /** 実際に応答したモデルのID。日付付きのことがある。 */
    model?: string
    usage?: AnthropicUsage
}

function getApiKey(): string | null {
    return process.env.ANTHROPIC_API_KEY || null
}

function toContentBlock(part: LlmContentPart): Record<string, unknown> {
    switch (part.type) {
        case "text":
            return { type: "text", text: part.text }
        case "image":
            return { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.base64 } }
        case "pdf":
            return { type: "document", source: { type: "base64", media_type: "application/pdf", data: part.base64 } }
        default: {
            const unknownPart: never = part
            throw new Error("Unknown content part: " + JSON.stringify(unknownPart))
        }
    }
}

function buildBody(model: string, input: LlmGenerateInput): Record<string, unknown> {
    const effort = llmModelEffort(model)
    return {
        model,
        max_tokens: input.maxOutputTokens,
        system: input.system,
        output_config: { format: { type: "json_schema", schema: input.jsonSchema }, ...(effort ? { effort } : {}) },
        messages: input.messages.map((message) => ({
            role: message.role,
            content: typeof message.content === "string" ? message.content : message.content.map(toContentBlock),
        })),
    }
}

export const anthropicAdapter: GenerateAdapter = {
    isConfigured: () => getApiKey() !== null,

    async generate(model, input, options) {
        let response: Response
        try {
            response = await fetch(ANTHROPIC_API_URL, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-api-key": getApiKey() ?? "",
                    "anthropic-version": ANTHROPIC_API_VERSION,
                },
                body: JSON.stringify(buildBody(model, input)),
                signal: AbortSignal.timeout(options.timeoutMs),
            })
        } catch (error) {
            throw new LlmRequestError({ kind: "network" }, error)
        }

        if (!response.ok) {
            const text = await response.text().catch(() => "")
            console.error(options.label + " failed:", response.status, text.slice(0, 500))
            throw new LlmRequestError({ kind: "http", status: response.status })
        }

        const message = (await response.json()) as AnthropicMessageResponse
        // スキーマどおりに出せなかった応答は本文を捨てる（呼び出し側は「空の応答」として扱う）。
        // 課金はされているので、使用量は記録する
        const unusable = message.stop_reason === "schema_enforcement_failed"
        if (unusable) console.error(options.label + " failed: schema_enforcement_failed")
        return {
            result: {
                // 構造化出力でもJSONはテキストブロックとして返る
                text: (unusable ? [] : (message.content ?? []))
                    .filter((block) => block.type === "text" && typeof block.text === "string")
                    .map((block) => block.text as string)
                    .join(""),
                refused: message.stop_reason === "refusal",
            },
            model: typeof message.model === "string" && message.model ? message.model : null,
            usage: extractUsageTokens(message.usage),
        }
    },
}
