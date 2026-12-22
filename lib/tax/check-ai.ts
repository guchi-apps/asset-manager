// 年末の確認の対話1往復ぶんのLLM呼び出し（サーバー専用）。通信は `lib/llm/` に任せる。
import { describeLlmFailure, generateStructured, LlmRequestError, type LlmContentPart } from "@/lib/llm/client";
import {
  normalizeReply,
  TAX_CHECK_SCHEMA,
  TAX_CHECK_SYSTEM_PROMPT,
  type TaxCheckReply,
  type TaxCheckTurn,
} from "./check";

export class TaxCheckError extends Error {}

export async function requestTaxCheck(input: {
  context: string;
  turns: TaxCheckTurn[];
  message: string;
  file?: { mimeType: string; base64: string };
}): Promise<TaxCheckReply> {
  const content: LlmContentPart[] = [];
  if (input.file) {
    content.push(
      input.file.mimeType === "application/pdf"
        ? { type: "pdf", base64: input.file.base64 }
        : { type: "image", mimeType: input.file.mimeType, base64: input.file.base64 }
    );
  }
  const text = input.message || (input.file ? "源泉徴収票を添付しました。読み取ってください。" : "");
  if (text) content.push({ type: "text", text });

  const messages = [
    { role: "user" as const, content: input.context },
    ...input.turns,
    ...(content.length > 0 ? [{ role: "user" as const, content }] : []),
  ];

  let response;
  try {
    response = await generateStructured(
      "advice",
      { system: TAX_CHECK_SYSTEM_PROMPT, messages, jsonSchema: TAX_CHECK_SCHEMA, maxOutputTokens: 16000 },
      { label: "Tax check", feature: "tax-check" }
    );
  } catch (error) {
    if (error instanceof LlmRequestError) {
      throw new TaxCheckError(describeLlmFailure(error.failure, "AIの応答に失敗しました"));
    }
    throw error;
  }
  if (response.refused) throw new TaxCheckError("AIが回答できませんでした。内容を変えて試してください。");
  const reply = normalizeReply(response.text);
  if (!reply) throw new TaxCheckError("AIの応答を読み取れませんでした。もう一度送ってください。");
  return reply;
}
