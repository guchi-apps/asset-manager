"use client";

import { useMemo, useState } from "react";
import { flushSync } from "react-dom";

import {
  calculateAnnualResidentTax,
  mergeDeductionInput,
  type ResidentTaxBreakdownField,
} from "@/lib/tax/annual-tax";
import { uncoveredLabels } from "@/lib/tax/check";
import type { TaxYearData } from "@/lib/tax/data";
import { computeQuota } from "@/lib/tax/quota";
import { DEDUCTION_TYPES, type DeductionType } from "@/lib/tax/types";
import { Badge } from "@/components/ui/badge";
import { ChatGptSnapshotDialog } from "./chatgpt-snapshot-dialog";
import { DeductionForm } from "./deduction-form";
import { TaxDisclosure } from "./disclosure";
import { FurusatoLimitSimulator } from "./furusato-quota-card";
import { overrideInputId, TaxCalculationDetail } from "./tax-calculation-detail";
import { TaxCheckCard } from "./tax-check-card";
import { TaxSummaryCard } from "./tax-summary-card";

type SectionKey = "incomeTax" | "residentTax" | "deductions" | "quota";
type Amounts = Partial<Record<DeductionType, number>>;

function formatYen(value: number): string {
  return `${Math.round(value).toLocaleString()}円`;
}

export function TaxYearSection({
  data,
  isQuotaInitiallyOpen,
}: {
  data: TaxYearData;
  isQuotaInitiallyOpen: boolean;
}) {
  const { year, overrides, isLocked, aggregate, projection, donationSummary } = data;

  // 開閉・編集中の行・未保存の控除はここで持つ。保存して再読み込みしても、折りたたんでも失わない
  const [openSections, setOpenSections] = useState<Partial<Record<SectionKey, boolean>>>({
    quota: isQuotaInitiallyOpen,
  });
  const [showAll, setShowAll] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [editingField, setEditingField] = useState<ResidentTaxBreakdownField | null>(null);
  const [draft, setDraft] = useState<Amounts>({});

  // 保存や源泉徴収票の反映でサーバー側の控除が変わった項目は、手元の入力を捨てて保存済みの値に合わせる
  const [savedAmounts, setSavedAmounts] = useState(data.amounts);
  if (savedAmounts !== data.amounts) {
    setSavedAmounts(data.amounts);
    setDraft((prev) => {
      const next = { ...prev };
      for (const key of DEDUCTION_TYPES) {
        if (savedAmounts[key] !== data.amounts[key]) delete next[key];
      }
      return next;
    });
  }
  const amounts = useMemo<Amounts>(() => ({ ...data.amounts, ...draft }), [data.amounts, draft]);
  const hasUnsavedDeductions = DEDUCTION_TYPES.some((key) => (amounts[key] ?? 0) !== (data.amounts[key] ?? 0));

  // 源泉徴収票の値で上書き済みならそちらを、まだなら実績＋見込みの推定値を試算の初期値にする。
  // 試算欄と相談用スナップショットが同じ試算値を参照するため、ここで一元管理する
  const baseGrossIncome = overrides.annualGrossIncome ?? projection.estimatedGrossIncome;
  const baseSocialInsuranceTotal =
    overrides.socialInsuranceTotal ?? projection.estimatedSocialInsuranceTotal;

  const [estimatedGrossIncome, setEstimatedGrossIncome] = useState<number | undefined>(
    baseGrossIncome || undefined
  );
  const [estimatedSocialInsuranceTotal, setEstimatedSocialInsuranceTotal] = useState<
    number | undefined
  >(baseSocialInsuranceTotal || undefined);

  // 源泉徴収票の値を保存した直後など、サーバー側の初期値が変わったら試算欄も追従させる
  // （props の変化に合わせて state を作り直すため、レンダー中に直接更新する）
  const [baseValues, setBaseValues] = useState({ baseGrossIncome, baseSocialInsuranceTotal });
  if (
    baseValues.baseGrossIncome !== baseGrossIncome ||
    baseValues.baseSocialInsuranceTotal !== baseSocialInsuranceTotal
  ) {
    setBaseValues({ baseGrossIncome, baseSocialInsuranceTotal });
    setEstimatedGrossIncome(baseGrossIncome || undefined);
    setEstimatedSocialInsuranceTotal(baseSocialInsuranceTotal || undefined);
  }

  const breakdown = useMemo(
    () =>
      calculateAnnualResidentTax(
        {
          year,
          annualGrossIncome: aggregate.grossIncome,
          socialInsuranceTotal: aggregate.socialInsuranceTotal,
          ...mergeDeductionInput(amounts, data.additional),
          furusatoNozei: donationSummary.total + (amounts.furusatoNozei ?? 0),
          incomeTaxWithheldTotal: aggregate.incomeTaxWithheldTotal,
        },
        overrides
      ),
    [year, aggregate, amounts, data.additional, donationSummary.total, overrides]
  );
  const quota = computeQuota({
    year,
    additional: data.additional,
    projection,
    amounts,
    overrides,
    donation: donationSummary,
    grossIncome: estimatedGrossIncome,
    socialInsuranceTotal: estimatedSocialInsuranceTotal,
  });
  const isSimulating =
    (estimatedGrossIncome ?? 0) !== baseGrossIncome ||
    (estimatedSocialInsuranceTotal ?? 0) !== baseSocialInsuranceTotal;

  function disclosureProps(key: SectionKey) {
    return {
      open: openSections[key] ?? false,
      onOpenChange: (open: boolean) => setOpenSections((prev) => ({ ...prev, [key]: open })),
    };
  }

  // 「手で入力」から、所得税の内訳の「給与収入」を開いて入力欄へ送る
  function goToWithholdingInput() {
    flushSync(() => {
      setOpenSections((prev) => ({ ...prev, incomeTax: true }));
      setEditingField("annualGrossIncome");
    });
    const input = document.getElementById(overrideInputId("annualGrossIncome", year));
    input?.scrollIntoView({ behavior: "smooth", block: "center" });
    input?.focus({ preventScroll: true });
  }

  const detailProps = {
    year,
    breakdown,
    amounts,
    additional: data.additional,
    overrides,
    isLocked,
    editingField,
    onEditingFieldChange: setEditingField,
  };
  // 年末の確認で追加した分も、計算と同じ合わせ方で足す
  const premiums = mergeDeductionInput(amounts, data.additional);
  const premiumTotal =
    premiums.lifeInsuranceGeneral + premiums.lifeInsuranceCareMedical + premiums.lifeInsurancePension;
  // 年収が無い年は均等割だけの税額になるため、要約にも金額を出さない
  const hasIncome = isLocked || breakdown.annualGrossIncome.value !== 0;

  return (
    <div className="space-y-4">
      <TaxSummaryCard
        data={data}
        amounts={amounts}
        breakdown={breakdown}
        quota={quota}
        uncovered={uncoveredLabels(data.checkItems)}
      />

      {/* スマホでは1列に並べ、相談用データのボタンだけ末尾へ送る */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-start">
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          <TaxCheckCard
            data={data}
            breakdown={breakdown}
            hasUnsavedDeductions={hasUnsavedDeductions}
            onManualInput={goToWithholdingInput}
          />
          <div className="order-last lg:order-none">
            <ChatGptSnapshotDialog
              isSimulating={isSimulating}
              state={{
                year,
                isLocked,
                aggregate,
                projection,
                amounts,
                additional: data.additional,
                overrides,
                donation: donationSummary,
                estimatedGrossIncome,
                estimatedSocialInsuranceTotal,
              }}
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <TaxDisclosure
            title="所得税の内訳"
            summary={hasIncome ? `税額 ${formatYen(breakdown.incomeTaxAndSurtaxTotal.value)}` : "給与の記録なし"}
            {...disclosureProps("incomeTax")}
          >
            <TaxCalculationDetail
              {...detailProps}
              section="incomeTax"
              showAll={showAll.incomeTax ?? false}
              onShowAllChange={(value) => setShowAll((prev) => ({ ...prev, incomeTax: value }))}
            />
          </TaxDisclosure>
          <TaxDisclosure
            title="住民税の内訳"
            summary={hasIncome ? `年 ${formatYen(breakdown.annualTotal.value)}` : "給与の記録なし"}
            {...disclosureProps("residentTax")}
          >
            <TaxCalculationDetail
              {...detailProps}
              section="residentTax"
              showAll={showAll.residentTax ?? false}
              onShowAllChange={(value) => setShowAll((prev) => ({ ...prev, residentTax: value }))}
            />
          </TaxDisclosure>
          <TaxDisclosure
            title="控除の入力"
            summary={
              <span className="flex flex-wrap gap-x-3">
                <span>生命保険料（支払額） {formatYen(premiumTotal)}</span>
                <span>ふるさと納税 {formatYen(donationSummary.total + (amounts.furusatoNozei ?? 0))}</span>
              </span>
            }
            badge={hasUnsavedDeductions && <Badge variant="secondary">未保存</Badge>}
            {...disclosureProps("deductions")}
          >
            <DeductionForm
              year={year}
              amounts={amounts}
              additional={data.additional}
              onAmountChange={(key, value) => setDraft((prev) => ({ ...prev, [key]: value }))}
              hasUnsaved={hasUnsavedDeductions}
              donationSummary={donationSummary}
            />
          </TaxDisclosure>
          <TaxDisclosure
            id="tax-quota"
            title="ふるさと納税の上限を試算"
            summary={estimatedGrossIncome ? `年収 ${formatYen(estimatedGrossIncome)}で計算` : "年収が未入力"}
            badge={isSimulating && <Badge variant="secondary">試算中</Badge>}
            {...disclosureProps("quota")}
          >
            <FurusatoLimitSimulator
              year={year}
              projection={projection}
              quota={quota}
              isLimitOverridden={overrides.furusatoNozeiLimit !== undefined}
              isEdited={isSimulating}
              grossIncome={estimatedGrossIncome}
              socialInsuranceTotal={estimatedSocialInsuranceTotal}
              onGrossIncomeChange={setEstimatedGrossIncome}
              onSocialInsuranceTotalChange={setEstimatedSocialInsuranceTotal}
            />
          </TaxDisclosure>
        </div>
      </div>
    </div>
  );
}
