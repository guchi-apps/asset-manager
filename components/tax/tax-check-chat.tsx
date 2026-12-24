"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Paperclip } from "lucide-react";

import { addTaxCheckRecord, applyWithholding, chatTaxCheck } from "@/app/actions/tax-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { shrinkImage } from "@/lib/receipt-image-resize";
import {
  CHECK_FILE_TYPES,
  CHECK_TOPIC_LABELS,
  hasReflectableValues,
  MAX_FILE_BYTES,
  remainingManualFields,
  slipReflection,
  slipYearError,
  UNCOVERED_LABELS,
  type CheckRecordProposal,
  type TaxCheckTurn,
  type WithholdingSlip,
} from "@/lib/tax/check";
import type { TaxYearData } from "@/lib/tax/data";
import { ADDITIONAL_DEDUCTION_LABELS } from "@/lib/tax/types";

type ProposalState = "open" | "saved" | "dismissed";

type SlipRow = { label: string; current: number; next: number };

type Entry =
  | { id: number; kind: "text"; role: "user" | "assistant"; text: string }
  | { id: number; kind: "slip"; slip: WithholdingSlip; rows: SlipRow[]; manualCount: number; state: ProposalState }
  | { id: number; kind: "record"; record: CheckRecordProposal; state: ProposalState };

// `Omit` は union をまとめてしまうので、種類ごとに適用する
type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "id"> : never) : never;

type OutgoingFile = { name: string; mimeType: string; base64: string };

/** 確認画面に出す「現在値 → 票の値」。読めた項目だけを並べる */
function buildSlipRows(slip: WithholdingSlip, data: TaxYearData): SlipRow[] {
  const { overrides, aggregate, amounts } = data;
  const rows: [string, number, number | null][] = [
    ["支払金額", overrides.annualGrossIncome ?? aggregate.grossIncome, slip.paymentAmount],
    ["社会保険料等", overrides.socialInsuranceTotal ?? aggregate.socialInsuranceTotal, slip.socialInsurance],
    ["源泉徴収税額", overrides.incomeTaxWithheldTotal ?? aggregate.incomeTaxWithheldTotal, slip.withheldTax],
    ["新生命保険料（支払額）", amounts.lifeInsuranceGeneral ?? 0, slip.newLifeInsurance],
    ["介護医療保険料（支払額）", amounts.lifeInsuranceCareMedical ?? 0, slip.careMedicalInsurance],
    ["新個人年金保険料（支払額）", amounts.lifeInsurancePension ?? 0, slip.newPensionInsurance],
    ["地震保険料（控除額の欄）", amounts.earthquakeInsurance ?? 0, slip.earthquakeInsurance],
  ];
  return rows.flatMap(([label, current, next]) => (next === null ? [] : [{ label, current, next }]));
}

async function toOutgoingFile(file: File): Promise<OutgoingFile | string> {
  const prepared = file.type === "application/pdf" ? file : await shrinkImage(file);
  if (!(CHECK_FILE_TYPES as readonly string[]).includes(prepared.type)) return "画像かPDFを選んでください";
  if (prepared.size > MAX_FILE_BYTES) return "ファイルは5MBまでです";
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(prepared);
  });
  return { name: file.name, mimeType: prepared.type, base64: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

export function TaxCheckChat({
  data,
  open,
  onOpenChange,
}: {
  data: TaxYearData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { year, isLocked } = data;
  const router = useRouter();
  // 会話は保存しない。シートを閉じても、この画面にいる間は残る
  const [entries, setEntries] = useState<Entry[]>([]);
  const [turns, setTurns] = useState<TaxCheckTurn[]>([]);
  const [quickReplies, setQuickReplies] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextId = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [entries, isSending, open]);

  function append(...added: NewEntry[]) {
    const withIds = added.map((entry) => ({ ...entry, id: nextId.current++ }) as Entry);
    setEntries((prev) => [...prev, ...withIds]);
  }

  function setProposalState(id: number, state: ProposalState) {
    setEntries((prev) => prev.map((e) => (e.id === id && e.kind !== "text" ? { ...e, state } : e)));
  }

  async function send(message: string, file?: OutgoingFile) {
    setIsSending(true);
    setError(null);
    setQuickReplies([]);
    try {
      const result = await chatTaxCheck({
        year,
        turns,
        message: message || undefined,
        file: file && { mimeType: file.mimeType, base64: file.base64 },
      });
      if (!result.success) {
        setError(result.error);
        return false;
      }
      const { reply } = result;
      const userText = file ? `📎 ${file.name}${message ? `\n${message}` : ""}` : message;
      append(
        ...(userText ? [{ kind: "text" as const, role: "user" as const, text: userText }] : []),
        { kind: "text", role: "assistant", text: reply.reply },
        ...(reply.withholding
          ? [
              {
                kind: "slip" as const,
                slip: reply.withholding,
                rows: buildSlipRows(reply.withholding, data),
                manualCount: remainingManualFields(data.overrides).length,
                state: "open" as const,
              },
            ]
          : []),
        ...reply.records.map((record) => ({ kind: "record" as const, record, state: "open" as const }))
      );
      setTurns((prev) => [
        ...prev,
        ...(message || file
          ? [{ role: "user" as const, content: file ? `（源泉徴収票のファイルを添付）${message}` : message }]
          : []),
        { role: "assistant" as const, content: JSON.stringify(reply) },
      ]);
      setQuickReplies(reply.quickReplies);
      return true;
    } catch (err) {
      console.error("Tax check request failed", err);
      setError("AIとの対話に失敗しました");
      return false;
    } finally {
      setIsSending(false);
    }
  }

  async function submit(text: string) {
    const message = text.trim();
    if (!message || isSending) return;
    setDraft("");
    if (!(await send(message))) setDraft(message);
  }

  async function pickFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || isSending) return;
    try {
      const outgoing = await toOutgoingFile(file);
      if (typeof outgoing === "string") {
        setError(outgoing);
        return;
      }
      await send("", outgoing);
    } catch (err) {
      console.error("Failed to read file", err);
      setError("ファイルを読み込めませんでした");
    }
  }

  async function save(id: number, action: () => ReturnType<typeof addTaxCheckRecord>, done: string) {
    setIsSaving(true);
    try {
      const result = await action();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setProposalState(id, "saved");
      toast.success(done);
      router.refresh();
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-[480px]">
        <SheetHeader className="border-b pt-[max(1rem,env(safe-area-inset-top))] pr-12">
          <SheetTitle>年末の確認（{year}年）</SheetTitle>
          <SheetDescription className="text-xs">
            添付したファイルはAIの提供元へ送ります。ファイルと会話は保存せず、ボタンを押した内容だけを記録します。
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
          {entries.length === 0 && !isSending && (
            <div className="space-y-3 py-6 text-center">
              <p className="text-sm text-muted-foreground">
                源泉徴収票の読み込み、世帯の変更、その他の確認事項を順に聞きます。
              </p>
              <Button type="button" onClick={() => void send("")}>
                確認を始める
              </Button>
            </div>
          )}

          {entries.map((entry) => {
            if (entry.kind === "text") {
              return (
                <p
                  key={entry.id}
                  className={
                    entry.role === "user"
                      ? "ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-accent px-3 py-2 text-sm text-accent-foreground"
                      : "w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-3 py-2 text-sm"
                  }
                >
                  {entry.text}
                </p>
              );
            }

            if (entry.kind === "record") {
              const { record, state } = entry;
              return (
                <div key={entry.id} className="space-y-2 rounded-xl border border-primary/50 bg-primary/5 p-3">
                  <p className="text-xs font-semibold">記録する内容（{CHECK_TOPIC_LABELS[record.topic]}）</p>
                  <p className="break-words text-sm">{record.summary}</p>
                  {record.deduction && (
                    <div className="rounded-md border bg-background px-2 py-1.5 text-xs">
                      <p className="flex flex-wrap justify-between gap-x-2">
                        <span>申告で追加する {ADDITIONAL_DEDUCTION_LABELS[record.deduction.key]}</span>
                        <span className="font-semibold tabular-nums">
                          {record.deduction.amount.toLocaleString("ja-JP")} 円
                        </span>
                      </p>
                      {state === "open" && data.additional[record.deduction.key] !== undefined && (
                        <p className="text-muted-foreground">
                          登録済みの {data.additional[record.deduction.key]!.toLocaleString("ja-JP")} 円を置き換えます。
                        </p>
                      )}
                    </div>
                  )}
                  {record.uncovered.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {record.uncovered.map((key) => UNCOVERED_LABELS[key]).join("、")}
                      は、この画面の計算に反映されません。
                    </p>
                  )}
                  {state === "open" && isLocked && record.deduction && (
                    <p className="text-xs text-destructive">この年は確定済みです。控除を追加するには確定を解除してください。</p>
                  )}
                  <ProposalActions
                    state={state}
                    saveLabel="登録する"
                    disabled={isSaving || (isLocked && record.deduction !== null)}
                    onSave={() =>
                      void save(entry.id, () => addTaxCheckRecord({ year, record }), "記録しました")
                    }
                    onDismiss={() => setProposalState(entry.id, "dismissed")}
                  />
                </div>
              );
            }

            const { slip, rows, manualCount, state } = entry;
            const yearError = slipYearError(slip, year);
            const reflectable = hasReflectableValues(slipReflection(slip));
            const hasNoBreakdown =
              slip.newLifeInsurance === null &&
              slip.careMedicalInsurance === null &&
              slip.newPensionInsurance === null;
            const duplicated = (
              [
                ["lifeInsuranceGeneral", slip.newLifeInsurance],
                ["lifeInsuranceCareMedical", slip.careMedicalInsurance],
                ["lifeInsurancePension", slip.newPensionInsurance],
                ["earthquakeInsurance", slip.earthquakeInsurance],
              ] as const
            ).flatMap(([key, value]) =>
              value !== null && data.additional[key] ? [ADDITIONAL_DEDUCTION_LABELS[key]] : []
            );
            return (
              <div key={entry.id} className="space-y-2 rounded-xl border border-primary/50 bg-primary/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">源泉徴収票</p>
                  <Badge variant="outline">{slip.year === null ? "年分が不明" : `${slip.year}年分`}</Badge>
                </div>
                {rows.length > 0 && (
                  <table className="w-full text-xs tabular-nums">
                    <thead>
                      <tr className="border-b text-muted-foreground">
                        <th className="py-1 text-left font-normal">項目</th>
                        <th className="py-1 pl-2 text-right font-normal">現在</th>
                        <th className="py-1 pl-2 text-right font-normal">票の値</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.label} className="border-b">
                          <td className="py-1">{row.label}</td>
                          <td className="py-1 pl-2 text-right">{Math.round(row.current).toLocaleString()}</td>
                          <td className="py-1 pl-2 text-right font-semibold">{row.next.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>読み取れなかった項目は変更しません。紙の数字と合っているか確認してください。</p>
                  {slip.hasOldLifeInsurance && <p>旧制度の生命保険料・個人年金保険料は反映しません。</p>}
                  {hasNoBreakdown && <p>生命保険料の支払額の内訳が読み取れないため、生命保険料は反映しません。</p>}
                  {slip.uncovered.length > 0 && (
                    <p>{slip.uncovered.map((key) => UNCOVERED_LABELS[key]).join("、")}は、この画面の計算に反映されません。</p>
                  )}
                </div>
                {rows.length > 0 && duplicated.length > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    申告で追加する控除に{duplicated.join("、")}が登録されています。この票に含まれている場合は、記録を削除してください。
                  </p>
                )}
                {manualCount > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    計算過程に手入力の値が{manualCount}項目残っています。解除するまで、その項目には票の値が反映されません。
                  </p>
                )}
                {yearError ? (
                  <p className="text-xs text-destructive">
                    {yearError}
                    {slip.year !== null && (
                      <Link href={`/tax?year=${slip.year}`} className="ml-1 text-primary underline">
                        {slip.year}年を開く
                      </Link>
                    )}
                  </p>
                ) : isLocked ? (
                  <p className="text-xs text-destructive">この年は確定済みです。反映するには確定を解除してください。</p>
                ) : null}
                <ProposalActions
                  state={state}
                  saveLabel="反映する"
                  disabled={isSaving || isLocked || yearError !== null || !reflectable}
                  onSave={() => void save(entry.id, () => applyWithholding({ year, slip }), "反映しました")}
                  onDismiss={() => setProposalState(entry.id, "dismissed")}
                />
              </div>
            );
          })}

          {isSending && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              AIが考えています…
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
          {quickReplies.length > 0 && !isSending && (
            <div className="flex flex-wrap gap-2">
              {quickReplies.map((reply) => (
                <Button
                  key={reply}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto whitespace-normal rounded-full py-1.5 text-left"
                  onClick={() => void submit(reply)}
                >
                  {reply}
                </Button>
              ))}
            </div>
          )}
          <div ref={bottom} />
        </div>

        <div className="flex items-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <input
            ref={fileInput}
            type="file"
            accept={CHECK_FILE_TYPES.join(",")}
            className="hidden"
            onChange={(event) => void pickFile(event)}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="源泉徴収票の写真かPDFを添付"
            disabled={isSending}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip className="size-4" />
          </Button>
          <Textarea
            aria-label="メッセージ"
            placeholder="メッセージを入力"
            rows={1}
            className="max-h-32 min-h-9 min-w-0 flex-1 resize-none"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit(draft);
            }}
          />
          <Button type="button" disabled={isSending || !draft.trim()} onClick={() => void submit(draft)}>
            送信
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ProposalActions({
  state,
  saveLabel,
  disabled,
  onSave,
  onDismiss,
}: {
  state: ProposalState;
  saveLabel: string;
  disabled: boolean;
  onSave: () => void;
  onDismiss: () => void;
}) {
  if (state !== "open") {
    return (
      <p className="text-xs text-muted-foreground">{state === "saved" ? "✓ 保存しました" : "保存しませんでした"}</p>
    );
  }
  return (
    <div className="flex gap-2">
      <Button type="button" variant="outline" size="sm" className="flex-1" onClick={onDismiss}>
        やめる
      </Button>
      <Button type="button" size="sm" className="flex-1" disabled={disabled} onClick={onSave}>
        {saveLabel}
      </Button>
    </div>
  );
}
