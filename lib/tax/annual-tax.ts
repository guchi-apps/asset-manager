// 年次データ（前年の給与・賞与合計、生命保険料支払額、ふるさと納税額）から所得税の確定申告額・住民税の月割額を推定する。
// ユーザーの Excel シート（資産管理.xlsx「税金計算」シート）の数式を再現したもので、以下を前提とした簡略化：
// - 扶養親族等の数=0人（配偶者控除・扶養控除は考慮しない）
// - 生命保険料控除は各保険種別の上限と、3種合計の上限（所得税12万円・住民税7万円）を適用する
// - 均等割・森林環境税は全国標準額（市区町村独自の上乗せは非対応）
// - 給与所得控除・基礎控除は対象年で切り替える。令和7年分以前は令和7年分の式、令和8年分以降は
//   令和8年度税制改正の式（令和8・9年分は特例の上乗せあり）。違う場合は `overrides` で上書きする
//
// 出典（令和8年分）: 財務省「令和8年度税制改正の大綱」https://www.mof.go.jp/tax_policy/tax_reform/outline/fy2026/08taikou_01.htm
// ふるさと納税の特例控除の割合: 横浜市「税額控除（令和8年度課税以降）」
//
// 計算過程の各ステップは実際の申告書・課税決定通知書の金額で上書きできるようにしており（`overrides`）、
// 上書きした値は下流のステップにも反映される（例: 給与所得を上書きすると基礎控除以降も再計算される）。

import type { AdditionalDeductions, DeductionType } from "./types";

// 年末調整・賞与の所得税(差額)項目は、他の控除項目と異なり追加徴収・還付の
// どちらもあり得るため、フォーム入力・保存時に符号を保持する必要がある特別な項目として扱う。
// 控除の項目なら正=徴収・負=還付、支給の項目なら正=還付。
export const INCOME_TAX_ADJUSTMENT_ITEM_NAMES = ["年末調整", "所得税(差額)"];

export function getResidentTaxAssessmentYear(salaryDate: Date): number {
  const month = salaryDate.getMonth() + 1;
  const year = salaryDate.getFullYear();
  return month <= 5 ? year - 2 : year - 1;
}

/** 対象年を省くと令和7年分の式 */
export function calculateAnnualEmploymentIncome(annualGrossIncome: number, year = 2025): number {
  const x = annualGrossIncome;
  // 最低保障額: 令和8・9年分は74万円（収入220万円まで）、令和10年分以後は69万円
  if (year >= 2028 && x < 2034000) return x - 690000;
  if (year >= 2026 && year <= 2027 && x < 2200000) return x - 740000;
  if (year <= 2025 && x < 1900000) return x - 650000;
  if (x < 3600000) return Math.floor(x / 4000) * 4000 * 0.7 - 80000;
  if (x < 6600000) return Math.floor(x / 4000) * 4000 * 0.8 - 440000;
  if (x < 8500000) return Math.floor(x / 4000) * 4000 * 0.9 - 1100000;
  return x - 1950000;
}

function calculateLifeInsuranceDeduction(
  premium: number,
  thresholds: { first: number; second: number; third: number }
): number {
  const { first, second, third } = thresholds;
  let deduction = premium;
  if (premium > first) deduction -= (premium - first) / 2;
  if (premium > second) deduction -= (premium - second) / 4;
  if (premium > third) deduction -= (premium - third) / 4;
  return Math.max(deduction, 0);
}

const LIFE_INSURANCE_THRESHOLDS_INCOME_TAX = { first: 20000, second: 40000, third: 80000 };
const LIFE_INSURANCE_THRESHOLDS_RESIDENT_TAX = { first: 12000, second: 32000, third: 56000 };

/** 合計所得金額の上限（以下）と基礎控除額。2,350万円までの区分で、超える分は年によらず共通 */
export function basicDeductionTiers(year: number): { max: number; amount: number }[] {
  if (year >= 2028) {
    return [
      { max: 1320000, amount: 990000 },
      { max: 23500000, amount: 620000 },
    ];
  }
  if (year >= 2026) {
    return [
      { max: 4890000, amount: 1040000 },
      { max: 6550000, amount: 670000 },
      { max: 23500000, amount: 620000 },
    ];
  }
  return [
    { max: 1320000, amount: 950000 },
    { max: 3360000, amount: 880000 },
    { max: 4890000, amount: 680000 },
    { max: 6550000, amount: 630000 },
    { max: 23500000, amount: 580000 },
  ];
}

/** 対象年を省くと令和7年分の表 */
export function calculateBasicDeductionForIncomeTax(employmentIncome: number, year = 2025): number {
  const x = employmentIncome;
  const tier = basicDeductionTiers(year).find((t) => x <= t.max);
  if (tier) return tier.amount;
  if (x <= 24000000) return 480000;
  if (x <= 24500000) return 320000;
  if (x <= 25000000) return 160000;
  return 0;
}

export function calculateBasicDeductionForResidentTax(employmentIncome: number): number {
  const x = employmentIncome;
  if (x <= 24000000) return 430000;
  if (x <= 24500000) return 290000;
  if (x <= 25000000) return 150000;
  return 0;
}

export function calculateIncomeTaxRate(taxableIncomeForIncomeTax: number): number {
  const x = taxableIncomeForIncomeTax;
  if (x <= 1950000) return 0.05;
  if (x <= 3300000) return 0.1;
  if (x <= 6950000) return 0.2;
  if (x <= 9000000) return 0.23;
  if (x <= 18000000) return 0.33;
  if (x <= 40000000) return 0.4;
  return 0.45;
}

export function calculateIncomeTaxAmount(taxableIncomeForIncomeTax: number): number {
  const x = taxableIncomeForIncomeTax;
  let tax = x * 0.05;
  if (x > 1950000) tax += (x - 1950000) * 0.05;
  if (x > 3300000) tax += (x - 3300000) * 0.1;
  if (x > 6950000) tax += (x - 6950000) * 0.03;
  if (x > 9000000) tax += (x - 9000000) * 0.1;
  if (x > 18000000) tax += (x - 18000000) * 0.07;
  if (x > 40000000) tax += (x - 40000000) * 0.05;
  return tax;
}

const RESIDENT_TAX_RATE_CITY = 0.06;
const RESIDENT_TAX_RATE_PREFECTURE = 0.04;
const ADJUSTMENT_DEDUCTION_CITY = 1500;
const ADJUSTMENT_DEDUCTION_PREFECTURE = 1000;
// 全国標準額。自治体独自の上乗せ課税（水源環境保全税等）がある場合は実際の金額と差異が出る
const PER_CAPITA_LEVY_CITY = 3000;
const PER_CAPITA_LEVY_PREFECTURE = 1000;
const FOREST_ENVIRONMENT_TAX = 1000;

// 資産管理.xlsx「税金計算」シートB列と同じ項目・並び順
export const RESIDENT_TAX_BREAKDOWN_FIELDS = [
  // 共通
  "annualGrossIncome",
  "employmentIncome",
  "socialInsuranceTotal",
  "furusatoNozeiEffective",
  // 所得税
  "lifeInsuranceGeneralDeductionIncomeTax",
  "lifeInsuranceCareMedicalDeductionIncomeTax",
  "lifeInsurancePensionDeductionIncomeTax",
  "lifeInsuranceForIncomeTax",
  "basicDeductionForIncomeTax",
  "furusatoDeductionForIncomeTax",
  "incomeDeductionTotalForIncomeTax",
  "taxableIncomeForIncomeTax",
  "incomeTaxRate",
  "incomeTaxAmount",
  "flatTaxReduction2024",
  "baseIncomeTaxAmount",
  "reconstructionSurtax",
  "incomeTaxAndSurtaxTotal",
  "incomeTaxWithheldTotal",
  "taxReturnPayment",
  // 住民税
  "lifeInsuranceGeneralDeductionResidentTax",
  "lifeInsuranceCareMedicalDeductionResidentTax",
  "lifeInsurancePensionDeductionResidentTax",
  "lifeInsuranceForResidentTax",
  "basicDeductionForResidentTax",
  "incomeDeductionTotalForResidentTax",
  "taxableIncomeForResidentTax",
  "residentTaxRateCity",
  "residentTaxRatePrefecture",
  "incomeLeviedCity",
  "incomeLeviedPrefecture",
  "totalIncomeLevied",
  "adjustmentDeductionCity",
  "adjustmentDeductionPrefecture",
  "adjustmentDeductionTotal",
  "incomeLeviedAfterAdjustment",
  "incomeLeviedAfterAdjustmentTimes02",
  "furusatoNozeiLimit",
  "donationBase",
  "donationCreditBasic",
  "donationCreditSpecial",
  "donationCreditCity",
  "donationCreditPrefecture",
  "taxCreditCity",
  "taxCreditPrefecture",
  "incomeLeviedCityFinal",
  "incomeLeviedPrefectureFinal",
  "perCapitaLevyCity",
  "perCapitaLevyPrefecture",
  "forestEnvironmentTax",
  "annualTotal",
  "elevenMonthAmount",
  "juneAmount",
] as const;

export type ResidentTaxBreakdownField = (typeof RESIDENT_TAX_BREAKDOWN_FIELDS)[number];

export type ResidentTaxOverrides = Partial<Record<ResidentTaxBreakdownField, number>>;

export type BreakdownValue = { auto: number; value: number };

export type AnnualResidentTaxBreakdown = Record<ResidentTaxBreakdownField, BreakdownValue>;

const LIFE_INSURANCE_TOTAL_CAP_INCOME_TAX = 120000;
const LIFE_INSURANCE_TOTAL_CAP_RESIDENT_TAX = 70000;

/** 地震保険料控除。所得税は支払額（上限5万円）、住民税はその半額（上限2.5万円） */
export function calculateEarthquakeDeduction(premium: number) {
  return {
    incomeTax: Math.min(Math.max(premium, 0), 50000),
    residentTax: Math.min(Math.ceil(Math.max(premium, 0) / 2), 25000),
  };
}

/** 医療費控除。支払額から10万円（所得が200万円未満なら所得の5%）を引く。上限200万円 */
export function calculateMedicalDeduction(paid: number, employmentIncome: number): number {
  const floor = Math.min(100000, Math.floor(Math.max(employmentIncome, 0) * 0.05));
  return Math.min(Math.max(paid - floor, 0), 2000000);
}

/**
 * ふるさと納税の特例控除の割合を決める税率。令和7年分からは所得税の税率区分ではなく、
 * 住民税の課税所得 − 人的控除の差（扶養なしは基礎控除の5万円） − (所得税の基礎控除 − 48万円) で区分を引く。
 */
function calculateDonationRate(taxableIncomeForResidentTax: number, basicDeductionForIncomeTax: number): number {
  const base = taxableIncomeForResidentTax - 50000 - Math.max(basicDeductionForIncomeTax - 480000, 0);
  return base < 0 ? 0 : calculateIncomeTaxRate(base);
}

/** 票・手入力の控除（`Deduction`）と、年末の確認で追加した控除を合わせた計算の入力 */
export function mergeDeductionInput(
  amounts: Partial<Record<DeductionType, number>>,
  additional: AdditionalDeductions
) {
  const sum = (key: "lifeInsuranceGeneral" | "lifeInsuranceCareMedical" | "lifeInsurancePension" | "earthquakeInsurance") =>
    (amounts[key] ?? 0) + (additional[key] ?? 0);
  return {
    lifeInsuranceGeneral: sum("lifeInsuranceGeneral"),
    lifeInsuranceCareMedical: sum("lifeInsuranceCareMedical"),
    lifeInsurancePension: sum("lifeInsurancePension"),
    earthquakeInsurance: sum("earthquakeInsurance"),
    medicalPaid: additional.medical ?? 0,
  };
}

export function calculateAnnualResidentTax(
  input: {
    /** 所得の年 */
    year: number;
    earthquakeInsurance?: number;
    medicalPaid?: number;
    annualGrossIncome: number;
    socialInsuranceTotal: number;
    lifeInsuranceGeneral: number;
    lifeInsuranceCareMedical: number;
    lifeInsurancePension: number;
    furusatoNozei: number;
    incomeTaxWithheldTotal: number;
  },
  overrides: ResidentTaxOverrides = {}
): AnnualResidentTaxBreakdown {
  function resolve(field: ResidentTaxBreakdownField, auto: number): BreakdownValue {
    const override = overrides[field];
    const value = typeof override === "number" && !Number.isNaN(override) ? override : auto;
    return { auto, value };
  }

  // --- 共通 ---
  const annualGrossIncome = resolve("annualGrossIncome", input.annualGrossIncome);
  const employmentIncome = resolve(
    "employmentIncome",
    calculateAnnualEmploymentIncome(annualGrossIncome.value, input.year)
  );
  const socialInsuranceTotal = resolve("socialInsuranceTotal", input.socialInsuranceTotal);
  const furusatoNozeiEffective = resolve("furusatoNozeiEffective", input.furusatoNozei);

  // --- 所得税 ---
  const lifeInsuranceGeneralDeductionIncomeTax = resolve(
    "lifeInsuranceGeneralDeductionIncomeTax",
    calculateLifeInsuranceDeduction(input.lifeInsuranceGeneral, LIFE_INSURANCE_THRESHOLDS_INCOME_TAX)
  );
  const lifeInsuranceCareMedicalDeductionIncomeTax = resolve(
    "lifeInsuranceCareMedicalDeductionIncomeTax",
    calculateLifeInsuranceDeduction(input.lifeInsuranceCareMedical, LIFE_INSURANCE_THRESHOLDS_INCOME_TAX)
  );
  const lifeInsurancePensionDeductionIncomeTax = resolve(
    "lifeInsurancePensionDeductionIncomeTax",
    calculateLifeInsuranceDeduction(input.lifeInsurancePension, LIFE_INSURANCE_THRESHOLDS_INCOME_TAX)
  );
  const lifeInsuranceForIncomeTax = resolve(
    "lifeInsuranceForIncomeTax",
    Math.min(
      lifeInsuranceGeneralDeductionIncomeTax.value +
        lifeInsuranceCareMedicalDeductionIncomeTax.value +
        lifeInsurancePensionDeductionIncomeTax.value,
      LIFE_INSURANCE_TOTAL_CAP_INCOME_TAX
    )
  );
  const basicDeductionForIncomeTax = resolve(
    "basicDeductionForIncomeTax",
    calculateBasicDeductionForIncomeTax(employmentIncome.value, input.year)
  );
  const furusatoDeductionForIncomeTax = resolve(
    "furusatoDeductionForIncomeTax",
    Math.max(furusatoNozeiEffective.value - 2000, 0)
  );
  // 地震保険料・医療費の控除は、項目を増やすと確定済みの年が未確定に戻るため、所得控除合計へ含める
  const earthquake = calculateEarthquakeDeduction(input.earthquakeInsurance ?? 0);
  const medicalDeduction = calculateMedicalDeduction(input.medicalPaid ?? 0, employmentIncome.value);
  const incomeDeductionTotalForIncomeTax = resolve(
    "incomeDeductionTotalForIncomeTax",
    socialInsuranceTotal.value +
      lifeInsuranceForIncomeTax.value +
      basicDeductionForIncomeTax.value +
      furusatoDeductionForIncomeTax.value +
      earthquake.incomeTax +
      medicalDeduction
  );
  const taxableIncomeForIncomeTax = resolve(
    "taxableIncomeForIncomeTax",
    Math.floor(
      Math.max(employmentIncome.value - incomeDeductionTotalForIncomeTax.value, 0) / 1000
    ) * 1000
  );
  const incomeTaxRate = resolve(
    "incomeTaxRate",
    calculateIncomeTaxRate(taxableIncomeForIncomeTax.value)
  );
  const incomeTaxAmount = resolve(
    "incomeTaxAmount",
    calculateIncomeTaxAmount(taxableIncomeForIncomeTax.value)
  );
  // 令和6年分のみ実施された一時的な制度のため、既定値は0円（対象年度のみ上書きで入力する）
  const flatTaxReduction2024 = resolve("flatTaxReduction2024", 0);
  const baseIncomeTaxAmount = resolve(
    "baseIncomeTaxAmount",
    incomeTaxAmount.value - flatTaxReduction2024.value
  );
  const reconstructionSurtax = resolve(
    "reconstructionSurtax",
    Math.floor(baseIncomeTaxAmount.value * 0.021)
  );
  const incomeTaxAndSurtaxTotal = resolve(
    "incomeTaxAndSurtaxTotal",
    baseIncomeTaxAmount.value + reconstructionSurtax.value
  );
  const incomeTaxWithheldTotal = resolve("incomeTaxWithheldTotal", input.incomeTaxWithheldTotal);
  const taxReturnPayment = resolve(
    "taxReturnPayment",
    incomeTaxAndSurtaxTotal.value - incomeTaxWithheldTotal.value
  );

  // --- 住民税 ---
  const lifeInsuranceGeneralDeductionResidentTax = resolve(
    "lifeInsuranceGeneralDeductionResidentTax",
    calculateLifeInsuranceDeduction(input.lifeInsuranceGeneral, LIFE_INSURANCE_THRESHOLDS_RESIDENT_TAX)
  );
  const lifeInsuranceCareMedicalDeductionResidentTax = resolve(
    "lifeInsuranceCareMedicalDeductionResidentTax",
    calculateLifeInsuranceDeduction(input.lifeInsuranceCareMedical, LIFE_INSURANCE_THRESHOLDS_RESIDENT_TAX)
  );
  const lifeInsurancePensionDeductionResidentTax = resolve(
    "lifeInsurancePensionDeductionResidentTax",
    calculateLifeInsuranceDeduction(input.lifeInsurancePension, LIFE_INSURANCE_THRESHOLDS_RESIDENT_TAX)
  );
  const lifeInsuranceForResidentTax = resolve(
    "lifeInsuranceForResidentTax",
    Math.min(
      lifeInsuranceGeneralDeductionResidentTax.value +
        lifeInsuranceCareMedicalDeductionResidentTax.value +
        lifeInsurancePensionDeductionResidentTax.value,
      LIFE_INSURANCE_TOTAL_CAP_RESIDENT_TAX
    )
  );
  const basicDeductionForResidentTax = resolve(
    "basicDeductionForResidentTax",
    calculateBasicDeductionForResidentTax(employmentIncome.value)
  );
  const incomeDeductionTotalForResidentTax = resolve(
    "incomeDeductionTotalForResidentTax",
    socialInsuranceTotal.value +
      lifeInsuranceForResidentTax.value +
      basicDeductionForResidentTax.value +
      earthquake.residentTax +
      medicalDeduction
  );
  const taxableIncomeForResidentTax = resolve(
    "taxableIncomeForResidentTax",
    Math.floor(
      Math.max(employmentIncome.value - incomeDeductionTotalForResidentTax.value, 0) / 1000
    ) * 1000
  );
  const residentTaxRateCity = resolve("residentTaxRateCity", RESIDENT_TAX_RATE_CITY);
  const residentTaxRatePrefecture = resolve("residentTaxRatePrefecture", RESIDENT_TAX_RATE_PREFECTURE);

  const incomeLeviedCity = resolve(
    "incomeLeviedCity",
    taxableIncomeForResidentTax.value * residentTaxRateCity.value
  );
  const incomeLeviedPrefecture = resolve(
    "incomeLeviedPrefecture",
    taxableIncomeForResidentTax.value * residentTaxRatePrefecture.value
  );
  const totalIncomeLevied = resolve(
    "totalIncomeLevied",
    incomeLeviedCity.value + incomeLeviedPrefecture.value
  );
  const adjustmentDeductionCity = resolve("adjustmentDeductionCity", ADJUSTMENT_DEDUCTION_CITY);
  const adjustmentDeductionPrefecture = resolve(
    "adjustmentDeductionPrefecture",
    ADJUSTMENT_DEDUCTION_PREFECTURE
  );
  const adjustmentDeductionTotal = resolve(
    "adjustmentDeductionTotal",
    adjustmentDeductionCity.value + adjustmentDeductionPrefecture.value
  );
  const incomeLeviedAfterAdjustment = resolve(
    "incomeLeviedAfterAdjustment",
    totalIncomeLevied.value - adjustmentDeductionTotal.value
  );
  const incomeLeviedAfterAdjustmentTimes02 = resolve(
    "incomeLeviedAfterAdjustmentTimes02",
    incomeLeviedAfterAdjustment.value * 0.2
  );
  const donationRate =
    input.year >= 2025
      ? calculateDonationRate(taxableIncomeForResidentTax.value, basicDeductionForIncomeTax.value)
      : incomeTaxRate.value;
  const furusatoNozeiLimit = resolve(
    "furusatoNozeiLimit",
    Math.round(
      incomeLeviedAfterAdjustmentTimes02.value / (1 - 0.1 - donationRate * 1.021) + 2000
    )
  );

  const donationBase = resolve("donationBase", Math.max(furusatoNozeiEffective.value - 2000, 0));
  const donationCreditBasic = resolve("donationCreditBasic", donationBase.value * 0.1);
  const donationCreditSpecial = resolve(
    "donationCreditSpecial",
    Math.min(
      incomeLeviedAfterAdjustmentTimes02.value,
      donationBase.value * (1 - 0.1 - donationRate * 1.021)
    )
  );
  const donationCreditTotal = donationCreditBasic.value + donationCreditSpecial.value;
  const residentTaxRateTotal = residentTaxRateCity.value + residentTaxRatePrefecture.value;
  const donationCreditCity = resolve(
    "donationCreditCity",
    Math.ceil(donationCreditTotal * (residentTaxRateCity.value / residentTaxRateTotal))
  );
  const donationCreditPrefecture = resolve(
    "donationCreditPrefecture",
    Math.ceil(donationCreditTotal * (residentTaxRatePrefecture.value / residentTaxRateTotal))
  );

  const taxCreditCity = resolve(
    "taxCreditCity",
    adjustmentDeductionCity.value + donationCreditCity.value
  );
  const taxCreditPrefecture = resolve(
    "taxCreditPrefecture",
    adjustmentDeductionPrefecture.value + donationCreditPrefecture.value
  );

  const incomeLeviedCityFinal = resolve(
    "incomeLeviedCityFinal",
    Math.max(Math.floor((incomeLeviedCity.value - taxCreditCity.value) / 100) * 100, 0)
  );
  const incomeLeviedPrefectureFinal = resolve(
    "incomeLeviedPrefectureFinal",
    Math.max(Math.floor((incomeLeviedPrefecture.value - taxCreditPrefecture.value) / 100) * 100, 0)
  );

  const perCapitaLevyCity = resolve("perCapitaLevyCity", PER_CAPITA_LEVY_CITY);
  const perCapitaLevyPrefecture = resolve("perCapitaLevyPrefecture", PER_CAPITA_LEVY_PREFECTURE);
  const forestEnvironmentTax = resolve("forestEnvironmentTax", FOREST_ENVIRONMENT_TAX);

  const annualTotal = resolve(
    "annualTotal",
    incomeLeviedCityFinal.value +
      incomeLeviedPrefectureFinal.value +
      perCapitaLevyCity.value +
      perCapitaLevyPrefecture.value +
      forestEnvironmentTax.value
  );

  const elevenMonthAmount = resolve(
    "elevenMonthAmount",
    Math.floor(annualTotal.value / 12 / 100) * 100
  );
  const juneAmount = resolve("juneAmount", annualTotal.value - elevenMonthAmount.value * 11);

  return {
    annualGrossIncome,
    employmentIncome,
    socialInsuranceTotal,
    furusatoNozeiEffective,
    lifeInsuranceGeneralDeductionIncomeTax,
    lifeInsuranceCareMedicalDeductionIncomeTax,
    lifeInsurancePensionDeductionIncomeTax,
    lifeInsuranceForIncomeTax,
    basicDeductionForIncomeTax,
    furusatoDeductionForIncomeTax,
    incomeDeductionTotalForIncomeTax,
    taxableIncomeForIncomeTax,
    incomeTaxRate,
    incomeTaxAmount,
    flatTaxReduction2024,
    baseIncomeTaxAmount,
    reconstructionSurtax,
    incomeTaxAndSurtaxTotal,
    incomeTaxWithheldTotal,
    taxReturnPayment,
    lifeInsuranceGeneralDeductionResidentTax,
    lifeInsuranceCareMedicalDeductionResidentTax,
    lifeInsurancePensionDeductionResidentTax,
    lifeInsuranceForResidentTax,
    basicDeductionForResidentTax,
    incomeDeductionTotalForResidentTax,
    taxableIncomeForResidentTax,
    residentTaxRateCity,
    residentTaxRatePrefecture,
    incomeLeviedCity,
    incomeLeviedPrefecture,
    totalIncomeLevied,
    adjustmentDeductionCity,
    adjustmentDeductionPrefecture,
    adjustmentDeductionTotal,
    incomeLeviedAfterAdjustment,
    incomeLeviedAfterAdjustmentTimes02,
    furusatoNozeiLimit,
    donationBase,
    donationCreditBasic,
    donationCreditSpecial,
    donationCreditCity,
    donationCreditPrefecture,
    taxCreditCity,
    taxCreditPrefecture,
    incomeLeviedCityFinal,
    incomeLeviedPrefectureFinal,
    perCapitaLevyCity,
    perCapitaLevyPrefecture,
    forestEnvironmentTax,
    annualTotal,
    elevenMonthAmount,
    juneAmount,
  };
}
