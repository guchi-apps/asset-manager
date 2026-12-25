/**
 * 銀行の入出金明細CSVから、日付ごとの最後の残高を取り出す（Issue #2077）。AIは使わない。DBに触らない純粋な関数。
 * 取り出すのは残高だけで、CSVの明細は取引として登録しない（Zaimの明細と二重になる原因を増やさないため）。
 *
 * 銀行ごとに列の並び・名前・行の向きが違うので、見出しの名前で列を探し、行の向きは残高のつながりで見分ける（`dayEndBalances`）。
 */
import { dayEndBalances, type DayBalance, type StatementBalanceRow } from "@/lib/ledger-balance-record"
import { isValidIsoDate, parseYen } from "@/lib/ledger-input"
import { decodeCsvBytes, parseCsv } from "@/lib/ledger-sources/zaim/csv"

const HEADER_PATTERNS = {
    date: /日付|取引日|年月日|お?取扱日/,
    balance: /残高/,
    out: /出金|引き?出し?|お?支払/,
    in: /入金|預け?入れ?|お?預り/,
} as const

/** 見出しの行は、口座番号などの前置きのあとに来ることがある */
const HEADER_SEARCH_ROWS = 20

/** 日付の表記を `YYYY-MM-DD` にする。読めなければ null */
export function parseCsvDate(raw: string): string | null {
    const text = raw.normalize("NFKC").trim()
    const m = /^(\d{4})[/\-.年](\d{1,2})[/\-.月](\d{1,2})日?(?:\D.*)?$/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text)
    if (!m) return null
    const day = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`
    return isValidIsoDate(day) ? day : null
}

function yenCell(row: readonly string[], index: number): number | null {
    return index < 0 ? null : parseYen((row[index] ?? "").normalize("NFKC").trim().replace(/^\+/, ""))
}

export interface BalanceCsvResult {
    rows: DayBalance[]
    /** 日付か残高を読めなかった行数 */
    skipped: number
}

export function readBalanceCsv(bytes: Uint8Array): BalanceCsvResult {
    // 先頭の見出しだけ引用符が1つ多い（`""日付",…`）ファイルがある。そのまま読むと見出しの行が丸ごと1つの欄に化ける
    const text = decodeCsvBytes(bytes).replace(/^\uFEFF?""(?=[^",\r\n])/, '"')
    const table = parseCsv(text)
    const headerIndex = table
        .slice(0, HEADER_SEARCH_ROWS)
        .findIndex((row) => row.some((c) => HEADER_PATTERNS.date.test(c)) && row.some((c) => HEADER_PATTERNS.balance.test(c)))
    if (headerIndex < 0) throw new Error("日付と残高の列が見つかりません。銀行の入出金明細のCSVか確かめてください")
    const header = table[headerIndex]
    const find = (pattern: RegExp) => header.findIndex((c) => pattern.test(c))
    const column = {
        date: find(HEADER_PATTERNS.date),
        balance: find(HEADER_PATTERNS.balance),
        out: find(HEADER_PATTERNS.out),
        in: find(HEADER_PATTERNS.in),
    }
    const rows: StatementBalanceRow[] = []
    let skipped = 0
    for (const cells of table.slice(headerIndex + 1)) {
        const date = parseCsvDate(cells[column.date] ?? "")
        const balance = yenCell(cells, column.balance)
        if (date === null || balance === null) {
            skipped += 1
            continue
        }
        const paid = yenCell(cells, column.out)
        const received = yenCell(cells, column.in)
        const change = paid === null && received === null ? null : (received ?? 0) - Math.abs(paid ?? 0)
        rows.push({ date, change, balance })
    }
    if (rows.length === 0) throw new Error("残高を読める行がありませんでした")
    return { rows: dayEndBalances(rows), skipped }
}
