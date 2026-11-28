/**
 * 家計簿の一覧の絞り込み（Issue #819）。ホームの「要対応」の件数と、明細の絞り込みの件数を同じ判定にする。
 * サーバー・クライアントの両方から使うので、Prismaに依存させない。
 */
import { effectiveAdvanceTotal } from "@/lib/ledger-advances"
import { isFullPointPaymentEntry } from "@/lib/ledger-point-payment"

interface FilterableEntry {
    kind: string
    excludeFromTotals: boolean
    lines: { categoryId: number | null }[]
}

/** 品目のどれかがカテゴリ未設定の支出・収入（集計に含めないものは除く） */
export function isUncategorizedEntry(entry: FilterableEntry): boolean {
    if (entry.excludeFromTotals || (entry.kind !== "EXPENSE" && entry.kind !== "INCOME")) return false
    return entry.lines.length === 0 || entry.lines.some((l) => l.categoryId === null)
}

/** 品目のどれかが会社関係のカテゴリに属する支出・収入か。中分類は大分類の設定も見る（#1261） */
export function isWorkEntry(
    entry: { kind: string; lines: { categoryId: number | null }[] },
    categories: ReadonlyMap<number, { parentId: number | null; workRelated?: boolean }>
): boolean {
    if (entry.kind !== "EXPENSE" && entry.kind !== "INCOME") return false
    return entry.lines.some((l) => {
        if (l.categoryId == null) return false
        const category = categories.get(l.categoryId)
        if (!category) return false
        return category.workRelated === true || (category.parentId != null && categories.get(category.parentId)?.workRelated === true)
    })
}

/**
 * 口座を決めずに登録した支出（カード明細と確かめたときに口座が決まる。#859）。後払い（相手の名前がある支出。#880）と、
 * 全額をポイント・クーポンで払った支出（口座を持たない0円の支出。#1693）は含めない
 */
export function isUnassignedEntry(entry: {
    kind: string
    amount?: number
    fromAccountId: number | null
    counterparty?: string | null
    lines?: readonly { pointPayment?: boolean }[]
}): boolean {
    if (entry.amount !== undefined && isFullPointPaymentEntry({ ...entry, amount: entry.amount })) return false
    return entry.kind === "EXPENSE" && entry.fromAccountId == null && !entry.counterparty
}

interface TitledEntry {
    kind: string
    counterparty?: string | null
    toAccountId?: number | null
    place: string | null
    fromAccountName: string | null
    toAccountName: string | null
    lines: { name: string }[]
}

const KIND_LABELS: Record<string, string> = { EXPENSE: "支出", INCOME: "収入", TRANSFER: "振替", ADJUSTMENT: "残高調整", SETTLEMENT: "精算" }

/** 一覧に出す取引の名前。振替は「元 → 先」、残高調整は「口座 の残高調整」、精算は「相手から回収」「相手へ支払い」（#880） */
export function entryTitle(entry: TitledEntry): string {
    if (entry.kind === "TRANSFER") return `${entry.fromAccountName ?? "?"} → ${entry.toAccountName ?? "?"}`
    if (entry.kind === "ADJUSTMENT") return `${entry.toAccountName ?? entry.fromAccountName ?? "?"} の残高調整`
    if (entry.kind === "SETTLEMENT") return settlementTitle(entry)
    return entry.place || entry.lines[0]?.name || KIND_LABELS[entry.kind] || "取引"
}

/** 精算の取引の名前（「田中さんから回収」「佐藤さんへ支払い」。#880） */
export function settlementTitle(entry: { counterparty?: string | null; toAccountId?: number | null }): string {
    const name = entry.counterparty ?? "?"
    return entry.toAccountId != null ? `${name}から回収` : `${name}へ支払い`
}

/* ───────────── 明細タイムライン（Issue #855） ───────────── */

interface TotalableEntry {
    kind: string
    status: string
    amount: number
    excludeFromTotals: boolean
    /** 立て替えた分（#880）。自分の支出から外す */
    advances?: readonly { amount: number }[]
}

/**
 * その日の支出の合計。画面上部の支出（`lib/ledger-summary.ts` の `summarizeLedger`）と同じ条件で数える:
 * 照合待ち・集計に含めない・振替・残高調整・収入は入れない。反映待ち（カード明細の到着待ち）は支出に含める。
 */
export function dayExpenseTotal(entries: readonly TotalableEntry[]): number {
    let total = 0
    for (const e of entries) {
        if (e.kind !== "EXPENSE" || e.status === "MATCH_PENDING" || e.excludeFromTotals) continue
        const advanced = (e.advances ?? []).reduce((acc, a) => acc + a.amount, 0)
        total += e.amount - effectiveAdvanceTotal(e.amount, advanced)
    }
    return total
}

/** 一覧の取引を、今日より後（今後の予定。一覧では折りたたむ。#1677）と今日まで分ける。並び順は保つ */
export function splitFutureEntries<T extends { date: string }>(entries: readonly T[], today: string): { future: T[]; current: T[] } {
    const future: T[] = []
    const current: T[] = []
    for (const entry of entries) (entry.date > today ? future : current).push(entry)
    return { future, current }
}

export interface CategoryNode {
    id: number
    name: string
    parentId: number | null
}

/** 品目のカテゴリを「大分類 › 中分類」の文字にする。親が無い（大分類だけ）ものはその名前、見つからなければ null */
export function categoryPathText(categoryId: number | null, categories: ReadonlyMap<number, CategoryNode>): string | null {
    if (categoryId == null) return null
    const category = categories.get(categoryId)
    if (!category) return null
    const parent = category.parentId != null ? categories.get(category.parentId) : undefined
    return parent ? `${parent.name} › ${category.name}` : category.name
}

/**
 * 1件の分類の表示。代表（先頭）の品目の「大分類 › 中分類」を出し、品目が複数なら「 他」を付ける。
 * 先頭の品目がカテゴリ未設定なら未分類（`uncategorized: true`）。
 */
export function entryCategoryText(
    lines: readonly { categoryId: number | null }[],
    categories: ReadonlyMap<number, CategoryNode>
): { text: string; uncategorized: boolean } {
    const first = lines[0]?.categoryId ?? null
    const path = categoryPathText(first, categories)
    if (!path) return { text: "未分類", uncategorized: true }
    return { text: lines.length > 1 ? `${path} 他` : path, uncategorized: false }
}

/** 一覧に出す口座の名前。短縮名があればそれ、無ければ正式名を `max` 文字で省略する */
export function accountDisplayName(account: { name: string; shortName: string | null } | null | undefined, max = 10): string {
    if (!account) return "?"
    const short = account.shortName?.trim()
    if (short) return short
    const chars = [...account.name]
    return chars.length > max ? `${chars.slice(0, max).join("")}…` : account.name
}

const ACCOUNT_DOT_COLORS = ["#2563eb", "#0d9488", "#ca8a04", "#7c3aed", "#db2777", "#16a34a", "#ea580c", "#0891b2"]

/** 口座の編集で選べる色の候補（#863）。これ以外もカラーピッカーで選べる */
export const ACCOUNT_COLOR_PRESETS = [
    "#ef4444",
    "#f97316",
    "#ca8a04",
    "#16a34a",
    "#0d9488",
    "#0891b2",
    "#2563eb",
    "#4f46e5",
    "#7c3aed",
    "#db2777",
    "#78716c",
    "#18181b",
] as const

/** 口座の印の色。口座に色が設定されていればそれ、無ければ口座IDで決める（同じ口座はいつも同じ色） */
export function accountDotColor(accountId: number | null, color?: string | null): string {
    if (color) return color
    if (accountId == null) return "#9ca3af"
    return ACCOUNT_DOT_COLORS[Math.abs(accountId) % ACCOUNT_DOT_COLORS.length]
}
