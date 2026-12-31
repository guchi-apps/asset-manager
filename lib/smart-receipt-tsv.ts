/**
 * スマートレシートの「レシートデータ出力」TSVを読む（Issue #2206）。
 *
 * 列は `日付 企業名 お店 電話番号 カテゴリー 出金 入金 品名 単価 数量 メモ`。出金は全行にレシートの支払合計が入り、
 * 品名と単価が空の行（入金に合計）がレシートの終わりになる。時刻とレシートIDは無い。
 * 単価は税抜で、アプリのクーポンは出力されないため、支払合計との差額を商品へ配って税込にそろえる。
 */

import { createHash } from "node:crypto"

export interface SmartReceiptItem {
    name: string
    /** 値引き後・税込の金額。全商品の合計がレシートの支払合計になる */
    amount: number
    unitPrice: number | null
    quantity: number
    /** 値引き額（正の値・税込へ換算） */
    discount: number
    category: string | null
}

export interface SmartReceipt {
    /** 同じレシートを読み直しても変わらないキー（カテゴリーはアプリで直せるので含めない） */
    key: string
    /** YYYY-MM-DD */
    date: string
    company: string
    store: string
    storeName: string
    phone: string | null
    total: number
    items: SmartReceiptItem[]
}

const HEADER = ["日付", "企業名", "お店", "電話番号", "カテゴリー", "出金", "入金", "品名", "単価", "数量", "メモ"]
/** 軽減税率(8%)になるカテゴリー。酒類も「食費」に入るが区別できないので、差額の配分の近似にとどめる */
const REDUCED_TAX_CATEGORY = "食費"

interface RawLine {
    name: string
    net: number
    unitPrice: number
    quantity: number
    discount: number
    category: string | null
}

function toInteger(value: string, line: number): number {
    const number = Number(value.replaceAll(",", ""))
    if (value.trim() === "" || !Number.isInteger(number)) throw new Error(`${line}行目の数値を読めません`)
    return number
}

/** 支払合計を重みに比例して配る（最大剰余法。合計がちょうど total になる） */
function allocate(total: number, weights: number[]): number[] {
    const base = weights.reduce((sum, weight) => sum + weight, 0)
    if (base <= 0) return weights.map(() => 0)
    const exact = weights.map((weight) => (total * weight) / base)
    const shares = exact.map((value) => Math.floor(value))
    let remainder = total - shares.reduce((sum, value) => sum + value, 0)
    const order = exact
        .map((value, index) => ({ index, fraction: value - shares[index] }))
        .filter((entry) => weights[entry.index] > 0)
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index)
    for (const entry of order) {
        if (remainder <= 0) break
        shares[entry.index] += 1
        remainder -= 1
    }
    return shares
}

function toTaxIncluded(lines: RawLine[], total: number): SmartReceiptItem[] {
    const weights = lines.map((line) => Math.max(0, line.net) * (line.category === REDUCED_TAX_CATEGORY ? 1.08 : 1.1))
    const amounts = allocate(total, weights)
    return lines.map((line, index) => {
        const amount = amounts[index]
        const ratio = line.net > 0 ? amount / line.net : 1
        return {
            name: line.name,
            amount,
            unitPrice: Math.round(line.unitPrice * ratio),
            quantity: line.quantity,
            discount: Math.round(line.discount * ratio),
            category: line.category,
        }
    })
}

export function parseSmartReceiptTsv(text: string): SmartReceipt[] {
    const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/)
    const header = (rows[0] ?? "").split("\t").map((cell) => cell.trim())
    if (HEADER.some((name, index) => header[index] !== name)) {
        throw new Error("スマートレシートの「レシートデータ出力」で作ったTSVファイルではないようです（列名が違います）")
    }

    const receipts: SmartReceipt[] = []
    const seen = new Map<string, number>()
    let lines: RawLine[] = []
    let current: string | null = null

    for (let index = 1; index < rows.length; index += 1) {
        if (rows[index].trim() === "") continue
        const lineNumber = index + 1
        const cells = rows[index].split("\t")
        if (cells.length < HEADER.length - 1) throw new Error(`${lineNumber}行目の列が足りません`)
        const [rawDate, company, store, phone, category, out, income, name, price, quantityText] = cells
        const isEnd = name.trim() === "" && price.trim() === ""
        const total = toInteger(isEnd ? income : out, lineNumber)
        const match = rawDate.trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
        if (!match) throw new Error(`${lineNumber}行目の日付を読めません`)
        const date = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`
        const identity = [date, company.trim(), store.trim(), total].join("\t")
        if (current !== null && current !== identity) throw new Error(`${lineNumber}行目の前で、レシートの終わりの行がありません`)

        if (!isEnd) {
            current = identity
            const unit = toInteger(price, lineNumber)
            const quantity = Math.max(1, toInteger(quantityText || "0", lineNumber))
            const previous = lines[lines.length - 1]
            if (unit < 0 && previous) {
                const off = Math.min(previous.net, -unit * quantity)
                previous.net -= off
                previous.discount += off
                continue
            }
            lines.push({
                name: name.trim(),
                net: unit * quantity,
                unitPrice: unit,
                quantity,
                discount: 0,
                category: category.trim() || null,
            })
            continue
        }

        if (lines.length > 0) {
            if (total > 0 && !lines.some((line) => line.net > 0)) throw new Error(`${lineNumber}行目のレシートに商品がありません`)
            const content = JSON.stringify([identity, lines.map((l) => [l.name, l.unitPrice, l.quantity, l.discount])])
            // 同じ日に内容まで同じレシートが2枚あっても、2件として数える
            const ordinal = (seen.get(content) ?? 0) + 1
            seen.set(content, ordinal)
            receipts.push({
                key: createHash("sha256").update(content + "#" + ordinal).digest("hex"),
                date,
                company: company.trim(),
                store: store.trim(),
                storeName: [company.trim(), store.trim()].filter(Boolean).join(" "),
                phone: phone.trim() || null,
                total,
                items: toTaxIncluded(lines, total),
            })
        }
        lines = []
        current = null
    }
    if (lines.length > 0) throw new Error("ファイルが途中で切れています（最後のレシートの終わりの行がありません）")
    return receipts
}

export type SmartReceiptState = "new" | "imported" | "deleted" | "beforeStart"

/** 同じ日にすでに入っている、TSV以外のスマートレシートの取り込み（削除したものを含む） */
export interface ExistingSmartReceipt {
    date: string
    total: number
    deleted: boolean
}

/** `candidates` から合計が `total` になる組み合わせを、件数の少ないものから探す */
function findSubset<T extends { total: number }>(candidates: T[], total: number): T[] | null {
    for (let size = 1; size <= candidates.length; size += 1) {
        const pick = (start: number, left: number, rest: number): T[] | null => {
            if (left === 0) return rest === 0 ? [] : null
            for (let i = start; i <= candidates.length - left; i += 1) {
                const found = pick(i + 1, left - 1, rest - candidates[i].total)
                if (found) return [candidates[i], ...found]
            }
            return null
        }
        const found = pick(0, size, total)
        if (found) return found
    }
    return null
}

/**
 * 読み込んだレシートを、取り込めるかどうかに分ける。
 *
 * Zaim経由の取り込みは同じ日・同じ店の支払いを1件に合算するので、同じ日の中で合計が一致する組み合わせを探す。
 * **一致しない取り込みがある日は、残りも全部「取り込み済み」にする**（二重登録より取りこぼしを選ぶ）。
 */
export function judgeSmartReceipts(
    receipts: SmartReceipt[],
    known: ReadonlyMap<string, "imported" | "deleted">,
    existing: ExistingSmartReceipt[],
    startDate: string | null
): Map<string, SmartReceiptState> {
    const states = new Map<string, SmartReceiptState>()
    for (const receipt of receipts) {
        const state = known.get(receipt.key)
        if (state) states.set(receipt.key, state)
    }
    for (const date of new Set(existing.map((row) => row.date))) {
        let candidates = receipts.filter((receipt) => receipt.date === date && !states.has(receipt.key))
        let unmatched = false
        // 大きい取り込みから当てる（合算されたものを、小さい取り込みに分けて取られないように）
        for (const row of existing.filter((r) => r.date === date).sort((a, b) => b.total - a.total)) {
            const found = findSubset(candidates, row.total)
            if (!found) {
                unmatched = true
                continue
            }
            for (const receipt of found) states.set(receipt.key, row.deleted ? "deleted" : "imported")
            candidates = candidates.filter((receipt) => !found.includes(receipt))
        }
        if (unmatched) for (const receipt of candidates) states.set(receipt.key, "imported")
    }
    for (const receipt of receipts) {
        if (states.has(receipt.key)) continue
        states.set(receipt.key, startDate !== null && receipt.date >= startDate ? "new" : "beforeStart")
    }
    return states
}
