/**
 * 残高の記録（Issue #2077）の入力の検証と、読み取り結果の形。DBに触らない純粋な関数。
 * 計算は `lib/ledger-balance.ts`、DBは `lib/ledger-balance-record-service.ts`、経緯は `docs/ledger-balance-record.md`。
 */
import { isValidIsoDate, parseYen } from "@/lib/ledger-input"
import type { ReadStatementRow } from "@/lib/ledger-statement-import"

export type BalanceRecordSource = "MANUAL" | "IMAGE" | "CSV"

export const BALANCE_RECORD_SOURCE_LABELS: Record<BalanceRecordSource, string> = {
    MANUAL: "手入力",
    IMAGE: "画像",
    CSV: "CSV",
}

/** 一度に保存できる件数。銀行の明細の1年分（1日1件）が入る大きさ */
export const MAX_BALANCE_RECORDS = 400

/** 画面から受け取る記録1件 */
export interface BalanceRecordInput {
    accountId: number
    date: string
    balance: string | number
    source?: BalanceRecordSource
    /** 「Zaimが更新されるまでこの記録を使う」を選んだときの、いまのZaimの残高 */
    zaimAmount?: number | null
}

export interface ParsedBalanceRecord {
    accountId: number
    date: string
    balance: number
    source: BalanceRecordSource
    zaimAmount: number | null
}

/** 保存する前の検証。口座ごとの条件（基準日・対象外の種類）はサービス側で見る */
export function parseBalanceRecords(input: unknown, today: string): { ok: true; value: ParsedBalanceRecord[] } | { ok: false; error: string } {
    if (!Array.isArray(input) || input.length === 0) return { ok: false, error: "残高を1件以上入れてください" }
    if (input.length > MAX_BALANCE_RECORDS) return { ok: false, error: `一度に記録できるのは${MAX_BALANCE_RECORDS}件までです` }
    const seen = new Set<string>()
    const value: ParsedBalanceRecord[] = []
    for (const raw of input as BalanceRecordInput[]) {
        const accountId = Number(raw?.accountId)
        if (!Number.isInteger(accountId) || accountId <= 0) return { ok: false, error: "口座を選んでください" }
        const date = typeof raw.date === "string" ? raw.date : ""
        if (!isValidIsoDate(date)) return { ok: false, error: "日付が正しくありません" }
        if (date > today) return { ok: false, error: "先の日付の残高は記録できません" }
        const balance = parseYen(raw.balance)
        if (balance === null) return { ok: false, error: "残高は整数で入力してください" }
        const key = `${accountId}:${date}`
        if (seen.has(key)) return { ok: false, error: `同じ口座に同じ日付（${date}）の残高が2件あります` }
        seen.add(key)
        const source = raw.source === "IMAGE" || raw.source === "CSV" ? raw.source : "MANUAL"
        const zaimAmount = Number.isSafeInteger(raw.zaimAmount) ? (raw.zaimAmount as number) : null
        value.push({ accountId, date, balance, source, zaimAmount })
    }
    return { ok: true, value }
}

/** 画像・CSVから読んだ明細1行。並びは画面・ファイルのまま */
export interface StatementBalanceRow {
    date: string
    /** その行での残高の動き（増えたら正）。読めなければ null */
    change: number | null
    /** その行のあとの残高 */
    balance: number
}

export interface DayBalance {
    date: string
    balance: number
}

/**
 * 入出金の明細から、日付ごとの最後の残高を取り出す。結果は日付の昇順。
 * 明細は古い順のことも新しい順のこともあるので、「前の行の残高 ± この行の入出金 ＝ この行の残高」がどちら向きでつながるかで見分ける。
 * つながりで決まらなければ日付の並び、それでも決まらなければ `fallback`。
 */
export function dayEndBalances(rows: readonly StatementBalanceRow[], fallback: "asc" | "desc" = "asc"): DayBalance[] {
    let asc = 0
    let desc = 0
    for (let i = 0; i + 1 < rows.length; i++) {
        const [upper, lower] = [rows[i], rows[i + 1]]
        if (lower.change !== null && upper.balance + lower.change === lower.balance) asc += 1
        if (upper.change !== null && lower.balance + upper.change === upper.balance) desc += 1
    }
    const first = rows[0]?.date ?? ""
    const last = rows[rows.length - 1]?.date ?? ""
    const order = asc !== desc ? (asc > desc ? "asc" : "desc") : first !== last ? (first < last ? "asc" : "desc") : fallback
    const byDay = new Map<string, number>()
    for (const row of order === "asc" ? rows : [...rows].reverse()) byDay.set(row.date, row.balance)
    return [...byDay].map(([date, balance]) => ({ date, balance })).sort((a, b) => a.date.localeCompare(b.date))
}

/** 画像・CSVの読み取り結果のうち、1つの口座の分 */
export interface ReadBalanceGroup {
    /** 対応する家計簿の口座。決められなければ null（画面で選ぶ） */
    accountId: number | null
    /** 画像に書かれていた口座名。CSVならファイル名 */
    label: string
    rows: DayBalance[]
    /** 画像から読んだ取引（#2084）。CSVには無い */
    entries?: ReadStatementRow[]
}

export interface ReadBalances {
    groups: ReadBalanceGroup[]
    /** 日付が先・読めないなどで使わなかった行数 */
    skipped: number
}

/** 画面で確かめている、読み取った残高1行 */
export interface DraftBalanceRow {
    date: string
    balance: string
    checked: boolean
}

/**
 * 同じ口座を写した複数の画像の読み取り結果を1つにまとめる。結果は日付の新しい順。
 * 日付と金額が同じ行は捨てる。日付が同じで金額が違う行は、どちらが1日の最後か画像からは決められないので、
 * チェックを外して残し、画面で選んでもらう。
 */
export function mergeReadRows<T extends DraftBalanceRow>(existing: readonly T[], added: readonly T[]): T[] {
    const merged = [...existing]
    for (const row of added) {
        const sameDay = merged.filter((r) => r.date === row.date)
        if (sameDay.some((r) => r.balance === row.balance)) continue
        merged.push(sameDay.length > 0 ? { ...row, checked: false } : row)
    }
    return merged.sort((a, b) => b.date.localeCompare(a.date))
}
