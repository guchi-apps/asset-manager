// 年次税務（Issue #716。明細ラボの確定申告データから移管）の画面とサーバーアクションで受け渡す型。
// クライアントからも import するため、この lib は `db` に依存させない。

/**
 * 年次控除の種類。`furusatoNozei` は「寄付明細に載せていない調整額」だけを意味する。
 * 寄付済額は 寄付明細の合計 + この調整額（`effectiveTotal`）で、明細の合計をここへ書き写してはいけない（二重計上）。
 */
export const DEDUCTION_TYPES = [
  "lifeInsuranceGeneral",
  "lifeInsuranceCareMedical",
  "lifeInsurancePension",
  "earthquakeInsurance",
  "furusatoNozei",
] as const;

export type DeductionType = (typeof DEDUCTION_TYPES)[number];

/**
 * 年末の確認で記録する「源泉徴収票に無く、確定申告で追加する控除」の種類（#2043）。
 * 金額はいずれも年間の支払額（`medical` は支払った医療費から保険金などの補てんを引いた額）で、
 * `Deduction`（票・手入力の値）とは別に `TaxCheckItem` が持ち、計算のときに足す。
 */
export const ADDITIONAL_DEDUCTION_KEYS = [
  "lifeInsuranceGeneral",
  "lifeInsuranceCareMedical",
  "lifeInsurancePension",
  "medical",
  "earthquakeInsurance",
] as const;

export type AdditionalDeductionKey = (typeof ADDITIONAL_DEDUCTION_KEYS)[number];
export type AdditionalDeductions = Partial<Record<AdditionalDeductionKey, number>>;

export const ADDITIONAL_DEDUCTION_LABELS: Record<AdditionalDeductionKey, string> = {
  lifeInsuranceGeneral: "一般生命保険料（支払額）",
  lifeInsuranceCareMedical: "介護医療保険料（支払額）",
  lifeInsurancePension: "個人年金保険料（支払額）",
  medical: "医療費（補てん分を引いた支払額）",
  earthquakeInsurance: "地震保険料（支払額）",
};

export type TaxActionResult<T = undefined> =
  | { success: true; data: T }
  | { success: false; error: string };
