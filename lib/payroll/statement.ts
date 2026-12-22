// 取込明細（Issue #2034）の表示用データ。取り込んだ時点の記載項目を、支給・控除・勤怠その他に分けて控える。
// DBに依存しない純粋な関数だけを置く（`node --test` で単体テストするため、import は相対パス）。
import type { AgentImportLine, AgentImportPlan } from "./agent-import";

export type StatementGroup = "pay" | "deduction" | "other";

export type StatementLine = {
  label: string;
  amount: number;
  group: StatementGroup;
  /** false は時間・日数などで、「円」を付けない */
  money: boolean;
  /** 総支給・小計の行 */
  total: boolean;
};

export type AgentStatement = {
  lines: StatementLine[];
  /** 取り込みで保存した値。登録後に給与が編集されたかの判定に使う */
  saved: { grossSalary: number; netSalary: number; data: Record<string, unknown> };
};

export type StatementItem = { id: string; itemType: string; isTaxable: boolean };
export type ItemDefinition = StatementItem;

type LineSource = Partial<Pick<AgentImportLine, "destination">> & Pick<AgentImportLine, "kind">;

/** 時間・日数の行は金額ではない。反映しない行は単位が分からないため「円」を付けない */
export function isMoneyLine(line: LineSource): boolean {
  return line.kind !== "skip" && line.destination !== "field:overtimeHours";
}

export function formatStatementAmount(amount: number | null, money: boolean): string {
  if (amount === null) return "—";
  return money ? `${amount.toLocaleString("ja-JP")} 円` : amount.toLocaleString("ja-JP");
}

const DEDUCTION_FIELDS = ["healthInsurance", "pension", "employmentInsurance", "incomeTax", "residentTax"];

function valueGroup(destination: AgentImportLine["destination"], items: StatementItem[]): StatementGroup {
  if (destination === "field:baseSalary" || destination === "field:overtimeAmount") return "pay";
  if (destination?.startsWith("field:")) {
    return DEDUCTION_FIELDS.includes(destination.slice(6)) ? "deduction" : "other";
  }
  const type = items.find((item) => `item:${item.id}` === destination)?.itemType;
  if (type === "earning" || type === "otherEarning") return "pay";
  if (type === "deduction" || type === "statutoryDeduction") return "deduction";
  return "other";
}

/** 明細の行を区分けする。小計は直前の項目と同じ区分に置き、差引支給は画面の見出しに出すため入れない */
export function buildStatement(
  plan: Pick<AgentImportPlan, "lines" | "payload">,
  items: StatementItem[]
): AgentStatement {
  const lines: StatementLine[] = [];
  let previous: StatementGroup = "other";
  for (const line of plan.lines) {
    if (line.kind === "netTotal") continue;
    let group: StatementGroup = "other";
    if (line.kind === "value") group = previous = valueGroup(line.destination, items);
    else if (line.kind === "grossTotal") group = "pay";
    else if (line.kind === "subtotal") group = previous;
    lines.push({
      label: line.label,
      amount: line.amount,
      group,
      money: isMoneyLine(line),
      total: line.kind === "grossTotal" || line.kind === "subtotal",
    });
  }
  return { lines, saved: plan.payload as AgentStatement["saved"] };
}

/** 明細の反映先になった項目の定義 */
export function pickItemDefinitions(lines: AgentImportPlan["lines"], items: StatementItem[]): ItemDefinition[] {
  const used = new Set(lines.map((line) => line.destination));
  return items
    .filter((item) => used.has(`item:${item.id}`))
    .map(({ id, itemType, isTaxable }) => ({ id, itemType, isTaxable }));
}

export function isSameItemDefinitions(before: ItemDefinition[], current: ItemDefinition[]): boolean {
  return before.every((item) =>
    current.some((c) => c.id === item.id && c.itemType === item.itemType && c.isTaxable === item.isTaxable)
  );
}

export function parseStatement(value: unknown): AgentStatement | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<AgentStatement>;
  return Array.isArray(v.lines) && typeof v.saved === "object" && v.saved !== null ? (v as AgentStatement) : null;
}

// MySQL の JSON はキー順を保たないため、キーを並べ替えてから比べる
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );
}

/** 取り込んだあとに給与の金額・項目が変わったか。項目名の控え（itemSnapshots）の更新は編集とみなさない */
export function isEditedAfterImport(
  saved: AgentStatement["saved"],
  current: { grossSalary: number; netSalary: number; data: Record<string, unknown> }
): boolean {
  if (saved.grossSalary !== current.grossSalary || saved.netSalary !== current.netSalary) return true;
  return Object.entries(saved.data).some(
    ([key, value]) => key !== "itemSnapshots" && canonical(value) !== canonical(current.data[key])
  );
}

/** 支給日（UTC 0時で保存した日付）が、今日（yyyy-MM-dd）より後か */
export function isBeforePayday(salaryDate: string, todayKey: string): boolean {
  return salaryDate.slice(0, 10) > todayKey;
}
