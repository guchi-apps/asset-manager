/**
 * 家計簿の期間ごとの集計（Issue #815）。
 *
 * - 支出・収入は「集計に含めない」を除いた支出・収入の取引だけを足す。
 * - 反映待ち（カード明細との対応がまだ）の支出も支出に含め、別に「うち反映待ち」を出す（#814の方針）。
 * - 振替は収支に入れない。証券口座への振替だけ「投資へ」として別に出す。
 * - 残高調整は収支に入れず、増減を別枠で出す。
 * - 照合待ち（MATCH_PENDING。#818）は、同じ支払いか決まるまで収支にもカテゴリ別にも入れない。
 * - カテゴリ別は品目（`LedgerLine`）単位で数える。品目の無い取引は全額を未分類にする。
 * - 「特別な支出」の印（#835）が付いた取引も期間の支出・収入に含め、別に「うち特別な支出」を出す。
 *   月の推移・平均ではこれを除く（`regularExpense`）。
 * - 「会社関係を除いて見る」（#835）では、会社関係のカテゴリ（大分類に付けた属性は中分類にも効く）の品目を
 *   支出・収入から外す。
 * - 立て替えた分（#880）は自分の支出に入れない。品目は取引の全額を表すので、自分の分の割合で縮めて数え、
 *   立て替えた分は別に「立替分」として出す。精算（回収・支払い）は収支に入れない。
 * - 賞与（収入カテゴリ「賞与」。#1750）は収入に含め、別に `incomeBonus` を出す。除いて見せるかは画面が決める。
 */
import { effectiveAdvanceTotal, scaleLinesToOwn } from "@/lib/ledger-advances"

export type SummaryEntryKind = "EXPENSE" | "INCOME" | "TRANSFER" | "ADJUSTMENT" | "SETTLEMENT"

export interface SummaryLine {
    amount: number
    categoryId: number | null
}

export interface SummaryEntry {
    kind: SummaryEntryKind
    status: "CONFIRMED" | "PENDING_STATEMENT" | "MATCH_PENDING"
    amount: number
    excludeFromTotals: boolean
    toAccountId: number | null
    /** 入金先の口座の役割（`LedgerAccountKind`）。証券なら「投資へ」に数える */
    toAccountKind: string | null
    /** 特別な支出（#835） */
    special?: boolean
    /** 立て替えた金額の合計（#880）。支出だけが持つ */
    advanceTotal?: number
    lines: readonly SummaryLine[]
}

export interface SummaryCategory {
    id: number
    name: string
    parentId: number | null
    order: number
    /** 会社関係（#835） */
    workRelated?: boolean
}

export interface SummaryOptions {
    /** 会社関係のカテゴリの品目を支出・収入から外す（#835） */
    excludeWork?: boolean
}

export interface CategoryTotal {
    /** 未分類は null */
    id: number | null
    name: string
    amount: number
    /** カテゴリ画面の並び順（未分類は最後。#935） */
    order: number
    children: { id: number | null; name: string; amount: number; order: number }[]
}

export interface LedgerSummary {
    expense: number
    expensePending: number
    expensePendingCount: number
    /** 照合待ち（同じ支払いか人が決めるまで集計に入れない。#818） */
    matchPending: number
    matchPendingCount: number
    income: number
    /** 収入 − 支出 */
    balance: number
    toSavings: number
    adjustmentIncrease: number
    adjustmentDecrease: number
    /** 集計に含めないにした支出・収入の合計（参考） */
    excluded: number
    /**
     * `excluded` の内訳（#979）。立替分・「会社関係を除く」を通したあとの自分の分。
     * 支出・収入には入れない。スマートレシート・ポイントなど二重計上の取引が混ざる
     */
    excludedExpense: number
    excludedIncome: number
    /** 支出のうち特別な支出（#835） */
    expenseSpecial: number
    expenseSpecialCount: number
    /** 収入のうち特別な印の付いたもの（引越し費用の精算など。#835） */
    incomeSpecial: number
    /** 収入のうちカテゴリ「賞与」の品目（#1750） */
    incomeBonus: number
    /** 「会社関係を除いて見る」で外した支出・収入（#835） */
    workExpense: number
    workIncome: number
    /** 支出から外した立替分（#880） */
    advanced: number
    expenseByCategory: CategoryTotal[]
    /** `expenseByCategory` のうち特別な支出（#835）の分。通常の支出だけを見たいときに引く */
    expenseSpecialByCategory: CategoryTotal[]
    incomeByCategory: CategoryTotal[]
}

/** 並び順を持たない行（未分類・中分類なし）を最後に置くための値 */
const LAST_ORDER = Number.MAX_SAFE_INTEGER

export const UNCATEGORIZED_LABEL = "未分類"
/** 大分類に直接付けた品目を、中分類の並びで見せるときの名前 */
export const DIRECT_LABEL = "（中分類なし）"

/** 品目のカテゴリを、カテゴリ別の集計の大分類のキー（`"<id>"`、未分類・不明は `"none"`）にする（#1757） */
export function topCategoryKeyOf(categories: ReadonlyMap<number, SummaryCategory>, categoryId: number | null): string {
    const category = categoryId != null ? categories.get(categoryId) : undefined
    const parent = category?.parentId != null ? categories.get(category.parentId) : undefined
    const top = parent ?? category
    return top ? String(top.id) : "none"
}

/**
 * `summarizeLedger` がカテゴリ別の金額に数える品目（#1757）。数えない取引（照合待ち・集計外・振替・調整・精算）は null。
 * 品目の無い取引は `emptyLine` の1行として、立て替えのある支出は自分の分へ縮めて返す。
 * カテゴリの詳細（支払い先・最近の取引）を、カテゴリ別の推移と同じ規則で数えるために使う。
 */
export function countedLines<L extends SummaryLine>(
    entry: Omit<SummaryEntry, "lines"> & { lines: readonly L[] },
    emptyLine: (amount: number) => L
): L[] | null {
    if (entry.status === "MATCH_PENDING" || entry.excludeFromTotals) return null
    if (entry.kind !== "EXPENSE" && entry.kind !== "INCOME") return null
    const lines: L[] = entry.lines.length > 0 ? [...entry.lines] : [emptyLine(entry.amount)]
    if (entry.kind === "EXPENSE" && entry.advanceTotal) {
        return scaleLinesToOwn(lines, entry.amount - effectiveAdvanceTotal(entry.amount, entry.advanceTotal))
    }
    return lines
}

function addToBreakdown(
    breakdown: Map<string, CategoryTotal>,
    categories: Map<number, SummaryCategory>,
    line: SummaryLine
): void {
    const category = line.categoryId != null ? categories.get(line.categoryId) : undefined
    const parent = category?.parentId != null ? categories.get(category.parentId) : undefined
    const top = parent ?? category
    const topKey = top ? String(top.id) : "none"
    let total = breakdown.get(topKey)
    if (!total) {
        total = {
            id: top?.id ?? null,
            name: top?.name ?? UNCATEGORIZED_LABEL,
            amount: 0,
            order: top?.order ?? LAST_ORDER,
            children: [],
        }
        breakdown.set(topKey, total)
    }
    total.amount += line.amount
    if (!top) return
    const childId = parent ? category!.id : null
    const childName = parent ? category!.name : DIRECT_LABEL
    let child = total.children.find((c) => c.id === childId)
    if (!child) {
        child = { id: childId, name: childName, amount: 0, order: parent ? category!.order : LAST_ORDER }
        total.children.push(child)
    }
    child.amount += line.amount
}

function sortBreakdown(
    breakdown: Map<string, CategoryTotal>,
    categories: Map<number, SummaryCategory>
): CategoryTotal[] {
    const orderOf = (id: number | null) => (id == null ? Number.MAX_SAFE_INTEGER : categories.get(id)?.order ?? 0)
    const result = [...breakdown.values()]
    // 金額の大きい順。同額なら並び順
    result.sort((a, b) => b.amount - a.amount || orderOf(a.id) - orderOf(b.id))
    for (const total of result) {
        total.children.sort((a, b) => b.amount - a.amount || orderOf(a.id) - orderOf(b.id))
    }
    return result
}

/**
 * カテゴリ別の表示用に、カテゴリ画面の並び順へ並べ直す（#935）。金額順の集計結果は変えない。
 * 同じ並び順なら id 順、未分類・中分類なしは最後。
 */
export function sortByCategoryOrder(totals: readonly CategoryTotal[]): CategoryTotal[] {
    const byOrder = <T extends { id: number | null; order: number }>(a: T, b: T) =>
        a.order - b.order || (a.id ?? Infinity) - (b.id ?? Infinity)
    return [...totals].sort(byOrder).map((t) => ({ ...t, children: [...t.children].sort(byOrder) }))
}

/**
 * カテゴリ別の合計を、`months` か月ぶんの月平均にする（Issue #1230）。円未満は四捨五入。
 * 中分類は持たせない（大分類だけで比べる）。`months` が 1 未満なら空にする。
 */
export function averageCategoryTotals(totals: readonly CategoryTotal[], months: number): CategoryTotal[] {
    if (!(months >= 1)) return []
    return totals.map((t) => ({ ...t, amount: Math.round(t.amount / months), children: [] }))
}

/** 会社関係のカテゴリか。中分類は大分類の属性も見る */
export function isWorkCategory(categories: ReadonlyMap<number, SummaryCategory>, categoryId: number | null): boolean {
    if (categoryId == null) return false
    const category = categories.get(categoryId)
    if (!category) return false
    if (category.workRelated) return true
    return category.parentId != null && categories.get(category.parentId)?.workRelated === true
}

/** 賞与とみなす収入カテゴリの名前（#1750）。改名すると賞与として数えなくなる */
export const BONUS_CATEGORY_NAME = "賞与"

/** 賞与のカテゴリか。「賞与」の下の中分類も賞与に数える */
export function isBonusCategory(categories: ReadonlyMap<number, SummaryCategory>, categoryId: number | null): boolean {
    if (categoryId == null) return false
    const category = categories.get(categoryId)
    if (!category) return false
    if (category.name === BONUS_CATEGORY_NAME) return true
    return category.parentId != null && categories.get(category.parentId)?.name === BONUS_CATEGORY_NAME
}

/** 月の推移・平均に使う支出（特別な支出を除く。#835） */
export function regularExpense(summary: LedgerSummary): number {
    return summary.expense - summary.expenseSpecial
}

export function summarizeLedger(
    entries: readonly SummaryEntry[],
    categoryList: readonly SummaryCategory[],
    options: SummaryOptions = {}
): LedgerSummary {
    const categories = new Map(categoryList.map((c) => [c.id, c]))
    const expenseBreakdown = new Map<string, CategoryTotal>()
    const incomeBreakdown = new Map<string, CategoryTotal>()
    const expenseSpecialBreakdown = new Map<string, CategoryTotal>()
    const summary: LedgerSummary = {
        expense: 0,
        expensePending: 0,
        expensePendingCount: 0,
        matchPending: 0,
        matchPendingCount: 0,
        income: 0,
        balance: 0,
        toSavings: 0,
        adjustmentIncrease: 0,
        adjustmentDecrease: 0,
        excluded: 0,
        excludedExpense: 0,
        excludedIncome: 0,
        expenseSpecial: 0,
        expenseSpecialCount: 0,
        incomeSpecial: 0,
        incomeBonus: 0,
        workExpense: 0,
        workIncome: 0,
        advanced: 0,
        expenseByCategory: [],
        expenseSpecialByCategory: [],
        incomeByCategory: [],
    }

    for (const entry of entries) {
        if (entry.status === "MATCH_PENDING") {
            summary.matchPending += entry.amount
            summary.matchPendingCount += 1
            continue
        }
        // 精算（立て替えの回収・後払いの支払い。#880）は口座の残高だけを動かす
        if (entry.kind === "SETTLEMENT") continue
        if (entry.kind === "TRANSFER") {
            if (entry.toAccountKind === "SECURITIES" && !entry.excludeFromTotals) summary.toSavings += entry.amount
            continue
        }
        if (entry.kind === "ADJUSTMENT") {
            // 入金先に口座がある調整は残高を増やしたもの、出金元にあるものは減らしたもの
            if (entry.toAccountId != null) summary.adjustmentIncrease += entry.amount
            else summary.adjustmentDecrease += entry.amount
            continue
        }
        if (entry.excludeFromTotals) {
            summary.excluded += entry.amount
            // 「集計外も含める」表示用（#979）。立替・会社関係の除外は通常の集計と同じ扱いにする
            let own = entry.amount
            let ownLines: readonly SummaryLine[] = entry.lines.length > 0 ? entry.lines : [{ amount: entry.amount, categoryId: null }]
            if (entry.kind === "EXPENSE" && entry.advanceTotal) {
                own = entry.amount - effectiveAdvanceTotal(entry.amount, entry.advanceTotal)
                ownLines = scaleLinesToOwn(ownLines, own)
            }
            if (options.excludeWork) {
                own = ownLines.filter((line) => !isWorkCategory(categories, line.categoryId)).reduce((sum, line) => sum + line.amount, 0)
            }
            if (entry.kind === "EXPENSE") summary.excludedExpense += own
            else summary.excludedIncome += own
            continue
        }
        let lines: readonly SummaryLine[] = entry.lines.length > 0 ? entry.lines : [{ amount: entry.amount, categoryId: null }]
        let amount = entry.amount
        if (entry.kind === "EXPENSE" && entry.advanceTotal) {
            const advanced = effectiveAdvanceTotal(entry.amount, entry.advanceTotal)
            summary.advanced += advanced
            amount = entry.amount - advanced
            lines = scaleLinesToOwn(lines, amount)
            if (amount === 0) continue
        }
        if (options.excludeWork) {
            const kept = lines.filter((line) => !isWorkCategory(categories, line.categoryId))
            if (kept.length < lines.length) {
                const keptAmount = kept.reduce((sum, line) => sum + line.amount, 0)
                if (entry.kind === "EXPENSE") summary.workExpense += amount - keptAmount
                else summary.workIncome += amount - keptAmount
                lines = kept
                amount = keptAmount
                if (kept.length === 0) continue
            }
        }
        if (entry.kind === "EXPENSE") {
            summary.expense += amount
            if (entry.status === "PENDING_STATEMENT") {
                summary.expensePending += amount
                summary.expensePendingCount += 1
            }
            if (entry.special) {
                summary.expenseSpecial += amount
                summary.expenseSpecialCount += 1
            }
            for (const line of lines) {
                addToBreakdown(expenseBreakdown, categories, line)
                if (entry.special) addToBreakdown(expenseSpecialBreakdown, categories, line)
            }
        } else {
            summary.income += amount
            if (entry.special) summary.incomeSpecial += amount
            for (const line of lines) {
                if (isBonusCategory(categories, line.categoryId)) summary.incomeBonus += line.amount
                addToBreakdown(incomeBreakdown, categories, line)
            }
        }
    }

    summary.balance = summary.income - summary.expense
    summary.expenseByCategory = sortBreakdown(expenseBreakdown, categories)
    summary.expenseSpecialByCategory = sortBreakdown(expenseSpecialBreakdown, categories)
    summary.incomeByCategory = sortBreakdown(incomeBreakdown, categories)
    return summary
}
