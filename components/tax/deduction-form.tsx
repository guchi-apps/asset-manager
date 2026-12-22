"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";

import { saveDeductions } from "@/app/actions/tax";
import { AmountInput } from "@/components/payroll/amount-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { DonationSummary } from "@/lib/tax/donation";
import {
  ADDITIONAL_DEDUCTION_KEYS,
  ADDITIONAL_DEDUCTION_LABELS,
  DEDUCTION_TYPES,
  type AdditionalDeductions,
  type DeductionType,
} from "@/lib/tax/types";

const PREMIUM_ROWS: { key: DeductionType; label: string }[] = [
  { key: "lifeInsuranceGeneral", label: "一般生命保険料（年間支払額）" },
  { key: "lifeInsuranceCareMedical", label: "介護医療保険料（年間支払額）" },
  { key: "lifeInsurancePension", label: "個人年金保険料（年間支払額）" },
  { key: "earthquakeInsurance", label: "地震保険料（年間支払額）" },
];

/** 年次控除の入力。未保存の値は、折りたたんでも消えないよう呼び出し元が持つ */
export function DeductionForm({
  year,
  amounts,
  additional,
  onAmountChange,
  hasUnsaved,
  donationSummary,
}: {
  year: number;
  amounts: Partial<Record<DeductionType, number>>;
  additional: AdditionalDeductions;
  onAmountChange: (key: DeductionType, value: number | undefined) => void;
  hasUnsaved: boolean;
  donationSummary: DonationSummary;
}) {
  const router = useRouter();
  const [isSaving, startSave] = useTransition();
  // 寄付明細が正本。`furusatoNozei` は明細に載せていない調整額だけを意味する
  const adjustment = amounts.furusatoNozei ?? 0;

  function handleSave() {
    startSave(async () => {
      const result = await saveDeductions({
        year,
        amounts: Object.fromEntries(DEDUCTION_TYPES.map((key) => [key, amounts[key] ?? 0])),
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("控除を保存しました");
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      {ADDITIONAL_DEDUCTION_KEYS.some((key) => additional[key]) && (
        <div className="space-y-1 rounded-md border border-dashed bg-muted px-3 py-2 text-xs">
          <p className="font-semibold">年末の確認で追加した控除（下の金額に足して計算）</p>
          {ADDITIONAL_DEDUCTION_KEYS.filter((key) => additional[key]).map((key) => (
            <p key={key} className="flex flex-wrap justify-between gap-x-2">
              <span>{ADDITIONAL_DEDUCTION_LABELS[key]}</span>
              <span className="tabular-nums">{additional[key]!.toLocaleString()} 円</span>
            </p>
          ))}
        </div>
      )}
      {PREMIUM_ROWS.map(({ key, label }) => (
        <div key={key} className="space-y-1.5">
          <Label htmlFor={`${key}-${year}`}>{label}</Label>
          <AmountInput
            id={`${key}-${year}`}
            value={amounts[key]}
            onChange={(value) => onAmountChange(key, value)}
          />
        </div>
      ))}

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t pt-3 text-sm">
        <span>
          ふるさと納税{" "}
          <Link href={`/furusato?year=${year}`} className="text-xs text-primary underline underline-offset-2">
            寄付明細 {donationSummary.donationCount}件
          </Link>
        </span>
        <span className="font-semibold tabular-nums">{donationSummary.total.toLocaleString()}円</span>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`furusatoNozei-${year}`}>寄付明細に載せていない金額</Label>
        <AmountInput
          id={`furusatoNozei-${year}`}
          value={amounts.furusatoNozei}
          onChange={(value) => onAmountChange("furusatoNozei", value)}
        />
        <p className="text-xs text-muted-foreground">すべて明細に登録している年は0にしてください。</p>
      </div>

      {donationSummary.total > 0 && adjustment > 0 && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-destructive">二重計上になっていないか確認してください</p>
            <p className="text-xs">
              寄付明細の合計 {donationSummary.total.toLocaleString()}円に、{adjustment.toLocaleString()}
              円を足して計算しています。明細に載せた寄付が含まれている場合は差し引いてください。
            </p>
          </div>
        </div>
      )}

      <Button type="button" onClick={handleSave} disabled={isSaving || !hasUnsaved}>
        控除を保存する
      </Button>
    </div>
  );
}
