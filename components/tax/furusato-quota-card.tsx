"use client";

import type { FurusatoNozeiIncomeProjection } from "@/lib/tax/aggregate";
import type { Quota } from "@/lib/tax/quota";
import { AmountInput } from "@/components/payroll/amount-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

// 現行の計算が対応していない控除。該当があると実際の上限額は下がるため、
// 上限額を確定値として扱わないことを画面上で明示する。
const UNSUPPORTED_DEDUCTIONS = ["医療費控除", "住宅ローン控除", "扶養控除・配偶者控除"];

function formatYen(value: number): string {
  return `${Math.round(value).toLocaleString()} 円`;
}

function formatSignedYen(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) return "±0 円";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toLocaleString()} 円`;
}

function formatMonths(months: number[]): string {
  return months.map((month) => `${month}月`).join("・");
}

function DiffValue({ value }: { value: number }) {
  const rounded = Math.round(value);
  return (
    <span
      className={cn(
        "font-semibold tabular-nums",
        rounded > 0 && "text-primary",
        rounded < 0 && "text-destructive"
      )}
    >
      {formatSignedYen(rounded)}
    </span>
  );
}

/** ふるさと納税の上限の試算と、見積もりの前提。残り枠そのものは結果（`TaxSummaryCard`）とふるさと納税タブに出す */
export function FurusatoLimitSimulator({
  year,
  projection,
  quota,
  isLimitOverridden,
  isEdited,
  grossIncome,
  socialInsuranceTotal,
  onGrossIncomeChange,
  onSocialInsuranceTotalChange,
}: {
  year: number;
  projection: FurusatoNozeiIncomeProjection;
  /** 試算欄の値を反映した枠 */
  quota: Quota;
  /** 上限額を手入力で固定している */
  isLimitOverridden: boolean;
  isEdited: boolean;
  // 試算欄の値。相談用スナップショットとも共有するため、状態は呼び出し元（TaxYearSection）が持つ
  grossIncome: number | undefined;
  socialInsuranceTotal: number | undefined;
  onGrossIncomeChange: (value: number | undefined) => void;
  onSocialInsuranceTotalChange: (value: number | undefined) => void;
}) {
  const {
    limit,
    baseLimit,
    remaining,
    baseRemaining,
    excess,
    baseGrossIncome,
    baseSocialInsuranceTotal,
    isWithholdingConfirmed,
  } = quota;
  const hasProjectedValues =
    projection.projectedSalaryMonthCount > 0 || projection.projectedBonusMonths.length > 0;
  // 年収が無いと上限額は意味を持たない（寄付があると「超過」に見える）
  const isUnavailable = !isLimitOverridden && (grossIncome ?? 0) === 0;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">年収と社会保険料を変えて上限額を試せます。保存はされません。</p>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`quota-gross-${year}`} className="text-xs text-muted-foreground">
            見込み年収（給与・賞与の合計）
          </Label>
          <AmountInput id={`quota-gross-${year}`} value={grossIncome} onChange={onGrossIncomeChange} />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`quota-insurance-${year}`} className="text-xs text-muted-foreground">
            見込み社会保険料（健康保険・厚生年金・雇用保険）
          </Label>
          <AmountInput
            id={`quota-insurance-${year}`}
            value={socialInsuranceTotal}
            onChange={onSocialInsuranceTotalChange}
          />
        </div>
      </div>
      {isEdited ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md bg-muted px-3 py-2 text-xs">
          <span className="text-muted-foreground">初期値からの差分</span>
          <span>
            年収 <DiffValue value={(grossIncome ?? 0) - baseGrossIncome} />
          </span>
          <span>
            社会保険料 <DiffValue value={(socialInsuranceTotal ?? 0) - baseSocialInsuranceTotal} />
          </span>
          <span>
            上限額 <DiffValue value={limit - baseLimit} />
            <span className="text-muted-foreground tabular-nums">
              {` (${Math.round(baseLimit).toLocaleString()} → ${Math.round(limit).toLocaleString()} 円)`}
            </span>
          </span>
          <span>
            追加可能額 <DiffValue value={remaining - baseRemaining} />
          </span>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={() => {
              onGrossIncomeChange(baseGrossIncome || undefined);
              onSocialInsuranceTotalChange(baseSocialInsuranceTotal || undefined);
            }}
          >
            初期値に戻す
          </Button>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          金額を書き換えると、初期値との差分と上限額・追加可能額への影響を表示します。
          {isLimitOverridden &&
            "（この年は上限額を手入力で固定しているため、試算しても上限額は変わりません）"}
        </p>
      )}

      <dl className="flex flex-wrap gap-x-8 gap-y-2" aria-live="polite">
        <div>
          <dt className="text-xs text-muted-foreground">上限額</dt>
          <dd className="text-lg font-bold tabular-nums">{isUnavailable ? "—" : formatYen(limit)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{excess > 0 ? "上限の超過分" : "追加可能額"}</dt>
          <dd className={cn("text-lg font-bold tabular-nums", excess > 0 && !isUnavailable && "text-destructive")}>
            {isUnavailable ? "—" : formatYen(excess > 0 ? excess : remaining)}
          </dd>
        </div>
      </dl>

      <div className="border-t pt-3">
        <h3 className="text-xs font-semibold">見積もりの前提</h3>
        <dl className="divide-y divide-dashed text-xs">
          <div className="flex flex-col gap-1 py-2 sm:flex-row sm:gap-3">
            <dt className="shrink-0 font-semibold text-muted-foreground sm:w-28">給与</dt>
            <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                実績 <span className="font-semibold tabular-nums">{projection.registeredSalaryMonths.length}</span>
                か月
                {projection.projectedSalaryMonthCount > 0 && (
                  <>
                    {" ＋ 見込み "}
                    <span className="font-semibold tabular-nums">
                      {projection.projectedSalaryMonthCount}
                    </span>
                    か月
                  </>
                )}
              </span>
              {projection.missingSalaryMonths.length > 0 && (
                <span className="text-amber-700 dark:text-amber-400">
                  未登録: {formatMonths(projection.missingSalaryMonths)}
                </span>
              )}
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-2 sm:flex-row sm:gap-3">
            <dt className="shrink-0 font-semibold text-muted-foreground sm:w-28">賞与</dt>
            <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                実績 <span className="font-semibold tabular-nums">{projection.registeredBonusMonths.length}</span>
                回
                {projection.registeredBonusMonths.length > 0 &&
                  `（${formatMonths(projection.registeredBonusMonths)}）`}
              </span>
              {projection.projectedBonusMonths.length > 0 && (
                <span className="text-amber-700 dark:text-amber-400">
                  {formatMonths(projection.projectedBonusMonths)}は前年実績{" "}
                  {Math.round(projection.projectedBonusTotal).toLocaleString()} 円で仮置き
                </span>
              )}
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-2 sm:flex-row sm:gap-3">
            <dt className="shrink-0 font-semibold text-muted-foreground sm:w-28">年収・社会保険料</dt>
            <dd className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
              <span>年収 {formatYen(baseGrossIncome)}</span>
              <span>社会保険料 {formatYen(baseSocialInsuranceTotal)}</span>
              <span className="text-muted-foreground">
                {isWithholdingConfirmed
                  ? "（源泉徴収票の値を反映済み）"
                  : hasProjectedValues
                    ? `（うち見込み分 年収 ${Math.round(
                        projection.estimatedGrossIncome - projection.actualGrossIncome
                      ).toLocaleString()} 円 / 社会保険料 ${Math.round(
                        projection.estimatedSocialInsuranceTotal - projection.actualSocialInsuranceTotal
                      ).toLocaleString()} 円）`
                    : "（登録済みの実績のみ。見込み値は含みません）"}
              </span>
            </dd>
          </div>
          <div className="flex flex-col gap-1 py-2 sm:flex-row sm:gap-3">
            <dt className="shrink-0 font-semibold text-muted-foreground sm:w-28">未対応の控除</dt>
            <dd className="space-y-1">
              <div className="flex flex-wrap gap-1">
                {UNSUPPORTED_DEDUCTIONS.map((name) => (
                  <span
                    key={name}
                    className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400"
                  >
                    {name}
                  </span>
                ))}
              </div>
              <p className="text-muted-foreground">
                該当がある年は実際の上限額が下がります。この画面の上限額は確定値として扱わないでください。
              </p>
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
