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
  // 対象外の控除の印は源泉徴収票の記録が持つので、記録が無い年（手入力だけ・記録を削除した）は出さない
  if (
    overrides.annualGrossIncome === undefined ||
    overrides.socialInsuranceTotal === undefined ||
    overrides.incomeTaxWithheldTotal === undefined ||
    !data.checkItems.some((item) => item.topic === "withholding")
  ) {
    return { kind: "unavailable", reason: "源泉徴収票を読み込んで反映すると表示します。" };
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
      // 未保存の調整額も含められるように、保存済みの effectiveTotal ではなく amounts から足す
      furusatoNozei: donationSummary.total + (amounts.furusatoNozei ?? 0),
      ...mergeDeductionInput(amounts, additional),
    },
    overrides
  ).taxReturnPayment.value;
  // 納付は100円未満切り捨て、還付は1円単位
  return payment > 0
    ? { kind: "payment", amount: Math.floor(payment / 100) * 100 }
    : { kind: "refund", amount: Math.round(-payment) };
}
