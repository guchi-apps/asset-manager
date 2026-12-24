// 年末の確認（Issue #2035）の型と純粋な処理。AIへの指示・出力の形・応答の検証・反映する値への変換を持つ。
// クライアントからも import するので、DB・LLMの呼び出しは持たない（呼び出しは `check-ai.ts`）。
import type { ResidentTaxBreakdownField } from "./annual-tax";
import { basicDeductionTiers } from "./annual-tax";
import {
  ADDITIONAL_DEDUCTION_KEYS,
  ADDITIONAL_DEDUCTION_LABELS,
  type AdditionalDeductionKey,
  type AdditionalDeductions,
  type DeductionType,
} from "./types";

export const CHECK_TOPICS = ["withholding", "household", "other"] as const;
export type CheckTopic = (typeof CHECK_TOPICS)[number];

export const CHECK_TOPIC_LABELS: Record<CheckTopic, string> = {
  withholding: "源泉徴収票",
  household: "世帯の変更",
  other: "その他の確認事項",
};

/** この画面の計算に入らない控除。記録があると、上限額は表示より下がり得る */
export const UNCOVERED_KEYS = [
  "dependents",
  "housingLoan",
  "medical",
  "earthquake",
  "oldLifeInsurance",
  "other",
] as const;
export type UncoveredKey = (typeof UNCOVERED_KEYS)[number];

export const UNCOVERED_LABELS: Record<UncoveredKey, string> = {
  dependents: "配偶者控除・扶養控除",
  housingLoan: "住宅ローン控除",
  medical: "医療費控除",
  earthquake: "地震保険料控除",
  oldLifeInsurance: "旧制度の生命保険料控除",
  other: "その他の控除",
};

export type TaxCheckItemView = {
  id: string;
  topic: CheckTopic;
  summary: string;
  uncovered: UncoveredKey[];
  deduction: CheckDeduction | null;
};

/** 確定申告で追加する控除。金額は年間の支払額 */
export type CheckDeduction = { key: AdditionalDeductionKey; amount: number };

export function parseDeduction(value: unknown): CheckDeduction | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const key = ADDITIONAL_DEDUCTION_KEYS.find((k) => k === raw.key);
  const amount = toAmount(raw.amount);
  return key && amount !== null && amount > 0 ? { key, amount } : null;
}

export function sumAdditional(items: { deduction: CheckDeduction | null }[]): AdditionalDeductions {
  const result: AdditionalDeductions = {};
  for (const { deduction } of items) {
    if (deduction) result[deduction.key] = (result[deduction.key] ?? 0) + deduction.amount;
  }
  return result;
}

/** 金額が入って計算に反映されるようになった控除は、「反映されません」の表示から外す */
export function withoutCovered<T extends { uncovered: UncoveredKey[] }>(
  items: T[],
  amounts: Partial<Record<DeductionType, number>>,
  additional: AdditionalDeductions
): T[] {
  const covered: UncoveredKey[] = [];
  if (additional.medical) covered.push("medical");
  if (additional.earthquakeInsurance || amounts.earthquakeInsurance) covered.push("earthquake");
  return items.map((item) => ({ ...item, uncovered: item.uncovered.filter((key) => !covered.includes(key)) }));
}

export function parseUncovered(value: unknown): UncoveredKey[] {
  const list = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  return UNCOVERED_KEYS.filter((key) => list.includes(key));
}

/** 記録全体で、計算に入らない控除の表示名（重複なし） */
export function uncoveredLabels(items: { uncovered: UncoveredKey[] }[]): string[] {
  const keys = new Set(items.flatMap((item) => item.uncovered));
  return UNCOVERED_KEYS.filter((key) => keys.has(key)).map((key) => UNCOVERED_LABELS[key]);
}

/** 源泉徴収票から読み取った値。空欄・読めない項目は null */
export type WithholdingSlip = {
  year: number | null;
  paymentAmount: number | null;
  socialInsurance: number | null;
  withheldTax: number | null;
  newLifeInsurance: number | null;
  careMedicalInsurance: number | null;
  newPensionInsurance: number | null;
  earthquakeInsurance: number | null;
  hasOldLifeInsurance: boolean;
  uncovered: UncoveredKey[];
};

export type CheckRecordProposal = {
  topic: "household" | "other";
  summary: string;
  uncovered: UncoveredKey[];
  deduction: CheckDeduction | null;
};

export type TaxCheckReply = {
  reply: string;
  withholding: WithholdingSlip | null;
  records: CheckRecordProposal[];
  quickReplies: string[];
};

export type TaxCheckTurn = { role: "user" | "assistant"; content: string };

export const MAX_SUMMARY_LENGTH = 200;

/** 控除を登録し直して金額を外した記録の要約に付ける印。要約に残る旧金額を、現在の金額と読ませない（#2054） */
export const SUPERSEDED_SUMMARY_PREFIX = "（金額は後の登録で置き換え済み）";
export const supersededSummary = (summary: string) => `${SUPERSEDED_SUMMARY_PREFIX}${summary}`;
/** AIへ渡す会話の上限。超えた分は古い側から落とす（記録済みの内容は毎回の文脈に入る） */
export const MAX_TURNS = 30;

/** 直近の会話だけを残す。文脈（利用者の発言の形）の直後に来るので、AIの返事から始める */
export function recentTurns<T extends { role?: unknown } | null | undefined>(turns: T[]): T[] {
  if (turns.length <= MAX_TURNS) return turns;
  const recent = turns.slice(-MAX_TURNS);
  const start = recent.findIndex((turn) => turn?.role === "assistant");
  return start > 0 ? recent.slice(start) : recent;
}
export const MAX_CHECK_AMOUNT = 99_999_999;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const CHECK_FILE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
] as const;

const nullableInteger = { type: ["integer", "null"] };
const uncoveredSchema = { type: "array", items: { type: "string", enum: [...UNCOVERED_KEYS] } };

/** 構造化出力のスキーマ。型の配列と enum は併用しない（CLAUDE.md の構造化出力の節） */
export const TAX_CHECK_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "withholding", "records", "quickReplies"],
  properties: {
    reply: { type: "string", description: "利用者へ話す言葉。次に聞きたいことも含める" },
    withholding: {
      description: "今回の発言で源泉徴収票が添付されたときだけ、読み取った値。それ以外は null",
      anyOf: [
        {
          type: "object",
          additionalProperties: false,
          required: [
            "year",
            "paymentAmount",
            "socialInsurance",
            "withheldTax",
            "newLifeInsurance",
            "careMedicalInsurance",
            "newPensionInsurance",
            "earthquakeInsurance",
            "hasOldLifeInsurance",
            "uncovered",
          ],
          properties: {
            year: { ...nullableInteger, description: "票の年分を西暦で。令和8年分は2026" },
            paymentAmount: { ...nullableInteger, description: "支払金額" },
            socialInsurance: { ...nullableInteger, description: "社会保険料等の金額" },
            withheldTax: { ...nullableInteger, description: "源泉徴収税額" },
            newLifeInsurance: { ...nullableInteger, description: "内訳欄の新生命保険料の金額（支払額）" },
            careMedicalInsurance: { ...nullableInteger, description: "内訳欄の介護医療保険料の金額（支払額）" },
            newPensionInsurance: { ...nullableInteger, description: "内訳欄の新個人年金保険料の金額（支払額）" },
            earthquakeInsurance: { ...nullableInteger, description: "地震保険料の控除額の欄" },
            hasOldLifeInsurance: { type: "boolean", description: "旧生命保険料か旧個人年金保険料の記載がある" },
            uncovered: uncoveredSchema,
          },
        },
        { type: "null" },
      ],
    },
    records: {
      type: "array",
      description: "今回の発言から記録すべきこと。無ければ空。最大3件",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["topic", "summary", "uncovered", "deduction"],
        properties: {
          topic: { type: "string", enum: ["household", "other"] },
          summary: { type: "string", description: "記録する内容を1文で。氏名・住所・勤務先は書かない" },
          uncovered: uncoveredSchema,
          deduction: {
            description:
              "源泉徴収票に入っていない控除を確定申告で追加する場合の種類と金額。金額が分からないうちや該当しないときは null",
            anyOf: [
              {
                type: "object",
                additionalProperties: false,
                required: ["key", "amount"],
                properties: {
                  key: { type: "string", enum: [...ADDITIONAL_DEDUCTION_KEYS] },
                  amount: {
                    type: "integer",
                    description: "その種類の、票に入っていない年間支払額の合計（円）。控除額ではなく支払額。医療費は保険金などの補てんを引いた後の額",
                  },
                },
              },
              { type: "null" },
            ],
          },
        },
      },
    },
    quickReplies: {
      type: "array",
      items: { type: "string" },
      description: "利用者がそのまま返せる短い返事の候補。最大3件",
    },
  },
};

export const TAX_CHECK_SYSTEM_PROMPT = [
  "あなたは個人の年末の税務確認を手伝うアシスタントです。日本語で、短く分かりやすく話します。",
  "次の3つを順に確認します。1. 対象年の源泉徴収票の読み込み 2. 世帯の変更（結婚・出産・扶養の増減・転居・転職など） 3. その他の確認事項（医療費・住宅ローン・副収入・地震保険など）。",
  "一度に聞くのは1つのテーマだけにします。すでに記録があるテーマは、変更があるときを除き聞き直しません。前年の記録があれば、それを踏まえて尋ねます。",
  "「変化はない」という返事も、records に「変更なし」として残します。",
  "この会話の目的は、確定申告する金額を正しくすることです。源泉徴収票に無い控除や、年末調整に間に合わなかった分があれば金額を聞き、records の deduction に入れてください。登録すると計算に足されます。",
  "deduction に入れられるのは生命保険料3種（新制度）・医療費・地震保険料の年間支払額だけです。同じ種類は1件で、登録し直すと置き換わるので、追加があるときは登録済みの金額との合計を入れます。票に入っている分は含めません。",
  "医療費は、支払った額から保険金・高額療養費などの補てんを引いた額です。医療費の金額を聞くときは補てんの有無と金額も確かめ、引いた後の額を deduction に入れます。補てんの有無が分からないうちは deduction を null にします。",
  "この画面の計算は扶養親族なしが前提で、配偶者控除・扶養控除・住宅ローン控除・副収入・旧制度の生命保険料は反映されません。該当する記録には uncovered を付け、反映されないことを伝えます。金額を deduction に入れた控除には uncovered を付けません。",
  "ふるさと納税の寄付額は、このアプリの寄付の一覧で管理しています。文脈の値を使い、金額や寄付の有無を利用者に聞かず、records にも残しません。過去の記録に「合計額は未確認」などがあっても、文脈の値を正とします。",
  "利用者が寄付の漏れや金額の違いを伝えたときは、ふるさと納税の画面の寄付の一覧で直すよう案内します。確定申告をする場合は、ワンストップ特例を申請した分も含めて全額を申告することを伝えます。",
  "税制の改正点は文脈に書かれた内容を使い、書かれていない数字は作りません。",
  "源泉徴収票は書かれている数字だけを使います。空欄や読めない項目は null にし、推測や計算で埋めません。生命保険料は内訳欄の支払額を読み、控除額の欄は使いません。",
  "源泉徴収票の uncovered には、配偶者や扶養親族の記載があれば dependents、住宅借入金等特別控除があれば housingLoan を入れます。",
  "氏名・住所・勤務先・個人番号は、返事にも記録にも書き写しません。",
  "保存は利用者が画面のボタンを押したときに行われます。「保存しました」「記録しておきます」とは言わず、内容を確かめてボタンを押すよう伝えてください。",
  "quickReplies には、ファイルの添付のように返事の文では行えない操作を入れないでください。",
  "税務の最終判断はできません。断定が難しいことは、税務署や専門家への確認を勧めます。",
].join("\n");

/** 毎回の先頭に置く文脈。登録済みの内容はサーバーが読み直すので、AIは最新の状態を知れる */
export function buildCheckContext(input: {
  year: number;
  items: TaxCheckItemView[];
  previousItems: TaxCheckItemView[];
  isWithholdingReflected: boolean;
  isLocked: boolean;
  donation: CheckDonation;
}): string {
  const list = (items: TaxCheckItemView[]) =>
    items.length === 0
      ? "（なし）"
      : items
          .map((item) => {
            const amount = item.deduction
              ? `（追加する控除 ${item.deduction.key}: ${ADDITIONAL_DEDUCTION_LABELS[item.deduction.key]} ${item.deduction.amount}円）`
              : "";
            return `- ${CHECK_TOPIC_LABELS[item.topic]}: ${item.summary}${amount}`;
          })
          .join("\n");
  return [
    `対象年: ${input.year}年`,
    `源泉徴収票の値: ${input.isWithholdingReflected ? "反映済み" : "未反映"}`,
    input.isLocked ? "この年は確定済みで、源泉徴収票の金額は反映できません。" : "",
    describeTaxRules(input.year),
    describeDonation(input.year, input.donation),
    `${input.year}年の記録:\n${list(input.items)}`,
    `${input.year - 1}年の記録:\n${list(input.previousItems)}`,
    "確認を始めてください。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** このアプリで管理しているふるさと納税。AIが利用者へ金額を聞かなくて済むように渡す（#2069） */
export type CheckDonation = {
  /** 計算に使っている寄付済額（明細の合計＋調整額。手入力の上書きがあればその値） */
  donated: number;
  /** 寄付明細の合計・件数・自治体数 */
  total: number;
  donationCount: number;
  municipalityCount: number;
};

export function describeDonation(year: number, donation: CheckDonation): string {
  const yen = (value: number) => `${value.toLocaleString("ja-JP")}円`;
  const lines = [
    `${year}年のふるさと納税（このアプリで管理している値。記録より優先する）:`,
    `- 計算に使っている寄付済額: ${yen(donation.donated)}`,
    donation.donationCount > 0
      ? `- 寄付の一覧: ${donation.donationCount}件・${donation.municipalityCount}自治体・合計${yen(donation.total)}`
      : "- 寄付の一覧: 登録なし",
  ];
  return lines.join("\n");
}

/** AIが改正点を推測しないように、計算が使っている値を渡す */
export function describeTaxRules(year: number): string {
  if (year < 2026) return "";
  const man = (value: number) => `${value / 10000}万円`;
  const basic = basicDeductionTiers(year)
    .map((tier) => `合計所得${man(tier.max)}以下は${man(tier.amount)}`)
    .join("、");
  return [
    `${year}年分の所得税で、この画面の計算が使う主な改正後の値:`,
    `- 基礎控除: ${basic}`,
    `- 給与所得控除の最低額: ${year <= 2027 ? "74万円" : "69万円"}`,
    "- 住民税の基礎控除は43万円のまま",
  ].join("\n");
}

function toAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_CHECK_AMOUNT
    ? value
    : null;
}

export function normalizeSlip(value: unknown): WithholdingSlip | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const year = toAmount(raw.year);
  const hasOldLifeInsurance = raw.hasOldLifeInsurance === true;
  const uncovered = parseUncovered(raw.uncovered);
  return {
    year: year !== null && year >= 2000 && year <= 2100 ? year : null,
    paymentAmount: toAmount(raw.paymentAmount),
    socialInsurance: toAmount(raw.socialInsurance),
    withheldTax: toAmount(raw.withheldTax),
    newLifeInsurance: toAmount(raw.newLifeInsurance),
    careMedicalInsurance: toAmount(raw.careMedicalInsurance),
    newPensionInsurance: toAmount(raw.newPensionInsurance),
    earthquakeInsurance: toAmount(raw.earthquakeInsurance),
    hasOldLifeInsurance,
    // 旧制度の分は反映しないので、控除が少なく計算される
    uncovered: (hasOldLifeInsurance ? parseUncovered([...uncovered, "oldLifeInsurance"]) : uncovered).filter(
      // 控除額が読めていれば計算に入る
      (key) => key !== "earthquake" || toAmount(raw.earthquakeInsurance) === null
    ),
  };
}

export function normalizeRecord(value: unknown): CheckRecordProposal | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const summary = typeof raw.summary === "string" ? raw.summary.trim().slice(0, MAX_SUMMARY_LENGTH) : "";
  if (!summary || (raw.topic !== "household" && raw.topic !== "other")) return null;
  const deduction = parseDeduction(raw.deduction);
  const [{ uncovered }] = withoutCovered(
    [{ uncovered: parseUncovered(raw.uncovered) }],
    {},
    sumAdditional([{ deduction }])
  );
  return { topic: raw.topic, summary, uncovered, deduction };
}

export function normalizeReply(text: string): TaxCheckReply | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw.reply !== "string") return null;
  return {
    reply: raw.reply,
    withholding: normalizeSlip(raw.withholding),
    records: (Array.isArray(raw.records) ? raw.records : [])
      .map(normalizeRecord)
      .filter((record): record is CheckRecordProposal => record !== null)
      .slice(0, 3),
    quickReplies: (Array.isArray(raw.quickReplies) ? raw.quickReplies : [])
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, 3),
  };
}

/** 票の年分が開いている年と同じときだけ反映できる */
export function slipYearError(slip: WithholdingSlip, year: number): string | null {
  if (slip.year === null) return "票の年分が読み取れないため、反映できません。年分が写るように撮り直してください。";
  if (slip.year !== year) return `この票は${slip.year}年分です。${slip.year}年へ切り替えて読み込んでください。`;
  return null;
}

export type SlipReflection = {
  overrides: Partial<Record<ResidentTaxBreakdownField, number>>;
  deductions: Partial<Record<DeductionType, number>>;
};

/** 読めた項目だけを保存対象にする。読めなかった項目は、いまの値を消さない */
export function slipReflection(slip: WithholdingSlip): SlipReflection {
  const reflection: SlipReflection = { overrides: {}, deductions: {} };
  if (slip.paymentAmount !== null) reflection.overrides.annualGrossIncome = slip.paymentAmount;
  if (slip.socialInsurance !== null) reflection.overrides.socialInsuranceTotal = slip.socialInsurance;
  if (slip.withheldTax !== null) reflection.overrides.incomeTaxWithheldTotal = slip.withheldTax;
  if (slip.newLifeInsurance !== null) reflection.deductions.lifeInsuranceGeneral = slip.newLifeInsurance;
  if (slip.careMedicalInsurance !== null) reflection.deductions.lifeInsuranceCareMedical = slip.careMedicalInsurance;
  if (slip.newPensionInsurance !== null) reflection.deductions.lifeInsurancePension = slip.newPensionInsurance;
  if (slip.earthquakeInsurance !== null) reflection.deductions.earthquakeInsurance = slip.earthquakeInsurance;
  return reflection;
}

export function hasReflectableValues({ overrides, deductions }: SlipReflection): boolean {
  return Object.keys(overrides).length > 0 || Object.keys(deductions).length > 0;
}

export function slipSummary(slip: WithholdingSlip): string {
  const amount = slip.paymentAmount !== null ? `・支払金額 ${slip.paymentAmount.toLocaleString("ja-JP")}円` : "";
  return `${slip.year}年分${amount}を反映`;
}

/** 反映しても打ち消されうる、票の入力値以外の手入力の上書き */
const SLIP_INPUT_FIELDS: ResidentTaxBreakdownField[] = [
  "annualGrossIncome",
  "socialInsuranceTotal",
  "incomeTaxWithheldTotal",
];

export function remainingManualFields(overrides: Partial<Record<ResidentTaxBreakdownField, number>>) {
  return (Object.keys(overrides) as ResidentTaxBreakdownField[]).filter((field) => !SLIP_INPUT_FIELDS.includes(field));
}
