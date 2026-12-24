"use client";

import Link from "next/link";

import type { AnnualResidentTaxBreakdown } from "@/lib/tax/annual-tax";
import type { TaxYearData } from "@/lib/tax/data";
import { estimateFiling } from "@/lib/tax/estimate";
import type { Quota } from "@/lib/tax/quota";
import { UncoveredNotice } from "@/components/tax/uncovered-notice";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString();
}

function Figure({
  label,
  value,
  unit,
  note,
  isAlert = false,
}: {
  label: string;
  /** null は「計算できない」 */
  value: number | null;
  unit: string;
  note: React.ReactNode;
  isAlert?: boolean;
}) {
  return (
    <div className="min-w-0 border-t py-3 first:border-t-0 md:border-t-0 md:border-l md:px-4 md:py-0 md:first:border-l-0 md:first:pl-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <p className={cn("text-2xl font-bold tabular-nums", isAlert && "text-destructive")}>
          {value === null ? "—" : formatNumber(value)}
          {value !== null && <span className="ml-1 text-sm font-medium">{unit}</span>}
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">{note}</p>
      </dd>
    </div>
  );
}

function AssumptionsPopover() {
  return (
    <Popover>
      <PopoverTrigger className="text-primary underline underline-offset-2">計算の前提</PopoverTrigger>
      <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed">
        <p>扶養親族なしとして計算しています（配偶者控除・扶養控除は非対応）。</p>
        <p>
          反映する所得控除は、給与所得控除、社会保険料控除、生命保険料控除（一般、介護医療、個人年金）、地震保険料控除、医療費控除、基礎控除、ふるさと納税（寄附金控除）だけです。住宅ローン控除などは反映しません。
        </p>
        <p>住民税の均等割・森林環境税は全国標準額です。自治体独自の上乗せには対応していません。</p>
      </PopoverContent>
    </Popover>
  );
}

/** 税務確認の先頭に出す結果。ふるさと納税の枠は、試算欄の値ではなく初期値（実績＋見込み、または源泉徴収票）で出す */
export function TaxSummaryCard({
  data,
  amounts,
  breakdown,
  quota,
  uncovered,
}: {
  data: TaxYearData;
  /** 未保存の入力を含む控除。住民税・残り枠と同じ基準で還付・納付の額を出す */
  amounts: TaxYearData["amounts"];
  breakdown: AnnualResidentTaxBreakdown;
  quota: Quota;
  /** 年末の確認で記録された、計算に入らない控除 */
  uncovered: string[];
}) {
  const { year, overrides, isLocked, projection } = data;
  // 均等割は収入が無くても加算されるため、年収が0円の年は税額を出さない
  const isTaxUnavailable = !isLocked && breakdown.annualGrossIncome.value === 0;
  const isQuotaUnavailable = overrides.furusatoNozeiLimit === undefined && quota.baseGrossIncome === 0;

  // 源泉徴収票の値がそろい、計算に入らない控除が無い年だけ出す（実際には無い納付を見せないため）
  const filing = estimateFiling({ ...data, amounts });
  const excess = Math.max(quota.donated - quota.baseLimit, 0);
  const salaryMonths = projection.registeredSalaryMonths.length;
  const usesRegisteredIncome = overrides.annualGrossIncome === undefined;
  const isPartialYear = !isTaxUnavailable && usesRegisteredIncome && salaryMonths < 12;

  const isUnavailable = isTaxUnavailable && isQuotaUnavailable;
  const status = isLocked
    ? { label: "確定済み", className: "border-primary/40 text-primary" }
    : quota.isWithholdingConfirmed
      ? { label: "源泉徴収票を反映済み", className: "border-primary/40 text-primary" }
      : isUnavailable
        ? { label: "記録なし", className: "text-muted-foreground" }
        : { label: "見込み", className: "border-amber-500/40 text-amber-700 dark:text-amber-400" };

  return (
    <section className="space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{year}年の税金</h2>
        <Badge variant="outline" className={status.className}>
          {status.label}
        </Badge>
      </div>

      {isUnavailable ? (
        <p className="text-sm text-muted-foreground">
          この年の給与・賞与の記録が無いため計算できません。給与を登録するか、源泉徴収票の金額を入力してください。
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-1 md:grid-cols-3">
            <Figure
              label="所得税（年末調整・確定申告）"
              value={filing.kind === "unavailable" ? null : filing.amount}
              unit={filing.kind === "refund" ? "円 還付" : filing.kind === "payment" ? "円 納付" : "円"}
              note={
                filing.kind === "unavailable"
                  ? filing.reason
                  : `ふるさと納税の寄付も申告した場合の目安。税額${formatNumber(breakdown.incomeTaxAndSurtaxTotal.value)}円、源泉徴収 ${formatNumber(breakdown.incomeTaxWithheldTotal.value)}円`
              }
            />
            <Figure
              label={`住民税（${year + 1}年6月から）`}
              value={isTaxUnavailable ? null : breakdown.annualTotal.value}
              unit="円/年"
              note={
                isTaxUnavailable
                  ? "給与・賞与の記録がありません"
                  : `月 ${formatNumber(breakdown.elevenMonthAmount.value)}円（6月は ${formatNumber(breakdown.juneAmount.value)}円）`
              }
            />
            <Figure
              label={excess > 0 && !isQuotaUnavailable ? "ふるさと納税の上限超過" : "ふるさと納税の残り枠"}
              value={isQuotaUnavailable ? null : excess > 0 ? excess : quota.baseRemaining}
              unit="円"
              isAlert={excess > 0 && !isQuotaUnavailable}
              note={
                <>
                  寄付済 {formatNumber(quota.donated)}円
                  {!isQuotaUnavailable && <span className="ml-2">上限 {formatNumber(quota.baseLimit)}円</span>}{" "}
                  <Link
                    href={`/furusato?year=${year}`}
                    className="whitespace-nowrap text-primary underline underline-offset-2"
                  >
                    寄付を見る
                  </Link>
                </>
              }
            />
          </dl>

          {isPartialYear && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              住民税は、登録済みの給与{salaryMonths}か月分までの計算です。1年分がそろうまでは、実際より小さく出ます。
            </p>
          )}
          <UncoveredNotice labels={uncovered} />
        </>
      )}

      <p className="text-xs text-muted-foreground">
        {isLocked
          ? "確定した金額で固定しています。"
          : !usesRegisteredIncome
            ? "源泉徴収票または手入力の年収から計算した概算です。"
            : !isUnavailable &&
              `登録済みの給与${salaryMonths}か月と賞与${data.aggregate.bonusCount}回から計算した概算です。`}{" "}
        <AssumptionsPopover />
      </p>
    </section>
  );
}
