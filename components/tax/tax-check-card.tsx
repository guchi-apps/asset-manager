"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MessageCircle, Trash2 } from "lucide-react";

import { lockYear, unlockYear } from "@/app/actions/tax";
import { deleteTaxCheckRecord } from "@/app/actions/tax-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RESIDENT_TAX_BREAKDOWN_FIELDS, type AnnualResidentTaxBreakdown } from "@/lib/tax/annual-tax";
import { CHECK_TOPICS, CHECK_TOPIC_LABELS, type CheckTopic } from "@/lib/tax/check";
import type { TaxYearData } from "@/lib/tax/data";
import { ADDITIONAL_DEDUCTION_LABELS } from "@/lib/tax/types";
import { TaxCheckChat } from "./tax-check-chat";

const EMPTY_HINTS: Record<CheckTopic, string> = {
  withholding: "写真かPDFを読み込んで反映します",
  household: "結婚・出産・扶養・転居・転職など",
  other: "医療費・住宅ローン・副収入など",
};

export function TaxCheckCard({
  data,
  breakdown,
  hasUnsavedDeductions,
  onManualInput,
}: {
  data: TaxYearData;
  breakdown: AnnualResidentTaxBreakdown;
  /** 控除の入力に未保存の値がある。確定する金額と保存済みの控除がずれるため、確定を止める */
  hasUnsavedDeductions: boolean;
  /** 源泉徴収票の金額を手で入力する欄を開く */
  onManualInput: () => void;
}) {
  const { year, checkItems, overrides, isLocked, donationSummary } = data;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isDeleting, startDelete] = useTransition();
  const [isLocking, startLock] = useTransition();

  const missingWithholding = (
    [
      ["支払金額", overrides.annualGrossIncome],
      ["社会保険料", overrides.socialInsuranceTotal],
      ["源泉徴収税額", overrides.incomeTaxWithheldTotal],
    ] as const
  ).flatMap(([label, value]) => (value === undefined ? [label] : []));
  const isWithholdingReflected = missingWithholding.length === 0;

  const topics = CHECK_TOPICS.map((topic) => {
    const items = checkItems.filter((item) => item.topic === topic);
    const done = topic === "withholding" ? isWithholdingReflected : items.length > 0;
    let badge = done ? (topic === "withholding" ? "反映済み" : "記録済み") : "未確認";
    let note: string | null = null;
    if (topic === "withholding") {
      // 票の一部しか読めなかった、または手入力の途中
      if (!done && (items.length > 0 || missingWithholding.length < 3)) {
        badge = "一部反映";
        note = `未反映: ${missingWithholding.join("、")}`;
      }
      // 手で入力した場合と、記録だけを消した場合（反映した金額は残る）
      if (done && items.length === 0) {
        note = isLocked
          ? "確定した金額に含まれています"
          : "入力した金額で計算しています。戻すには、内訳の「手入力」の行を自動計算に戻してください。";
      }
    }
    return { topic, items, done, badge, note };
  });
  const doneCount = topics.filter((t) => t.done).length + (isLocked ? 1 : 0);
  const totalCount = topics.length + 1;

  function remove(id: string) {
    startDelete(async () => {
      const result = await deleteTaxCheckRecord(id);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      router.refresh();
    });
  }

  function toggleLock() {
    startLock(async () => {
      const result = isLocked
        ? await unlockYear(year)
        : await lockYear({
            year,
            values: Object.fromEntries(
              RESIDENT_TAX_BREAKDOWN_FIELDS.map((field) => [field, breakdown[field].value])
            ),
          });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(isLocked ? "確定を解除しました" : "この年の計算結果を確定しました");
      router.refresh();
    });
  }

  return (
    <section className="min-w-0 space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">年末にやること</h2>
        <Badge
          variant="outline"
          className={cn(
            doneCount < totalCount
              ? "border-amber-500/40 text-amber-700 dark:text-amber-400"
              : "border-primary/40 text-primary"
          )}
        >
          {doneCount} / {totalCount} 済み
        </Badge>
      </div>

      <ul className="divide-y">
        {topics.map(({ topic, items, done, badge, note }) => (
          <li key={topic} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm">{CHECK_TOPIC_LABELS[topic]}</p>
              {items.length === 0 ? (
                <p className="text-xs text-muted-foreground">{note ?? EMPTY_HINTS[topic]}</p>
              ) : (
                items.map((item) => (
                  <div key={item.id} className="flex items-start justify-between gap-2">
                    <div className="min-w-0 break-words text-xs text-muted-foreground">
                      <p>{item.summary}</p>
                      {item.deduction && (
                        <p className="font-medium text-foreground tabular-nums">
                          計算に追加: {ADDITIONAL_DEDUCTION_LABELS[item.deduction.key]}{" "}
                          {item.deduction.amount.toLocaleString("ja-JP")}円
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`記録を削除: ${item.summary}`}
                      className="shrink-0 p-1 text-muted-foreground hover:text-destructive disabled:opacity-50"
                      disabled={isDeleting}
                      onClick={() => remove(item.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))
              )}
              {items.length > 0 && note && <p className="text-xs text-amber-700 dark:text-amber-400">{note}</p>}
              {topic === "withholding" && !isLocked && (
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onManualInput}>
                  手で入力する
                </Button>
              )}
            </div>
            <Badge variant="outline" className={cn("shrink-0", done && "border-primary/40 text-primary")}>
              {badge}
            </Badge>
          </li>
        ))}
        <li className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm">ふるさと納税</p>
            <p className="text-xs text-muted-foreground">
              {donationSummary.donationCount > 0
                ? `寄付の一覧 ${donationSummary.donationCount}件・${donationSummary.municipalityCount}自治体`
                : "寄付の一覧に登録はありません"}
            </p>
            <Button asChild variant="link" size="sm" className="h-auto p-0 text-xs">
              <Link href={`/furusato?year=${year}`}>寄付の一覧を開く</Link>
            </Button>
          </div>
          <p className="shrink-0 text-sm tabular-nums">{Math.round(breakdown.furusatoNozeiEffective.value).toLocaleString("ja-JP")}円</p>
        </li>
      </ul>

      <Button type="button" className="w-full" onClick={() => setOpen(true)}>
        <MessageCircle className="size-4" />
        AIと確認する
      </Button>

      <div className="flex items-center justify-between gap-3 border-t pt-3">
        <div className="min-w-0">
          <p className="text-sm">{isLocked ? "この年は確定済み" : "この年を確定"}</p>
          <p className="text-xs text-muted-foreground">
            {isLocked
              ? "表示中の金額で固定しています"
              : hasUnsavedDeductions
                ? "控除の入力を保存すると確定できます"
                : "申告が終わったら、いまの金額で固定します"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          disabled={isLocking || (!isLocked && hasUnsavedDeductions)}
          onClick={toggleLock}
        >
          {isLocked ? "確定を解除する" : "確定する"}
        </Button>
      </div>

      <TaxCheckChat data={data} open={open} onOpenChange={setOpen} />
    </section>
  );
}
