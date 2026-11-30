/**
 * LLMを呼ぶ唯一の入口（Issue #1715）。呼び出し側は「用途」を指定するだけで、提供元もモデルも知らない。
 * 提供元・モデル・既定値の一覧は `lib/llm/models.ts`、足し方は `docs/llm-providers.md`。
 *
 * ここでは失敗を中立なエラー（`LlmRequestError`）までしか扱わない。利用者向けのメッセージと例外型は
 * 呼び出し側（レシート解析は `ReceiptAnalysisError`、リバランス助言は `RebalanceAdviceError`）が決める。
 */
import type { AiFeature, AiUsageRecord, AiUsageTokens } from "@/lib/ai-usage"
import {
    LLM_PROVIDERS,
    resolveLlmModel,
    type LlmProviderFor,
    type LlmPurpose,
    type LlmPurposeFor,
} from "@/lib/llm/models"
import { anthropicAdapter } from "@/lib/llm/providers/anthropic"
import { typeSafeAdapter } from "@/lib/llm/providers/typesafe"
import type {
    ChoiceAdapter,
    ChoiceQuestion,
    ChoiceResult,
    GenerateAdapter,
    LlmGenerateInput,
    LlmGenerateResult,
} from "@/lib/llm/types"

export * from "@/lib/llm/types"

// `models.ts` に提供元を足すと、実装をここへ足すまで型エラーになる
const GENERATE_ADAPTERS: Record<LlmProviderFor<"generate">, GenerateAdapter> = {
    anthropic: anthropicAdapter,
}
const CHOICE_ADAPTERS: Record<LlmProviderFor<"choice">, ChoiceAdapter> = {
    typesafe: typeSafeAdapter,
}
const ADAPTERS: Record<keyof typeof LLM_PROVIDERS, { isConfigured(): boolean }> = {
    ...GENERATE_ADAPTERS,
    ...CHOICE_ADAPTERS,
}

/** 用途を実行できる設定がそろっているか。false なら呼び出し側は「AI機能を使えない」として扱う。 */
export function isLlmConfigured(purpose: LlmPurpose): boolean {
    return ADAPTERS[resolveLlmModel(purpose).provider].isConfigured()
}

/** 未設定のときの文言に出す、設定が要るものの名前（例: `ANTHROPIC_API_KEY`）。 */
export function llmCredentialName(purpose: LlmPurpose): string {
    return LLM_PROVIDERS[resolveLlmModel(purpose).provider].credentialName
}

// ---------------------------------------------------------------------------
// 使用量の記録
// ---------------------------------------------------------------------------

/** 使用量の書き込み先。本番はDB、テストでは差し替える（`setAiUsageRecorder`）。 */
export type AiUsageRecorder = (record: AiUsageRecord) => Promise<void>

async function recordToDatabase(record: AiUsageRecord): Promise<void> {
    // DBを持つモジュールは呼ばれたときだけ読み込む。この入口を、DBなしで読み込める形に保つため。
    const { saveAiUsage } = await import("@/lib/ai-usage-log")
    await saveAiUsage(record)
}

let usageRecorder: AiUsageRecorder = recordToDatabase

/** 使用量の書き込み先を差し替える。`null` で既定（DB）へ戻す。テスト用。 */
export function setAiUsageRecorder(recorder: AiUsageRecorder | null): void {
    usageRecorder = recorder ?? recordToDatabase
}

/**
 * 成功した応答の使用量を記録する。記録は表示・集計のためのもので、失敗してもAIの結果は
 * 呼び出し側へ返す（記録できなかっただけで、すでに課金された解析結果を捨てない）。
 */
async function recordUsage(feature: AiFeature, model: string, usage: AiUsageTokens): Promise<void> {
    try {
        await usageRecorder({ feature, model: model.slice(0, 128), ...usage })
    } catch (error) {
        console.error("AI usage log failed:", feature, error instanceof Error ? error.message : error)
    }
}

// ---------------------------------------------------------------------------
// 呼び出し
// ---------------------------------------------------------------------------

export interface GenerateStructuredOptions {
    /** ログに出す用途名（例: "Receipt analysis"）。 */
    label: string
    /** 使用量を記録する機能。呼び出し箇所ごとに必ず指定する（`lib/ai-usage.ts`）。 */
    feature: AiFeature
    /** ネットワークが詰まったまま待ち続けないための上限。既定は180秒。 */
    timeoutMs?: number
}

/**
 * 構造化出力で1回生成させる。失敗は `LlmRequestError` で投げる。
 * 成功した応答は、`options.feature` の機能の使用量として記録する（失敗した呼び出しは数えない）。
 */
export async function generateStructured(
    purpose: LlmPurposeFor<"generate">,
    input: LlmGenerateInput,
    options: GenerateStructuredOptions
): Promise<LlmGenerateResult> {
    const { model, provider } = resolveLlmModel(purpose)
    const call = await GENERATE_ADAPTERS[provider].generate(model, input, {
        label: options.label,
        timeoutMs: options.timeoutMs ?? 180_000,
    })
    await recordUsage(options.feature, call.model ?? model, call.usage)
    return call.result
}

/** 判定は1秒未満で返るモデル。まとめて呼ぶので長くは待たない */
export const CHOICE_TIMEOUT_MS = 8_000

/** 選択肢を1つ選ばせる。未設定・通信失敗・応答不正は null */
export async function chooseOne(options: {
    feature: AiFeature
    state: string
    question: ChoiceQuestion
    timeoutMs?: number
}): Promise<ChoiceResult | null> {
    const { model, provider } = resolveLlmModel("classify")
    const call = await CHOICE_ADAPTERS[provider].choose(
        model,
        { state: options.state, question: options.question },
        { timeoutMs: options.timeoutMs ?? CHOICE_TIMEOUT_MS }
    )
    if (!call) return null
    // 応答が返った時点で数える。答えを読めなくても、呼び出しそのものは行われている
    await recordUsage(options.feature, call.model ?? model, call.usage)
    return call.result
}
