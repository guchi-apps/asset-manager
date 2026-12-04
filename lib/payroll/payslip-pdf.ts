// 給与明細PDFの取り込み（#256）。
//
// PDFから取り出した「文字列と座標」の並びを、明細の「項目名と金額」の行に組み立て、
// 給与フォームの入力欄・登録済みの項目へ割り当てる。
//
// 想定している明細は、項目名の列と金額の列が同じ高さ（y座標）で左右に並ぶ表。
// 行の区切りは PDF 上に文字として無いため、同じ高さにある文字列を1行とみなし、
// 金額の直前（左）にある文字列をその金額の項目名とする。
//
// サーバー（抽出）とクライアント（割り当て）の両方から使うため、この lib は `db` に依存させない。
// `node --test` で単体テストするため、import は相対パス・拡張子付きで書く。
import type { ItemDTO } from "./types";

/** pdf.js の getTextContent() の1要素から必要な値だけを抜き出したもの */
export type PdfTextItem = { str: string; x: number; y: number };

export type PayslipLineKind =
  /** 入力欄・項目へ割り当てる金額 */
  | "value"
  /** 総支給額（照合に使う） */
  | "grossTotal"
  /** 差引支給額（照合に使う） */
  | "netTotal"
  /** 支給額計・控除額合計などの小計。反映しない */
  | "subtotal"
  /** 内訳・勤務日数・振込先など。反映しない */
  | "skip";

export type PayslipLine = {
  label: string;
  amount: number;
  kind: PayslipLineKind;
};

export type ParsedPayslip = {
  /** 明細の年月。読み取れなければ undefined */
  year?: number;
  month?: number;
  /** 「冬季」「夏季」だけで月が書かれていない明細で、month を季節から仮に決めたとき true */
  monthEstimated?: boolean;
  lines: PayslipLine[];
};

// 同じ行とみなす y 座標の差（pt）。見本の明細では項目名と金額の y が 0〜2pt ずれる
const LINE_TOLERANCE = 3;

/** 全角英数・半角カナを揃え、空白を取り除く */
export function normalizeLabel(label: string): string {
  return label.normalize("NFKC").replace(/\s+/g, "");
}

/** 「出張旅費(時間外拘束)」の括弧書きを外した名前 */
function stripParenthetical(label: string): string {
  return label.replace(/\([^)]*\)$/, "");
}

/** 金額・時間として読める文字列なら数値を返す。社員番号のような桁の多い区切り無しの数字は除く */
export function parseAmount(text: string): number | undefined {
  const value = text.normalize("NFKC").trim();
  const match = value.match(/^([-−△▲])?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/);
  if (!match) return undefined;
  const [, sign, integer, decimal] = match;
  if (!integer.includes(",") && !decimal && integer.length > 4) return undefined;
  const amount = Number(integer.replace(/,/g, "") + (decimal ?? ""));
  return sign ? -amount : amount;
}

// (A)・(B)・(A)-(B) のような記号だけの文字列。直前の項目名と組み合わせて使う
const MARKER = /^\([A-Z]\)(-\([A-Z]\))?$/;
const GROSS_TOTAL = /総支給|支給総額|支給合計/;
const NET_TOTAL = /差引支給|差引額|手取|^\(A\)-\(B\)$/;
const SUBTOTAL = /計$|合計|小計|^\([A-Z]\)$/;
const BREAKDOWN = /^\(内/;
const ATTENDANCE = /出勤|欠勤|年休|有休|休暇|日数|遅刻|早退/;
const DEPENDENTS = /扶養/;

function classify(label: string): PayslipLineKind {
  const normalized = normalizeLabel(label);
  if (GROSS_TOTAL.test(normalized)) return "grossTotal";
  if (NET_TOTAL.test(normalized)) return "netTotal";
  if (SUBTOTAL.test(stripMarker(normalized))) return "subtotal";
  if (BREAKDOWN.test(normalized) || DEPENDENTS.test(normalized)) return "skip";
  if (ATTENDANCE.test(normalized) && !OVERTIME_HOURS.test(normalized)) return "skip";
  return "value";
}

function stripMarker(normalized: string): string {
  const stripped = normalized.replace(/\([A-Z]\)(-\([A-Z]\))?$/, "");
  return stripped || normalized;
}

type Token = PdfTextItem & { amount?: number };

function groupLines(items: PdfTextItem[]): Token[][] {
  const tokens: Token[] = items
    .map((item) => ({ ...item, str: item.str.trim() }))
    .filter((item) => item.str !== "")
    .map((item) => ({ ...item, amount: parseAmount(item.str) }))
    .sort((a, b) => b.y - a.y);

  const lines: { y: number; tokens: Token[] }[] = [];
  for (const token of tokens) {
    const line = lines.find((l) => Math.abs(l.y - token.y) <= LINE_TOLERANCE);
    if (line) line.tokens.push(token);
    else lines.push({ y: token.y, tokens: [token] });
  }
  return lines.map((line) => line.tokens.sort((a, b) => a.x - b.x));
}

// 「標報 健保４７０千円」のような標準報酬月額の表記
const STANDARD_REMUNERATION = /健保(\d[\d,]*)千円/;
const YEAR_MONTH = /(\d{4})年(\d{1,2})月/;
const REIWA_YEAR_MONTH = /令和(\d{1,2}|元)年(\d{1,2})月/;
// 賞与明細は「2026年冬季 賞与明細」のように月が無い。支給の多い月を仮の値にする
const SEASON = /(?:(\d{4})|令和(\d{1,2}|元))年(?:度)?(夏|冬)[季期]/;

function reiwaToWestern(year: string): number {
  return 2018 + (year === "元" ? 1 : Number(year));
}

type PositionedLine = PayslipLine & { x: number; y: number };

/** 1ページ分の文字列から明細の行と年月を読み取る */
export function parsePayslipText(items: PdfTextItem[]): ParsedPayslip {
  const lines: PositionedLine[] = [];
  let year: number | undefined;
  let month: number | undefined;
  let monthEstimated = false;

  for (const tokens of groupLines(items)) {
    const text = normalizeLabel(tokens.map((t) => t.str).join(""));
    if (year === undefined) {
      const western = text.match(YEAR_MONTH);
      const reiwa = text.match(REIWA_YEAR_MONTH);
      if (western) {
        year = Number(western[1]);
        month = Number(western[2]);
      } else if (reiwa) {
        year = reiwaToWestern(reiwa[1]);
        month = Number(reiwa[2]);
      } else {
        const season = text.match(SEASON);
        if (season) {
          year = season[1] ? Number(season[1]) : reiwaToWestern(season[2]);
          month = season[3] === "夏" ? 6 : 12;
          monthEstimated = true;
        }
      }
    }

    tokens.forEach((token, index) => {
      if (token.amount === undefined) {
        const standard = normalizeLabel(token.str).match(STANDARD_REMUNERATION);
        if (standard) {
          lines.push({
            // 賞与明細は「標賞」の見出しが別の文字列になることがあるため、行全体で見分ける
            label: `${text.includes("標賞") ? "標準賞与額" : "標準報酬月額"}（${token.str.normalize("NFKC").trim()}）`,
            amount: Number(standard[1].replace(/,/g, "")) * 1000,
            kind: "value",
            x: token.x,
            y: token.y,
          });
        }
        return;
      }
      const labelToken = tokens[index - 1];
      if (!labelToken || labelToken.amount !== undefined) return;
      let label = labelToken.str.normalize("NFKC");
      const beforeLabel = tokens[index - 2];
      if (MARKER.test(normalizeLabel(label)) && beforeLabel && beforeLabel.amount === undefined) {
        label = `${beforeLabel.str.normalize("NFKC")} ${label}`;
      }
      const kind = classify(label);
      // 「(A) - (B)」だけでは何の金額か分からないため、名前を補う
      if (kind === "netTotal" && MARKER.test(normalizeLabel(label))) label = `差引支給額 ${label}`;
      lines.push({ label, amount: token.amount, kind, x: labelToken.x, y: token.y });
    });
  }

  // 差引支給額と同じ金額の行（振込先の口座ごとの内訳など）は反映しない
  const net = lines.find((line) => line.kind === "netTotal");
  if (net) {
    const transfers = lines.filter((line) => line.kind === "value" && line.amount === net.amount);
    for (const line of lines) {
      // 振込先の行にある銀行番号・支店番号・科目も金額ではない
      const onTransferRow = transfers.some((t) => Math.abs(t.y - line.y) <= LINE_TOLERANCE);
      if (line.kind === "value" && onTransferRow) line.kind = "skip";
    }
  }

  // 明細の列（左から）→ 上から、の順に並べる。列は項目名の x 座標を 100pt 単位で区切る
  lines.sort((a, b) => Math.floor(a.x / 100) - Math.floor(b.x / 100) || b.y - a.y);
  return {
    year,
    month,
    ...(monthEstimated && { monthEstimated }),
    lines: lines.map(({ label, amount, kind }) => ({ label, amount, kind })),
  };
}

// --- 割り当て ---

export const FIXED_FIELDS = [
  "baseSalary",
  "overtimeAmount",
  "overtimeHours",
  "standardMonthlyRemuneration",
  "healthInsurance",
  "pension",
  "employmentInsurance",
  "incomeTax",
  "residentTax",
] as const;
export type FixedField = (typeof FIXED_FIELDS)[number];

export const FIXED_FIELD_LABELS: Record<FixedField, string> = {
  baseSalary: "基本給",
  overtimeAmount: "超勤手当",
  overtimeHours: "残業時間(h)",
  standardMonthlyRemuneration: "標準報酬月額",
  healthInsurance: "健康保険料",
  pension: "厚生年金保険料",
  employmentInsurance: "雇用保険料",
  incomeTax: "所得税",
  residentTax: "住民税",
};

const OVERTIME_HOURS = /^(超勤|時間外|時間外勤務|残業|超過勤務|時間外労働)時間$/;

const FIXED_FIELD_ALIASES: [FixedField, RegExp][] = [
  ["baseSalary", /^(本給|基本給|基本賃金)$/],
  ["overtimeAmount", /^(超勤|時間外|時間外勤務|残業|超過勤務|時間外労働)手当$/],
  ["overtimeHours", OVERTIME_HOURS],
  ["standardMonthlyRemuneration", /^標準報酬月額/],
  ["healthInsurance", /^(健康保険料?|健保料?)$/],
  ["pension", /^(厚生年金(保険)?料?|厚年(保険)?料?)$/],
  ["employmentInsurance", /^雇用保険料?$/],
  ["incomeTax", /^(源泉)?所得税$|^源泉税$/],
  ["residentTax", /^(住民税|市県民税|市民税|区民税|都民税)$/],
];

// --- 賞与（#1190） ---

export const BONUS_FIELDS = [
  "baseAmount",
  "attendanceAdjustedAmount",
  "futureDesignReserveAmount",
  "dcPensionContribution",
  "standardBonusAmount",
  "healthInsurance",
  "pension",
  "employmentInsurance",
  "incomeTax",
] as const;
export type BonusField = (typeof BONUS_FIELDS)[number];

export const BONUS_FIELD_LABELS: Record<BonusField, string> = {
  baseAmount: "賞与支給額",
  attendanceAdjustedAmount: "賞与支給(勤怠減額後)",
  futureDesignReserveAmount: "将来設計準備金基準額",
  dcPensionContribution: "確定拠出年金掛金",
  standardBonusAmount: "標準賞与額",
  healthInsurance: "健康保険料",
  pension: "厚生年金保険料",
  employmentInsurance: "雇用保険料",
  incomeTax: "所得税",
};

const BONUS_FIELD_ALIASES: [BonusField, RegExp][] = [
  ["baseAmount", /^(賞与|賞与額|賞与支給額?|賞与金額|期末手当|勤勉手当|期末勤勉手当)$/],
  ["attendanceAdjustedAmount", /^賞与(支給)?\(勤怠減額後\)$/],
  ["futureDesignReserveAmount", /^将来設計準備金/],
  // 「（－）確定拠出年金掛金」のように、差し引く印が付く明細がある
  ["dcPensionContribution", /^(\([-−]\))?(確定拠出年金|DC|企業型DC)(掛金|拠出金?)?$/],
  // 賞与明細の「健保◯千円」は標準賞与額。「標賞」の見出しが読めず標準報酬月額の名前になった行も受ける
  ["standardBonusAmount", /^標準賞与額(\(.*\))?$|^標準報酬月額\(.*健保/],
  ["healthInsurance", /^(健康保険料?|健保料?)$/],
  ["pension", /^(厚生年金(保険)?料?|厚年(保険)?料?)$/],
  ["employmentInsurance", /^雇用保険料?$/],
  ["incomeTax", /^(源泉)?所得税$|^源泉税$/],
];

/** 取り込み先の明細の種類 */
export type PayslipTarget = "salary" | "bonus";

/** 割り当て先を1つの文字列で表す。"field:baseSalary" / "item:<id>" / "none" */
export type DestinationKey = `field:${FixedField | BonusField}` | `item:${string}` | "none";

export type AssignmentSource = "auto" | "memory" | "none";

/** 手で選んだ割り当ての記憶。キーは normalizeLabel() 済みの項目名 */
export type AssignmentMemory = Record<string, DestinationKey>;

function isValidDestination(
  key: DestinationKey,
  items: Pick<ItemDTO, "id">[],
  target: PayslipTarget
): boolean {
  if (key === "none") return true;
  if (key.startsWith("field:")) {
    const fields: readonly string[] = target === "bonus" ? BONUS_FIELDS : FIXED_FIELDS;
    return fields.includes(key.slice(6));
  }
  return items.some((item) => item.id === key.slice(5));
}

/** 項目名から割り当て先を推定する。記憶 → 固定の入力欄 → 項目管理の項目名 の順 */
export function suggestDestination(
  label: string,
  items: Pick<ItemDTO, "id" | "itemName">[],
  memory: AssignmentMemory = {},
  target: PayslipTarget = "salary"
): { destination: DestinationKey; source: AssignmentSource } {
  const normalized = normalizeLabel(label);
  const remembered = memory[normalized];
  if (remembered && isValidDestination(remembered, items, target)) {
    return { destination: remembered, source: "memory" };
  }

  const aliases: [FixedField | BonusField, RegExp][] = target === "bonus" ? BONUS_FIELD_ALIASES : FIXED_FIELD_ALIASES;
  for (const [field, alias] of aliases) {
    if (alias.test(normalized)) return { destination: `field:${field}`, source: "auto" };
  }

  const stripped = stripParenthetical(normalized);
  const item =
    items.find((i) => normalizeLabel(i.itemName) === normalized) ??
    items.find((i) => stripParenthetical(normalizeLabel(i.itemName)) === stripped);
  if (item) return { destination: `item:${item.id}`, source: "auto" };

  return { destination: "none", source: "none" };
}

const EARNING_FIELDS: FixedField[] = ["baseSalary", "overtimeAmount"];
const DEDUCTION_FIELDS: FixedField[] = [
  "healthInsurance",
  "pension",
  "employmentInsurance",
  "incomeTax",
  "residentTax",
];

/** 勤怠減額後が空欄のときの値。賞与支給額は将来設計準備金を含むため、その分を除く */
export function defaultAttendanceAdjustedAmount(baseAmount: number, futureDesignReserveAmount: number): number {
  return Math.max(baseAmount - futureDesignReserveAmount, 0);
}

const BONUS_DEDUCTION_FIELDS: BonusField[] = [
  "healthInsurance",
  "pension",
  "employmentInsurance",
  "incomeTax",
];

function destinationEffect(
  key: DestinationKey,
  items: Pick<ItemDTO, "id" | "itemType">[],
  target: PayslipTarget
): "earning" | "deduction" | "none" {
  if (key === "none") return "none";
  if (key.startsWith("field:")) {
    const field = key.slice(6);
    // 賞与の支給の欄は summarizeAssignments でまとめて計算する
    const earning: readonly string[] = target === "bonus" ? [] : EARNING_FIELDS;
    const deduction: readonly string[] = target === "bonus" ? BONUS_DEDUCTION_FIELDS : DEDUCTION_FIELDS;
    if (earning.includes(field)) return "earning";
    if (deduction.includes(field)) return "deduction";
    return "none";
  }
  const item = items.find((i) => i.id === key.slice(5));
  if (!item) return "none";
  if (item.itemType === "earning" || item.itemType === "otherEarning") return "earning";
  if (item.itemType === "statutoryDeduction" || item.itemType === "deduction") return "deduction";
  return "none";
}

/** 割り当てどおりに反映したときの支給額・手取額（SalaryForm の計算と同じ足し引き） */
export function summarizeAssignments(
  lines: PayslipLine[],
  destinations: DestinationKey[],
  items: Pick<ItemDTO, "id" | "itemType">[],
  target: PayslipTarget = "salary"
): { gross: number; net: number } {
  let gross = 0;
  let deduction = 0;
  // 賞与の支給は項目を単純に足せない（賞与支給額は内訳の合計）ため、BonusForm と同じ式で別に組み立てる
  const bonus: Partial<Record<DestinationKey, number>> = {};
  lines.forEach((line, index) => {
    if (line.kind !== "value") return;
    const key = destinations[index] ?? "none";
    if (target === "bonus" && key.startsWith("field:")) bonus[key] = (bonus[key] ?? 0) + line.amount;
    const effect = destinationEffect(key, items, target);
    if (effect === "earning") gross += line.amount;
    if (effect === "deduction") deduction += line.amount;
  });
  if (target === "bonus") {
    const reserve = bonus["field:futureDesignReserveAmount"] ?? 0;
    const adjusted =
      bonus["field:attendanceAdjustedAmount"] ??
      defaultAttendanceAdjustedAmount(bonus["field:baseAmount"] ?? 0, reserve);
    gross += adjusted + reserve - (bonus["field:dcPensionContribution"] ?? 0);
  }
  return { gross, net: gross - deduction };
}

export type PayslipFormValues = {
  /** yyyy-MM-dd。明細の年月が読めなければ undefined */
  salaryDate?: string;
  /** フォームへ入れる値。undefined の欄は今の値のまま */
  fields: Partial<Record<FixedField | BonusField, number>>;
  /** 全項目の金額。割り当てが無い項目は 0 にする（前回の明細から引き継いだ値を残さない） */
  customValues: Record<string, number>;
  /** PDFの値が入った欄。フォームの欄名（"salaryDate" / FixedField）と "item:<id>" */
  applied: string[];
};

/**
 * 割り当てをフォームの値に変換する。
 *
 * 給与の新規登録フォームは前回の明細の金額を初期値に持ち、空欄の保険料・税は自動計算する。
 * PDFに無い欄をそのまま残すと PDF と違う手取額で保存されるため、金額欄は割り当てが無ければ 0 にする。
 * 基本給（必須）と標準報酬月額（保険料の自動計算にだけ使う）は、PDFに無ければ今の値を残す。
 */
export function buildFormValues(
  parsed: ParsedPayslip,
  destinations: DestinationKey[],
  items: Pick<ItemDTO, "id">[],
  payday: number,
  target: PayslipTarget = "salary"
): PayslipFormValues {
  const sums = new Map<DestinationKey, number>();
  parsed.lines.forEach((line, index) => {
    const key = destinations[index] ?? "none";
    if (line.kind !== "value" || key === "none") return;
    sums.set(key, (sums.get(key) ?? 0) + line.amount);
  });

  const fields: Partial<Record<FixedField | BonusField, number>> = {};
  if (target === "bonus") {
    // 空欄は自動計算になるため、PDFに無い控除は 0 にしてPDFと違う額で保存されないようにする。
    // 支給額・勤怠減額後・標準賞与額は、PDFに無ければ今の値（自動計算）のままにする
    const zeroFill: BonusField[] = [
      "futureDesignReserveAmount",
      "dcPensionContribution",
      "healthInsurance",
      "pension",
      "employmentInsurance",
      "incomeTax",
    ];
    for (const field of BONUS_FIELDS) {
      const sum = sums.get(`field:${field}`);
      if (sum !== undefined) fields[field] = roundAmount(sum);
      else if (zeroFill.includes(field)) fields[field] = 0;
    }
  } else {
    for (const field of FIXED_FIELDS) {
      const sum = sums.get(`field:${field}`);
      if (sum !== undefined) fields[field] = roundAmount(sum);
      else if (field !== "baseSalary" && field !== "standardMonthlyRemuneration") fields[field] = 0;
    }
  }

  const customValues = Object.fromEntries(
    items.map((item) => [item.id, roundAmount(sums.get(`item:${item.id}`) ?? 0)])
  );

  let salaryDate: string | undefined;
  if (parsed.year && parsed.month) {
    const lastDay = new Date(parsed.year, parsed.month, 0).getDate();
    const day = Math.min(Math.max(payday, 1), lastDay);
    salaryDate = `${parsed.year}-${String(parsed.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  const applied = [
    ...(salaryDate ? ["salaryDate"] : []),
    ...[...sums.keys()].map((key) => (key.startsWith("field:") ? key.slice(6) : key)),
  ];
  return { salaryDate, fields, customValues, applied };
}

// 小数の足し算の誤差（0.1 + 0.2 など）を残さない
function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}
