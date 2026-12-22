/**
 * 提供元に依らない、LLMの入力・出力・エラーの形（Issue #1715）。
 * 呼び出し側と `lib/llm/providers/` の両方がこの形だけを知る。
 */
import type { AiUsageTokens } from "@/lib/ai-usage"

export type LlmContentPart =
    | { type: "text"; text: string }
    | { type: "image"; mimeType: string; base64: string }
    | { type: "pdf"; base64: string }

export interface LlmMessage {
    role: "user" | "assistant"
    content: string | LlmContentPart[]
}

/** 構造化出力で1回生成させる入力。 */
export interface LlmGenerateInput {
    system: string
    messages: LlmMessage[]
    /** 出力を強制する JSON Schema。受け付ける範囲は提供元ごとに違う（`docs/llm-providers.md`）。 */
    jsonSchema: Record<string, unknown>
    maxOutputTokens: number
}

export interface LlmGenerateResult {
    /** 応答の本文。構造化出力でもJSONの文字列として返る。 */
    text: string
    /** モデルが回答を拒否した。 */
    refused: boolean
}

/** 通信そのものの失敗か、HTTPのエラー応答か。 */
export type LlmRequestFailure = { kind: "network" } | { kind: "http"; status: number }

export class LlmRequestError extends Error {
    constructor(
        readonly failure: LlmRequestFailure,
        readonly cause?: unknown
    ) {
        super(
            failure.kind === "network"
                ? "LLM request failed (network)"
                : "LLM request failed (HTTP " + failure.status + ")"
        )
        this.name = "LlmRequestError"
    }
}

/**
 * 失敗を利用者向けの文言にする。認証・利用制限・通信不達は用途によらず同じ文言でよく、
 * それ以外だけ `fallback`（「AIの解析に失敗しました」など）に HTTP ステータスを添える。
 */
export function describeLlmFailure(failure: LlmRequestFailure, fallback: string): string {
    if (failure.kind === "network") return "AIへの接続に失敗しました"
    if (failure.status === 401 || failure.status === 403) {
        return "AIの認証に失敗しました。APIキーを確認してください。"
    }
    if (failure.status === 429) {
        return "AIの利用制限に達しました。時間をおいて再実行してください。"
    }
    return fallback + " (HTTP " + failure.status + ")"
}

/** 選択肢から1つ選ばせる問い。 */
export interface ChoiceQuestion {
    type: "choice"
    instructions?: string
    /** ラベル → 説明（説明が無ければ null） */
    criteria: Record<string, string | null>
}

export interface ChoiceResult {
    choice: string
    /** 0〜1。返らなければ null */
    confidence: number | null
    model: string
}

/** 提供元の実装が、呼び出し1回ぶんとして入口へ返すもの。使用量の記録は入口が行う。 */
export interface LlmProviderCall<T> {
    result: T
    /** 応答が返したモデルのID。返らなければ null。 */
    model: string | null
    usage: AiUsageTokens
}

export interface GenerateAdapter {
    /** 呼び出しに必要な設定（APIキーなど）がそろっているか。 */
    isConfigured(): boolean
    /** 失敗は `LlmRequestError` で投げる。 */
    generate(
        model: string,
        input: LlmGenerateInput,
        options: { label: string; timeoutMs: number }
    ): Promise<LlmProviderCall<LlmGenerateResult>>
}

export interface ChoiceAdapter {
    isConfigured(): boolean
    /** 通信の失敗・応答不正は投げず null。応答は返ったが答えを読めなければ `result` が null。 */
    choose(
        model: string,
        input: { state: string; question: ChoiceQuestion },
        options: { timeoutMs: number }
    ): Promise<LlmProviderCall<ChoiceResult | null> | null>
}
