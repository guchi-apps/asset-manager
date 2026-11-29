/**
 * TypeSafe の System One モデル（Jev）を呼ぶ実装（Issue #841・#1715）。呼び出し側はこのファイルを直接使わず、
 * `lib/llm/client.ts` を通す。
 *
 * Jev は文章を書かず、渡した選択肢から1つと確信度だけを返す（`POST /v1/systemone`）。候補に無い答えが
 * 構造上返らないため、分類に向く。yoteiflow の `src/lib/typesafe-system-one.ts`・issue-deck の
 * `src/lib/typesafe/system-one.ts` と同じ呼び方で、公式SDKは依存を増やすだけなので使わず、生の fetch で呼ぶ。
 * 失敗しても投げず null を返す（呼び出し元は未分類のまま続ける）。
 */
import { extractUsageTokens, type AnthropicUsage } from "@/lib/ai-usage"
import type { ChoiceAdapter, ChoiceResult } from "@/lib/llm/types"

const DEFAULT_BASE_URL = "https://api.typesafe.ai"

interface SystemOneResponse {
    model?: unknown
    answers?: Record<string, { type?: unknown; choice?: unknown; confidence?: unknown } | undefined>
    usage?: AnthropicUsage
}

/**
 * 環境変数から引く。外部サービスのAPIキーなので、issue-deck の共有トークンには置かない
 * （issue-deck の docs/shared-token-api.md #4048。1Password → GitHub secret → 本番の .env で配る）
 */
function getApiKey(): string | null {
    return process.env.TYPESAFE_API_KEY?.trim() || null
}

function systemOneUrl(): string {
    // キーを持たない環境から経路だけを確かめるための差し替え口（公式SDKと同じ環境変数）
    const base = process.env.TYPESAFE_BASE_URL?.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL
    return `${base}/v1/systemone`
}

function readModel(json: SystemOneResponse | null): string | null {
    return typeof json?.model === "string" && json.model.trim() ? json.model.trim() : null
}

/** 応答から答えを読む。読めなければ null（テスト用に出す） */
export function readChoiceAnswer(json: unknown, requestedModel = "jev-latest"): ChoiceResult | null {
    const body = json as SystemOneResponse | null
    if (!body || typeof body !== "object" || !body.answers) return null
    const answer = body.answers.choice
    if (!answer || answer.type !== "choice" || typeof answer.choice !== "string" || !answer.choice) return null
    const confidence = typeof answer.confidence === "number" && Number.isFinite(answer.confidence) ? answer.confidence : null
    return { choice: answer.choice, confidence, model: readModel(body) ?? requestedModel }
}

export const typeSafeAdapter: ChoiceAdapter = {
    isConfigured: () => getApiKey() !== null,

    async choose(model, input, options) {
        const apiKey = getApiKey()
        if (!apiKey) return null

        let response: Response
        try {
            response = await fetch(systemOneUrl(), {
                method: "POST",
                headers: { Authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
                body: JSON.stringify({ model, state: input.state, questions: { choice: input.question } }),
                cache: "no-store",
                signal: AbortSignal.timeout(options.timeoutMs),
            })
        } catch (error) {
            console.error("[typesafe] request failed:", error instanceof Error ? error.message : error)
            return null
        }
        if (!response.ok) {
            console.error(`[typesafe] request failed (${response.status})`)
            return null
        }
        let json: SystemOneResponse
        try {
            json = (await response.json()) as SystemOneResponse
        } catch {
            return null
        }
        return {
            result: readChoiceAnswer(json, model),
            model: readModel(json),
            usage: extractUsageTokens(json?.usage),
        }
    },
}
