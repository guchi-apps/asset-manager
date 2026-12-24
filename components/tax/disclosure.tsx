"use client";

import { ChevronDown } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/**
 * 税務確認の折りたたみ見出し。閉じると中身は取り除かれるため、残したい入力値と
 * 開閉の状態は呼び出し元（`TaxYearSection`）で持つ。
 */
export function TaxDisclosure({
  id,
  title,
  summary,
  badge,
  open,
  onOpenChange,
  children,
}: {
  id?: string;
  title: string;
  /** 閉じたままでも分かるように出す1行の要約 */
  summary: React.ReactNode;
  badge?: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Collapsible
      id={id}
      open={open}
      onOpenChange={onOpenChange}
      className="min-w-0 scroll-mt-24 rounded-md border"
    >
      <h2>
        <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 rounded-md px-4 py-3 text-left hover:bg-accent/50">
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              {title}
              {badge}
            </span>
            <span className="block text-xs text-muted-foreground tabular-nums">{summary}</span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent className="border-t px-4 py-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}
