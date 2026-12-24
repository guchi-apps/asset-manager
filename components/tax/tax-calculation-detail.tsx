"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronRight } from "lucide-react";

import {
  basicDeductionTiers,
  mergeDeductionInput,
  type AnnualResidentTaxBreakdown,
  type ResidentTaxBreakdownField,
  type ResidentTaxOverrides,
} from "@/lib/tax/annual-tax";
import { cn } from "@/lib/utils";
import { AmountInput } from "@/components/payroll/amount-input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AutoCalcHint } from "@/components/payroll/auto-calc-hint";
import { saveOverrides } from "@/app/actions/tax";
import type { AdditionalDeductions, DeductionType } from "@/lib/tax/types";

type FieldMeta = {
  field: ResidentTaxBreakdownField;
  label: string;
  formula: string;
  isRate?: boolean;
  renderExtra?: (
    breakdown: AnnualResidentTaxBreakdown,
    amounts: Partial<Record<DeductionType, number>>,
    year: number
  ) => React.ReactNode;
};

type BracketRow = { max: number | null; label: string; value: string };

function buildBracketRows(defs: { max: number | null; value: string }[]): BracketRow[] {
  return defs.map((def, i) => {
    const prevMax = i > 0 ? defs[i - 1].max : null;
    const label =
      prevMax === null
        ? `${def.max!.toLocaleString()}円未満`
        : def.max !== null
          ? `${prevMax.toLocaleString()}円以上 ${def.max.toLocaleString()}円未満`
          : `${prevMax.toLocaleString()}円以上`;
    return { max: def.max, label, value: def.value };
  });
}

function BracketTable({ rows, activeValue }: { rows: BracketRow[]; activeValue: number }) {
  const activeIndex = (() => {
    const idx = rows.findIndex((r) => r.max !== null && activeValue < r.max);
    return idx === -1 ? rows.length - 1 : idx;
  })();
  return (
    <table className="mt-2 w-full text-xs">
      <tbody>
        {rows.map((r, i) => (
          <tr
            key={r.label}
            className={cn("border-t first:border-t-0", i === activeIndex && "bg-primary/10 font-semibold")}
          >
            <td className="py-1 pr-3 text-muted-foreground">{r.label}</td>
            <td className="py-1 text-right whitespace-nowrap">{r.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 生命保険料控除(新制度)の速算表。区分ごとに控除額の求め方が異なるため、
// 該当区分の計算式を表示する
type LifeInsuranceThresholds = { first: number; second: number; third: number };

function buildLifeInsuranceRows(thresholds: LifeInsuranceThresholds) {
  const { first, second, third } = thresholds;
  const tier2Add = first / 2;
  const tier3Add = first / 2 + second / 4;
  const capAmount = first / 2 + second / 4 + third / 4;
  return [
    { max: first, label: `${first.toLocaleString()}円以下`, formula: "支払保険料の全額" },
    {
      max: second,
      label: `${first.toLocaleString()}円超 ${second.toLocaleString()}円以下`,
      formula: `支払保険料 × 1/2 + ${tier2Add.toLocaleString()}円`,
    },
    {
      max: third,
      label: `${second.toLocaleString()}円超 ${third.toLocaleString()}円以下`,
      formula: `支払保険料 × 1/4 + ${tier3Add.toLocaleString()}円`,
    },
    { max: null, label: `${third.toLocaleString()}円超`, formula: `一律 ${capAmount.toLocaleString()}円` },
  ];
}

const LIFE_INSURANCE_INCOME_TAX_ROWS = buildLifeInsuranceRows({
  first: 20000,
  second: 40000,
  third: 80000,
});
const LIFE_INSURANCE_RESIDENT_TAX_ROWS = buildLifeInsuranceRows({
  first: 12000,
  second: 32000,
  third: 56000,
});

function LifeInsuranceDeductionTable({
  rows,
  premium,
}: {
  rows: ReturnType<typeof buildLifeInsuranceRows>;
  premium: number;
}) {
  const activeIndex = (() => {
    const idx = rows.findIndex((r) => r.max !== null && premium <= r.max);
    return idx === -1 ? rows.length - 1 : idx;
  })();
  return (
    <table className="mt-2 w-full text-xs">
      <tbody>
        {rows.map((r, i) => (
          <tr
            key={r.label}
            className={cn(
              "border-t first:border-t-0 align-top",
              i === activeIndex && "bg-primary/10 font-semibold"
            )}
          >
            <td className="py-1 pr-3 text-muted-foreground">{r.label}</td>
            <td className="py-1 text-right whitespace-nowrap">{r.formula}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 給与所得額に応じた所得税の基礎控除額。2,350万円までの区分は対象年で変わる
function basicDeductionIncomeTaxBrackets(year: number): BracketRow[] {
  return buildBracketRows([
    ...basicDeductionTiers(year).map(({ max, amount }) => ({ max, value: `${amount.toLocaleString()}円` })),
    { max: 24000000, value: "480,000円" },
    { max: 24500000, value: "320,000円" },
    { max: 25000000, value: "160,000円" },
    { max: null, value: "0円" },
  ]);
}

// 給与所得額に応じた住民税の基礎控除額
const BASIC_DEDUCTION_RESIDENT_TAX_BRACKETS = buildBracketRows([
  { max: 24000000, value: "430,000円" },
  { max: 24500000, value: "290,000円" },
  { max: 25000000, value: "150,000円" },
  { max: null, value: "0円" },
]);

// 課税される所得金額に応じた所得税率の速算表
const INCOME_TAX_RATE_BRACKETS = buildBracketRows([
  { max: 1950000, value: "5%" },
  { max: 3300000, value: "10%" },
  { max: 6950000, value: "20%" },
  { max: 9000000, value: "23%" },
  { max: 18000000, value: "33%" },
  { max: 40000000, value: "40%" },
  { max: null, value: "45%" },
]);

// 所得税額の累進課税の速算式(税率と同じ境界値)
const INCOME_TAX_MARGINAL_BRACKETS = [
  { max: 1950000, rate: 0.05 },
  { max: 3300000, rate: 0.1 },
  { max: 6950000, rate: 0.2 },
  { max: 9000000, rate: 0.23 },
  { max: 18000000, rate: 0.33 },
  { max: 40000000, rate: 0.4 },
  { max: null, rate: 0.45 },
];

function IncomeTaxAmountBreakdown({ taxableIncome }: { taxableIncome: number }) {
  let lower = 0;
  const rows: { range: string; amount: number; rate: number; tax: number }[] = [];
  for (const bracket of INCOME_TAX_MARGINAL_BRACKETS) {
    const upper = bracket.max ?? Infinity;
    const amount = Math.max(Math.min(taxableIncome, upper) - lower, 0);
    if (amount > 0) {
      rows.push({
        range:
          lower === 0
            ? `${bracket.max!.toLocaleString()}円以下`
            : bracket.max !== null
              ? `${lower.toLocaleString()}円超 ${bracket.max.toLocaleString()}円以下`
              : `${lower.toLocaleString()}円超`,
        amount,
        rate: bracket.rate,
        tax: amount * bracket.rate,
      });
    }
    lower = upper;
    if (taxableIncome <= upper) break;
  }
  const total = rows.reduce((sum, r) => sum + r.tax, 0);

  return (
    <table className="mt-2 w-full text-xs">
      <thead>
        <tr className="text-muted-foreground">
          <th className="pb-1 text-left font-normal">対象金額</th>
          <th className="pb-1 text-right font-normal">税率</th>
          <th className="pb-1 text-right font-normal">税額</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.range} className="border-t align-top">
            <td className="py-1 pr-2 text-muted-foreground">
              {r.range}
              <br />
              {r.amount.toLocaleString()} 円
            </td>
            <td className="py-1 text-right">{Math.round(r.rate * 100)}%</td>
            <td className="py-1 text-right whitespace-nowrap">
              {Math.round(r.tax).toLocaleString()} 円
            </td>
          </tr>
        ))}
        <tr className="border-t font-semibold">
          <td className="py-1" colSpan={2}>
            合計
          </td>
          <td className="py-1 text-right whitespace-nowrap">{Math.round(total).toLocaleString()} 円</td>
        </tr>
      </tbody>
    </table>
  );
}

// 資産管理.xlsx「税金計算」シートB列の項目・並び順に合わせている
const COMMON_FIELDS: FieldMeta[] = [
  {
    field: "annualGrossIncome",
    label: "給与収入",
    formula: "その年に登録された給与・賞与の支給額の合計から、通勤手当等の非課税支給額を除いたもの(自動集計)",
  },
  {
    field: "employmentIncome",
    label: "給与所得額",
    formula: "給与収入の額に応じた給与所得控除後の金額(所得税法の速算式)",
  },
  {
    field: "socialInsuranceTotal",
    label: "社会保険料控除",
    formula: "その年の給与・賞与に登録された健康保険料・厚生年金保険料・雇用保険料の合計(自動集計)",
  },
  {
    field: "furusatoNozeiEffective",
    label: "ふるさと納税 計算値",
    formula: "「ふるさと納税」の年間合計額をそのまま使用",
  },
];

const INCOME_TAX_FIELDS: FieldMeta[] = [
  {
    field: "lifeInsuranceGeneralDeductionIncomeTax",
    label: "一般生命保険料(控除額)",
    formula: "一般生命保険料(支払額)から算出した所得税の控除額(新制度の速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_INCOME_TAX_ROWS}
        premium={amounts.lifeInsuranceGeneral ?? 0}
      />
    ),
  },
  {
    field: "lifeInsuranceCareMedicalDeductionIncomeTax",
    label: "介護医療保険料(控除額)",
    formula: "介護医療保険料(支払額)から算出した所得税の控除額(一般生命保険料と同じ速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_INCOME_TAX_ROWS}
        premium={amounts.lifeInsuranceCareMedical ?? 0}
      />
    ),
  },
  {
    field: "lifeInsurancePensionDeductionIncomeTax",
    label: "個人年金保険料(控除額)",
    formula: "個人年金保険料(支払額)から算出した所得税の控除額(一般生命保険料と同じ速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_INCOME_TAX_ROWS}
        premium={amounts.lifeInsurancePension ?? 0}
      />
    ),
  },
  {
    field: "lifeInsuranceForIncomeTax",
    label: "生命保険料控除",
    formula: "一般 + 介護医療 + 個人年金の各控除額(所得税用)の合計（上限12万円）",
  },
  {
    field: "basicDeductionForIncomeTax",
    label: "基礎控除",
    formula: "給与所得額に応じた所得税の基礎控除額(対象年の税制の速算表)",
    renderExtra: (breakdown, _amounts, year) => (
      <BracketTable rows={basicDeductionIncomeTaxBrackets(year)} activeValue={breakdown.employmentIncome.auto} />
    ),
  },
  {
    field: "furusatoDeductionForIncomeTax",
    label: "寄付金控除(ふるさと納税分)",
    formula: "MAX(ふるさと納税 計算値 − 2,000円, 0)",
  },
  {
    field: "incomeDeductionTotalForIncomeTax",
    label: "所得控除額合計",
    formula:
      "社会保険料控除 + 生命保険料控除(所得税) + 基礎控除(所得税) + 寄付金控除(ふるさと納税分) + 地震保険料控除 + 医療費控除",
  },
  {
    field: "taxableIncomeForIncomeTax",
    label: "課税される所得金額",
    formula: "給与所得額 − 所得控除額合計（1,000円未満切り捨て）",
  },
  {
    field: "incomeTaxRate",
    label: "所得税率",
    formula: "課税される所得金額に応じた所得税の速算表の税率",
    isRate: true,
    renderExtra: (breakdown) => (
      <BracketTable rows={INCOME_TAX_RATE_BRACKETS} activeValue={breakdown.taxableIncomeForIncomeTax.auto} />
    ),
  },
  {
    field: "incomeTaxAmount",
    label: "所得税額",
    formula: "課税される所得金額に所得税の累進税率を適用した金額(速算式)。下表は税率ごとの内訳",
    renderExtra: (breakdown) => (
      <IncomeTaxAmountBreakdown taxableIncome={breakdown.taxableIncomeForIncomeTax.auto} />
    ),
  },
  {
    field: "flatTaxReduction2024",
    label: "定額減税(2024年)",
    formula: "令和6年分のみ実施された定額減税(所得税分)。既定値は0円のため、対象年度のみ手入力してください",
  },
  {
    field: "baseIncomeTaxAmount",
    label: "基準所得税額",
    formula: "所得税額 − 定額減税(2024年)",
  },
  {
    field: "reconstructionSurtax",
    label: "復興特別所得税額",
    formula: "基準所得税額 × 2.1%（1円未満切り捨て）",
  },
  {
    field: "incomeTaxAndSurtaxTotal",
    label: "所得税及び復興特別所得税の額",
    formula: "基準所得税額 + 復興特別所得税額",
  },
  {
    field: "incomeTaxWithheldTotal",
    label: "源泉徴収税額",
    formula: "その年の給与・賞与から天引きされた所得税の合計(自動集計)",
  },
  {
    field: "taxReturnPayment",
    label: "申告納税額",
    formula: "所得税及び復興特別所得税の額 − 源泉徴収税額（マイナスの場合は還付）",
  },
];

const RESIDENT_TAX_FIELDS: FieldMeta[] = [
  {
    field: "lifeInsuranceGeneralDeductionResidentTax",
    label: "一般生命保険料(控除額)",
    formula: "一般生命保険料(支払額)から算出した住民税の控除額(速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_RESIDENT_TAX_ROWS}
        premium={amounts.lifeInsuranceGeneral ?? 0}
      />
    ),
  },
  {
    field: "lifeInsuranceCareMedicalDeductionResidentTax",
    label: "介護医療保険料(控除額)",
    formula: "介護医療保険料(支払額)から算出した住民税の控除額(一般生命保険料と同じ速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_RESIDENT_TAX_ROWS}
        premium={amounts.lifeInsuranceCareMedical ?? 0}
      />
    ),
  },
  {
    field: "lifeInsurancePensionDeductionResidentTax",
    label: "個人年金保険料(控除額)",
    formula: "個人年金保険料(支払額)から算出した住民税の控除額(一般生命保険料と同じ速算表)",
    renderExtra: (_breakdown, amounts) => (
      <LifeInsuranceDeductionTable
        rows={LIFE_INSURANCE_RESIDENT_TAX_ROWS}
        premium={amounts.lifeInsurancePension ?? 0}
      />
    ),
  },
  {
    field: "lifeInsuranceForResidentTax",
    label: "生命保険料控除",
    formula: "一般 + 介護医療 + 個人年金の各控除額(住民税用)の合計（上限7万円）",
  },
  {
    field: "basicDeductionForResidentTax",
    label: "基礎控除",
    formula: "給与所得額に応じた住民税の基礎控除額の速算表",
    renderExtra: (breakdown) => (
      <BracketTable
        rows={BASIC_DEDUCTION_RESIDENT_TAX_BRACKETS}
        activeValue={breakdown.employmentIncome.auto}
      />
    ),
  },
  {
    field: "incomeDeductionTotalForResidentTax",
    label: "所得控除合計",
    formula: "社会保険料控除 + 生命保険料控除(住民税) + 基礎控除(住民税) + 地震保険料控除 + 医療費控除",
  },
  {
    field: "taxableIncomeForResidentTax",
    label: "課税所得金額",
    formula: "給与所得額 − 所得控除合計（1,000円未満切り捨て）",
  },
  {
    field: "residentTaxRateCity",
    label: "市民税所得割率",
    formula: "市民税の所得割率(標準税率6%)",
    isRate: true,
  },
  {
    field: "residentTaxRatePrefecture",
    label: "県民税所得割率",
    formula: "県民税の所得割率(標準税率4%)",
    isRate: true,
  },
  {
    field: "incomeLeviedCity",
    label: "(市民)税額控除前所得割額",
    formula: "課税所得金額 × 市民税所得割率",
  },
  {
    field: "incomeLeviedPrefecture",
    label: "(県民)税額控除前所得割額",
    formula: "課税所得金額 × 県民税所得割率",
  },
  {
    field: "totalIncomeLevied",
    label: "税額控除前所得割額",
    formula: "(市民)+(県民)税額控除前所得割額の合計",
  },
  {
    field: "adjustmentDeductionCity",
    label: "(市民)調整控除",
    formula: "市民税の調整控除(定額1,500円)",
  },
  {
    field: "adjustmentDeductionPrefecture",
    label: "(県民)調整控除",
    formula: "県民税の調整控除(定額1,000円)",
  },
  {
    field: "adjustmentDeductionTotal",
    label: "調整控除",
    formula: "(市民)+(県民)調整控除の合計",
  },
  {
    field: "incomeLeviedAfterAdjustment",
    label: "調整控除後の所得割額",
    formula: "税額控除前所得割額 − 調整控除",
  },
  {
    field: "incomeLeviedAfterAdjustmentTimes02",
    label: "調整控除後の所得割額×0.2",
    formula: "調整控除後の所得割額 × 20%（ふるさと納税の特例控除の上限計算に使用）",
  },
  {
    field: "furusatoNozeiLimit",
    label: "(参考)ふるさと納税上限",
    formula:
      "調整控除後の所得割額×0.2 ÷ (1 − 10% − 税率×1.021) + 2,000円。税率は、住民税の課税所得金額 − 5万円 − (所得税の基礎控除 − 48万円) を所得税の速算表に当てた値（令和6年分以前は所得税率）。参考値のため他の項目には影響しません",
  },
  {
    field: "donationBase",
    label: "寄付金-2000円",
    formula: "MAX(ふるさと納税 計算値 − 2,000円, 0)",
  },
  {
    field: "donationCreditBasic",
    label: "寄付金税額控除(基本分)",
    formula: "寄付金-2000円 × 10%",
  },
  {
    field: "donationCreditSpecial",
    label: "寄付金税額控除(特例分)",
    formula: "MIN(調整控除後の所得割額×0.2, 寄付金-2000円 × (1 − 10% − 税率×1.021))。税率はふるさと納税上限と同じ",
  },
  {
    field: "donationCreditCity",
    label: "(市民)寄付金税額控除",
    formula: "(基本分+特例分) × 市民税率 ÷ (市民税率+県民税率)（1円未満切り上げ）",
  },
  {
    field: "donationCreditPrefecture",
    label: "(県民)寄付金税額控除",
    formula: "(基本分+特例分) × 県民税率 ÷ (市民税率+県民税率)（1円未満切り上げ）",
  },
  {
    field: "taxCreditCity",
    label: "(市民)税額控除額",
    formula: "(市民)調整控除 + (市民)寄付金税額控除",
  },
  {
    field: "taxCreditPrefecture",
    label: "(県民)税額控除額",
    formula: "(県民)調整控除 + (県民)寄付金税額控除",
  },
  {
    field: "incomeLeviedCityFinal",
    label: "(市民)所得割額",
    formula: "MAX((市民)税額控除前所得割額 − (市民)税額控除額, 0)（100円未満切り捨て）",
  },
  {
    field: "incomeLeviedPrefectureFinal",
    label: "(県民)所得割額",
    formula: "MAX((県民)税額控除前所得割額 − (県民)税額控除額, 0)（100円未満切り捨て）",
  },
  {
    field: "perCapitaLevyCity",
    label: "(市民)均等割額",
    formula: "市民税の均等割(全国標準額 3,000円)",
  },
  {
    field: "perCapitaLevyPrefecture",
    label: "(県民)均等割額",
    formula: "県民税の均等割(全国標準額 1,000円。自治体独自の上乗せがある場合は上書きしてください)",
  },
  {
    field: "forestEnvironmentTax",
    label: "森林環境税",
    formula: "森林環境税(全国一律 1,000円)",
  },
  {
    field: "annualTotal",
    label: "特別徴収税額",
    formula: "(市民)+(県民)所得割額 + (市民)+(県民)均等割額 + 森林環境税",
  },
  {
    field: "juneAmount",
    label: "特別徴収税額(6月分・端数調整)",
    formula: "特別徴収税額 − (7月〜翌年5月分 × 11か月)。端数を6月分にまとめて調整します",
  },
  {
    field: "elevenMonthAmount",
    label: "特別徴収税額(7月〜翌年5月分・各月)",
    formula: "特別徴収税額 ÷ 12（100円未満切り捨て）を7月〜翌年5月の各月分として使用",
  },
];

export type TaxCalculationSection = "incomeTax" | "residentTax";

const FIELDS_BY_SECTION: Record<TaxCalculationSection, FieldMeta[]> = {
  incomeTax: [...COMMON_FIELDS, ...INCOME_TAX_FIELDS],
  residentTax: RESIDENT_TAX_FIELDS,
};

/** 最初から出す主な項目。残りは「途中の計算もすべて表示」で出す */
const MAIN_FIELDS: ReadonlySet<ResidentTaxBreakdownField> = new Set<ResidentTaxBreakdownField>([
  "annualGrossIncome",
  "employmentIncome",
  "socialInsuranceTotal",
  "lifeInsuranceForIncomeTax",
  "incomeDeductionTotalForIncomeTax",
  "taxableIncomeForIncomeTax",
  "incomeTaxAndSurtaxTotal",
  "incomeTaxWithheldTotal",
  "taxReturnPayment",
  "lifeInsuranceForResidentTax",
  "incomeDeductionTotalForResidentTax",
  "taxableIncomeForResidentTax",
  "incomeLeviedCityFinal",
  "incomeLeviedPrefectureFinal",
  "annualTotal",
  "juneAmount",
  "elevenMonthAmount",
]);

export function overrideInputId(field: ResidentTaxBreakdownField, year: number): string {
  return `${field}-${year}`;
}

/** 率は割合（0.06）で持ち、画面では％（6）で扱う。掛け算の端数（7.000000000000001）は落とす */
function toDisplayValue(value: number, isRate: boolean | undefined): number {
  return isRate ? Math.round(value * 100 * 1e6) / 1e6 : value;
}

function formatFieldValue(value: number, isRate: boolean | undefined): string {
  return isRate ? `${toDisplayValue(value, isRate)}%` : `${Math.round(value).toLocaleString()}円`;
}

function OverrideEditor({
  meta,
  year,
  breakdown,
  amounts,
  additional,
  override,
  isLocked,
  onClose,
}: {
  meta: FieldMeta;
  year: number;
  breakdown: AnnualResidentTaxBreakdown;
  amounts: Partial<Record<DeductionType, number>>;
  additional: AdditionalDeductions;
  override: number | undefined;
  isLocked: boolean;
  onClose: () => void;
}) {
  const { field, label, formula, isRate, renderExtra } = meta;
  const router = useRouter();
  const [isSaving, startSave] = useTransition();
  const [value, setValue] = useState(override === undefined ? undefined : toDisplayValue(override, isRate));
  const auto = toDisplayValue(breakdown[field].auto, isRate);
  const inputId = overrideInputId(field, year);

  // null は手入力の解除（自動計算に戻す）
  function save(next: number | null) {
    startSave(async () => {
      const result = await saveOverrides({ year, values: { [field]: next } });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(next === null ? `${label}を自動計算に戻しました` : `${label}を保存しました`);
      router.refresh();
      onClose();
    });
  }

  return (
    <form
      className="mb-3 space-y-2 rounded-md bg-muted p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (value !== undefined) save(isRate ? value / 100 : value);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{formula}</p>
      {renderExtra?.(breakdown, { ...amounts, ...mergeDeductionInput(amounts, additional) }, year)}
      <Label htmlFor={inputId}>{isRate ? "率を直す（%）" : "金額を直す"}</Label>
      <AmountInput
        id={inputId}
        placeholder={auto.toLocaleString()}
        value={value}
        onChange={setValue}
        allowDecimal={isRate}
        allowNegative={field === "taxReturnPayment"}
      />
      <AutoCalcHint manualValue={value} autoValue={auto} unit={isRate ? "%" : "円"} />
      <div className="flex flex-wrap gap-2">
        {/* 空欄の保存は手入力の解除と区別が付かず、確定済みの年では確定も外れるため受け付けない */}
        <Button type="submit" size="sm" disabled={isSaving || value === undefined}>
          保存
        </Button>
        {override !== undefined && !isLocked && (
          <Button type="button" size="sm" variant="outline" disabled={isSaving} onClick={() => save(null)}>
            自動計算に戻す
          </Button>
        )}
      </div>
    </form>
  );
}

/** 計算過程の一覧。行を押すと計算式と入力欄が開き、1項目ずつ手入力で直せる */
export function TaxCalculationDetail({
  section,
  year,
  breakdown,
  amounts,
  additional,
  overrides,
  isLocked,
  showAll,
  onShowAllChange,
  editingField,
  onEditingFieldChange,
}: {
  section: TaxCalculationSection;
  year: number;
  breakdown: AnnualResidentTaxBreakdown;
  amounts: Partial<Record<DeductionType, number>>;
  additional: AdditionalDeductions;
  overrides: ResidentTaxOverrides;
  isLocked: boolean;
  showAll: boolean;
  onShowAllChange: (showAll: boolean) => void;
  editingField: ResidentTaxBreakdownField | null;
  onEditingFieldChange: (field: ResidentTaxBreakdownField | null) => void;
}) {
  const fields = FIELDS_BY_SECTION[section];
  // 確定済みの年は全項目が上書きになるため、手入力の印は付けない
  const isManual = (field: ResidentTaxBreakdownField) => !isLocked && overrides[field] !== undefined;
  // 手入力した項目は、途中の計算でも隠さない（どこを直したか分からなくなるため）
  const mainFields = fields.filter(({ field }) => MAIN_FIELDS.has(field) || isManual(field));
  const hiddenCount = fields.length - mainFields.length;

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        行を押すと計算式の確認と金額の修正ができます。
      </p>
      <ul className="divide-y">
        {(showAll ? fields : mainFields).map((meta) => {
          const { field, label, isRate } = meta;
          const isEditing = editingField === field;
          return (
            <li key={field}>
              <button
                type="button"
                aria-expanded={isEditing}
                className="flex min-h-11 w-full items-center gap-2 py-2 text-left text-sm hover:bg-accent/50"
                onClick={() => onEditingFieldChange(isEditing ? null : field)}
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                  {label}
                  {isManual(field) && (
                    <Badge variant="outline" className="border-primary/40 text-primary">
                      手入力
                    </Badge>
                  )}
                </span>
                <span className="shrink-0 font-medium tabular-nums">
                  {formatFieldValue(breakdown[field].value, isRate)}
                </span>
                <ChevronRight
                  className={cn(
                    "size-4 shrink-0 text-muted-foreground transition-transform",
                    isEditing && "rotate-90"
                  )}
                />
              </button>
              {isEditing && (
                <OverrideEditor
                  // 源泉徴収票の反映などで保存値が変わったら、入力欄を作り直す
                  key={overrides[field] ?? "auto"}
                  meta={meta}
                  year={year}
                  breakdown={breakdown}
                  amounts={amounts}
                  additional={additional}
                  override={overrides[field]}
                  isLocked={isLocked}
                  onClose={() => onEditingFieldChange(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          aria-expanded={showAll}
          onClick={() => onShowAllChange(!showAll)}
        >
          {showAll ? "主な項目だけ表示" : `途中の計算もすべて表示（残り${hiddenCount}項目）`}
        </Button>
      )}
    </div>
  );
}
