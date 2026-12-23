/**
 * LLMの提供元・モデル・用途の一覧（Issue #1715）。アプリがモデルについて使う性質の正はここだけに置く。
 * 足し方は `docs/llm-providers.md`。
 *
 * DB・通信・秘密値を持ち込まない（どこからでも読み込める形に保つ）。通信は `lib/llm/providers/`、
 * 呼び出しの入口は `lib/llm/client.ts`。
 */
import type { AiUsageTokens } from "@/lib/ai-usage"

/** 呼び方の種類。`generate`＝文章（JSON Schemaで構造化）を返す、`choice`＝選択肢から1つ選ぶ。 */
export type LlmCapability = "generate" | "choice"

interface LlmProviderSpec {
    label: string
    capabilities: readonly LlmCapability[]
    /** 未設定のときに画面・エラー文言で示す、設定が要るものの名前。 */
    credentialName: string
}

export const LLM_PROVIDERS = {
    anthropic: { label: "Anthropic API", capabilities: ["generate"], credentialName: "ANTHROPIC_API_KEY" },
    typesafe: { label: "TypeSafe System One", capabilities: ["choice"], credentialName: "TYPESAFE_API_KEY" },
} as const satisfies Record<string, LlmProviderSpec>

export type LlmProviderId = keyof typeof LLM_PROVIDERS

/** その呼び方ができる提供元。`lib/llm/client.ts` の実装の表は、このすべてを持たないと型エラーになる。 */
export type LlmProviderFor<C extends LlmCapability> = {
    [K in LlmProviderId]: C extends (typeof LLM_PROVIDERS)[K]["capabilities"][number] ? K : never
}[LlmProviderId]

/** 100万トークンあたりの米ドル。 */
export interface LlmPrice {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
}

interface LlmModelSpec {
    provider: LlmProviderId
    capability: LlmCapability
    label: string
    /** 公開された単価が分からないモデルは null（費用を0円と数えないため）。 */
    price: LlmPrice | null
    /** 呼び出しで明示する `effort`。無ければ送らず、提供元の既定に任せる（受け付けないモデルがあるため）。 */
    effort?: "low" | "medium" | "high" | "xhigh" | "max"
}

export const LLM_MODELS = {
    "claude-opus-5-6": {
        provider: "anthropic",
        capability: "generate",
        label: "Claude Opus 5.6",
        price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
        // 5.6は思考を止められず、深さは effort だけで決まる（提供元の既定も medium）
        effort: "medium",
    },
    "claude-opus-5": {
        provider: "anthropic",
        capability: "generate",
        label: "Claude Opus 5",
        // cacheWrite は5分間のキャッシュの単価
        price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    },
    // 世代を固定しないエイリアス。記録するモデル名は応答が返す実体を優先する
    "jev-latest": { provider: "typesafe", capability: "choice", label: "Jev", price: null },
} as const satisfies Record<string, LlmModelSpec>

export type LlmModelId = keyof typeof LLM_MODELS

export type LlmModelFor<C extends LlmCapability> = {
    [K in LlmModelId]: (typeof LLM_MODELS)[K]["capability"] extends C ? K : never
}[LlmModelId]

type LlmPurposeSpec = {
    [C in LlmCapability]: {
        capability: C
        defaultModel: LlmModelFor<C>
        /** モデルIDを上書きする環境変数。 */
        modelEnv: string | null
    }
}[LlmCapability]

/** 用途ごとの既定モデル。呼び出し側はモデルや提供元ではなく、この用途を指定する。 */
export const LLM_PURPOSES = {
    receipt: { capability: "generate", defaultModel: "claude-opus-5-6", modelEnv: "ANTHROPIC_RECEIPT_MODEL" },
    advice: { capability: "generate", defaultModel: "claude-opus-5-6", modelEnv: "ANTHROPIC_ADVICE_MODEL" },
    "rule-suggest": { capability: "generate", defaultModel: "claude-opus-5-6", modelEnv: "ANTHROPIC_RULE_SUGGEST_MODEL" },
    classify: { capability: "choice", defaultModel: "jev-latest", modelEnv: null },
} as const satisfies Record<string, LlmPurposeSpec>

export type LlmPurpose = keyof typeof LLM_PURPOSES

export type LlmPurposeFor<C extends LlmCapability> = {
    [K in LlmPurpose]: (typeof LLM_PURPOSES)[K]["capability"] extends C ? K : never
}[LlmPurpose]

/** 一覧にあるモデルを引く。日付付きのID（`claude-opus-5-6-20260101`）は日付を外して引く。 */
export function findLlmModel(modelId: string): (typeof LLM_MODELS)[LlmModelId] | null {
    const models: Record<string, (typeof LLM_MODELS)[LlmModelId]> = LLM_MODELS
    for (const id of [modelId, modelId.replace(/-\d{8}$/, "")]) {
        if (Object.hasOwn(models, id)) return models[id]
    }
    return null
}

/** そのモデルへ明示する `effort`。一覧に無い・指定の無いモデルは undefined。 */
export function llmModelEffort(modelId: string): LlmModelSpec["effort"] {
    const spec: LlmModelSpec | null = findLlmModel(modelId)
    return spec?.effort
}

export interface ResolvedLlmModel<C extends LlmCapability> {
    model: string
    provider: LlmProviderFor<C>
}

/**
 * 用途から、使うモデルと提供元を決める。
 *
 * 環境変数の上書きが一覧にあるモデルなら、その提供元を使う。**一覧に無いIDは、既定モデルの提供元へ
 * そのまま渡す**（一覧に足していない同じ提供元のモデルを試せるようにするため。存在しないIDは
 * 提供元がエラーを返す）。呼び方の合わないモデルを指定した場合は投げる。
 */
export function resolveLlmModel<P extends LlmPurpose>(
    purpose: P,
    env: Record<string, string | undefined> = process.env
): ResolvedLlmModel<(typeof LLM_PURPOSES)[P]["capability"]> {
    type Provider = LlmProviderFor<(typeof LLM_PURPOSES)[P]["capability"]>
    const spec: LlmPurposeSpec = LLM_PURPOSES[purpose]
    const model = (spec.modelEnv && env[spec.modelEnv]) || spec.defaultModel
    const known = findLlmModel(model)
    if (known && known.capability !== spec.capability) {
        throw new Error(`${spec.modelEnv} のモデル ${model} は、この用途（${purpose}）には使えません`)
    }
    const provider = (known ?? LLM_MODELS[spec.defaultModel]).provider as Provider
    return { model, provider }
}

/** 呼び方ごとのモデルの選択肢。 */
export function listLlmModels<C extends LlmCapability>(
    capability: C
): { id: LlmModelFor<C>; label: string; providerLabel: string }[] {
    return (Object.keys(LLM_MODELS) as LlmModelId[])
        .filter((id) => LLM_MODELS[id].capability === capability)
        .map((id) => ({
            id: id as LlmModelFor<C>,
            label: LLM_MODELS[id].label,
            providerLabel: LLM_PROVIDERS[LLM_MODELS[id].provider].label,
        }))
}

/** 使用量から費用（米ドル）を見積もる。一覧に無いモデル・単価の分からないモデルは null。 */
export function estimateLlmCostUsd(modelId: string, tokens: AiUsageTokens): number | null {
    const price: LlmPrice | null = findLlmModel(modelId)?.price ?? null
    if (!price) return null
    return (
        (tokens.inputTokens * price.input +
            tokens.outputTokens * price.output +
            tokens.cacheReadTokens * price.cacheRead +
            tokens.cacheWriteTokens * price.cacheWrite) /
        1_000_000
    )
}
