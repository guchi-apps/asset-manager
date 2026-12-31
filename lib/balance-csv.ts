/**
 * 銀行の入出金明細CSVから、日付ごとの最後の残高（Issue #2077）と取引の行（#2231）を取り出す。AIは使わない。DBに触らない純粋な関数。
 * 取引は画像からの登録（#2084）と同じ確認画面に出し、二重になりそうな行はそこで外す（`lib/ledger-statement-import.ts`）。
 *
 * 銀行ごとに列の並び・名前・行の向きが違うので、見出しの名前で列を探し、行の向きは残高のつながりで見分ける（`dayEndBalances`）。
 */
import { dayEndBalances, type DayBalance, type StatementBalanceRow } from "@/lib/ledger-balance-record"
import { isValidIsoDate, parseYen } from "@/lib/ledger-input"
import type { ReadStatementRow, StatementNature } from "@/lib/ledger-statement-import"
import { decodeCsvBytes, parseCsv } from "@/lib/ledger-sources/zaim/csv"

const HEADER_PATTERNS = {
    date: /日付|取引日|年月日|お?取扱日/,
    balance: /残高/,
    out: /出金|引き?出し?|お?支払/,
    in: /入金|預け?入れ?|お?預り/,
    /** 入金と出金を符号で表す1列。「入出金」は `out` にも当たるので、先に分けて扱う */
    signed: /入出金|出入金/,
    description: /摘要|内容|明細/,
} as const

/** 入出金の言葉を含んでいても、金額ではない列の見出し（残高・日付・区分・内容・相手先など） */
const NOT_AMOUNT_HEADER = /残高|日|区分|内容|摘要|先|番号|ID/i

/** 金額の列だと見出しで分かる言葉。「入出金明細金額」のように「明細」を含んでいても金額の列にする */
const AMOUNT_HEADER = /金額|額|円/

/** 「明細」を含む見出しは、金額だと分かるものだけを金額の列の候補にする */
function isAmountCandidate(header: string): boolean {
    return !NOT_AMOUNT_HEADER.test(header) && (!header.includes("明細") || AMOUNT_HEADER.test(header))
}

/** 摘要から、明細の行が何の動きかを推定する。当てはまらなければ入出金の向きだけで収入か支出 */
export function statementNature(description: string, change: number): StatementNature {
    const text = description.normalize("NFKC").toUpperCase().replace(/\s+/g, " ").trim()
    if (/ATM/.test(text)) return change < 0 ? "cash_withdrawal" : "cash_deposit"
    if (/口座振替|引落/.test(text) && /カード|ニコス|ジェーシービー|JCB/.test(text)) return "card_payment"
    if (/^(普通|定期) ?円|ハイブリッド預金|^フリカエ/.test(text)) return "transfer"
    return change < 0 ? "expense" : "income"
}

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

/**
 * 見出しから入出金額の列を決め、行の残高の動き（増えたら正）を返す関数を作る。
 * - 出金と入金が別々の列: 入金 − 出金
 * - 符号付きの1列（「入出金」、または1つの見出しが出金と入金の両方に当たる）: 値の符号のまま
 * - 出金か入金の片方の列だけ: その列の向き（出金はマイナス）
 */
function changeReader(header: readonly string[]): (cells: readonly string[]) => number | null {
    const find = (matches: (c: string) => boolean) => header.findIndex((c) => isAmountCandidate(c) && matches(c))
    const { out: outPattern, in: inPattern, signed: signedPattern } = HEADER_PATTERNS
    const out = find((c) => !signedPattern.test(c) && outPattern.test(c))
    const received = find((c) => !signedPattern.test(c) && inPattern.test(c))
    if (out < 0 || received < 0 || out === received) {
        const named = find((c) => signedPattern.test(c))
        const signed = named >= 0 ? named : out === received ? out : -1
        if (signed >= 0) return (cells) => yenCell(cells, signed)
    }
    return (cells) => {
        const paid = yenCell(cells, out)
        const gained = yenCell(cells, received)
        return paid === null && gained === null ? null : (gained ?? 0) - Math.abs(paid ?? 0)
    }
}

export interface BalanceCsvResult {
    rows: DayBalance[]
    /** 入出金額のある行。新しい順とは限らない */
    entries: ReadStatementRow[]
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
        description: header.findIndex((c) => HEADER_PATTERNS.description.test(c) && !HEADER_PATTERNS.date.test(c) && !AMOUNT_HEADER.test(c)),
    }
    const readChange = changeReader(header)
    const entries: ReadStatementRow[] = []
    const rows: StatementBalanceRow[] = []
    let skipped = 0
    for (const cells of table.slice(headerIndex + 1)) {
        const date = parseCsvDate(cells[column.date] ?? "")
        const balance = yenCell(cells, column.balance)
        if (date === null || balance === null) {
            skipped += 1
            continue
        }
        const change = readChange(cells)
        rows.push({ date, change, balance })
        if (change === null || change === 0) continue
        const description = column.description < 0 ? "" : (cells[column.description] ?? "").normalize("NFKC").replace(/\s+/g, " ").trim()
        entries.push({ date, change, balance, description, nature: statementNature(description, change), counterAccountId: null, categoryId: null })
    }
    if (rows.length === 0) throw new Error("残高を読める行がありませんでした")
    return { rows: dayEndBalances(rows), entries, skipped }
}
