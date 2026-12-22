// 確定申告の見込み（還付・納付の額）。源泉徴収票の値がそろい、計算に入らない控除が無い年だけ出す（#2043）。
// 条件を満たさないまま「税額 − 源泉徴収税額」を出すと、実際には無い納付が表示されるため。
import { calculateAnnualResidentTax, mergeDeductionInput } from "./annual-tax";
import { uncoveredLabels } from "./check";
import type { TaxYearData } from "./data";

export type FilingEstimate =
  | { kind: "refund" | "payment"; amount: number }
  | { kind: "unavailable"; reason: string };

export function estimateFiling(
  data: Pick<TaxYearData, "year" | "amounts" | "additional" | "overrides" | "aggregate" | "donationSummary" | "checkItems">
): FilingEstimate {
  const { year, amounts, additional, overrides, aggregate, donationSummary } = data;
  if (
    overrides.annualGrossIncome === undefined ||
    overrides.socialInsuranceTotal === undefined ||
    overrides.incomeTaxWithheldTotal === undefined
  ) {
    return { kind: "unavailable", reason: "源泉徴収票の支払金額・社会保険料・源泉徴収税額を反映すると表示します。" };
  }
  const uncovered = uncoveredLabels(data.checkItems);
  if (uncovered.length > 0) {
    return { kind: "unavailable", reason: `${uncovered.join("、")}を計算できないため、表示しません。` };
  }
  const payment = calculateAnnualResidentTax(
    {
      year,
      annualGrossIncome: aggregate.grossIncome,
      socialInsuranceTotal: aggregate.socialInsuranceTotal,
      incomeTaxWithheldTotal: aggregate.incomeTaxWithheldTotal,
      furusatoNozei: donationSummary.effectiveTotal,
      ...mergeDeductionInput(amounts, additional),
    },
    overrides
  ).taxReturnPayment.value;
  // 納付は100円未満切り捨て、還付は1円単位
  return payment > 0
    ? { kind: "payment", amount: Math.floor(payment / 100) * 100 }
    : { kind: "refund", amount: Math.round(-payment) };
}
