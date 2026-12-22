"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MessageCircle, Trash2 } from "lucide-react";

import { deleteTaxCheckRecord } from "@/app/actions/tax-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CHECK_TOPICS, CHECK_TOPIC_LABELS, type CheckTopic } from "@/lib/tax/check";
import type { TaxYearData } from "@/lib/tax/data";
import { TaxCheckChat } from "./tax-check-chat";

const EMPTY_HINTS: Record<CheckTopic, string> = {
  withholding: "写真かPDFを読み込んで反映します",
  household: "結婚・出産・扶養・転居・転職など",
  other: "医療費・住宅ローン・副収入など",
};

export function TaxCheckCard({ data }: { data: TaxYearData }) {
  const { year, checkItems, overrides } = data;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isDeleting, startDelete] = useTransition();

  const isWithholdingReflected =
    overrides.annualGrossIncome !== undefined &&
    overrides.socialInsuranceTotal !== undefined &&
    overrides.incomeTaxWithheldTotal !== undefined;

  const topics = CHECK_TOPICS.map((topic) => {
    const items = checkItems.filter((item) => item.topic === topic);
    const done = topic === "withholding" ? isWithholdingReflected : items.length > 0;
    const badge = done ? (topic === "withholding" ? "反映済み" : "記録済み") : "未確認";
    return { topic, items, done, badge };
  });
  const doneCount = topics.filter((t) => t.done).length;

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

  return (
    <div className="space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">年末の確認（{year}年）</p>
        <Badge
          variant="outline"
          className={cn(
            doneCount < topics.length
              ? "border-amber-500/40 text-amber-700 dark:text-amber-400"
              : "border-primary/40 text-primary"
          )}
        >
          {doneCount} / {topics.length} 済み
        </Badge>
      </div>

      <ul className="divide-y">
        {topics.map(({ topic, items, done, badge }) => (
          <li key={topic} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm">{CHECK_TOPIC_LABELS[topic]}</p>
              {items.length === 0 ? (
                <p className="text-xs text-muted-foreground">{EMPTY_HINTS[topic]}</p>
              ) : (
                items.map((item) => (
                  <div key={item.id} className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-xs text-muted-foreground">{item.summary}</p>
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
            </div>
            <Badge variant="outline" className={cn("shrink-0", done && "border-primary/40 text-primary")}>
              {badge}
            </Badge>
          </li>
        ))}
      </ul>

      <Button type="button" className="w-full" onClick={() => setOpen(true)}>
        <MessageCircle className="size-4" />
        AIと確認する
      </Button>

      <TaxCheckChat data={data} open={open} onOpenChange={setOpen} />
    </div>
  );
}
