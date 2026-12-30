/**
 * 「投資資産の取得元」の取得結果を、投資資産ごとの「反映される／されない（理由）」へ並べ直す（#2160）。
 * **純粋関数だけを置く**（クライアントコンポーネントから読む）。
 */
import type { ZaimSnapshot } from "./zaim-aide"
import { accountHoldingName, splitAliases, toMatchKey, type ValuationSourceKey, type ZaimResolvedEntry, type ZaimResolveResult } from "./zaim-match"

export interface TestViewItem {
    id: number
    name: string
    isValuationTarget: boolean | null
    valuationSource: ValuationSourceKey
    valuationAlias: string | null
    moneyForwardAlias: string | null
}

export type TestViewSourceResult =
    | ({ success: true; freshness: { empty: boolean } } & Pick<
          ZaimResolveResult,
          "entries" | "needsReview" | "shadowed" | "missing"
      >)
    | { success: false; error: string }

export const SOURCE_LABELS: Record<ValuationSourceKey, string> = { ZAIM: "Zaim", MONEYFORWARD: "ME" }

/** その資産が取り込みに使っている側の名前 */
export function activeAlias(item: TestViewItem): string {
    return ((item.valuationSource === "MONEYFORWARD" ? item.moneyForwardAlias : item.valuationAlias) ?? "").trim()
}

export interface ReflectedRow {
    id: number
    name: string
    source: ValuationSourceKey
    entry: ZaimResolvedEntry
}

export interface NotReflectedRow {
    id: number
    name: string
    source: ValuationSourceKey
    alias: string
    reason: string
    /** 利用者が直せる未反映か。取得元を読めていないもの・Zaimの名前が無い手入力の資産は false（#2175） */
    actionable: boolean
}

/**
 * 対象の資産を全件、反映される／されないのどちらかへ振り分ける。
 * 並び順は画面の並び（`items` の順）のまま。
 */
export function buildTestRows(
    items: readonly TestViewItem[],
    results: Record<ValuationSourceKey, TestViewSourceResult>
): { reflected: ReflectedRow[]; notReflected: NotReflectedRow[] } {
    const reflected: ReflectedRow[] = []
    const notReflected: NotReflectedRow[] = []

    for (const item of items) {
        if (!item.isValuationTarget) continue
        const source = item.valuationSource
        const result = results[source]
        const alias = activeAlias(item)
        const hasAlias = splitAliases(alias).length > 0
        const entry = result.success && hasAlias ? result.entries.find((e) => e.categoryId === item.id) : undefined

        if (entry) {
            reflected.push({ id: item.id, name: item.name, source, entry })
            continue
        }
        // MEは取得元に選んだ時点で名前が要る（定期実行も見送りに数える）。Zaimで名前が無いのは手入力の資産
        const actionable = result.success && !result.freshness.empty && (hasAlias || source === "MONEYFORWARD")
        notReflected.push({ id: item.id, name: item.name, source, alias, reason: describeReason(item.id, hasAlias, source, result), actionable })
    }

    return { reflected, notReflected }
}

function describeReason(
    id: number,
    hasAlias: boolean,
    source: ValuationSourceKey,
    result: TestViewSourceResult
): string {
    const label = SOURCE_LABELS[source]
    if (!result.success) return `取得に失敗しました（${label}を読み込めていません）`
    if (!hasAlias) return "名前が未設定です"
    if (result.freshness.empty) return `${label}の読み取り結果がまだありません`
    const review = result.needsReview.find((group) => group.categories.some((c) => c.categoryId === id))
    if (review) {
        return `要確認: 「${review.name}」は${review.expectedRows}件の指定に対して${review.foundRows}件しかありません`
    }
    if (result.shadowed.some((c) => c.categoryId === id)) return "内訳を別の資産が使っているため、合計は反映しません"
    if (result.missing.some((c) => c.categoryId === id)) return `この名前が${label}に見つかりません`
    // 残高か銘柄の一覧が空の取得結果では「見つからない」を判定できないので、名前の間違いも含めて案内する（#2167）
    return `反映できません。名前が${label}の表示と合っているか、同じ名前をほかの資産にも設定していないか確認してください`
}

/** `valuationAlias`・`moneyForwardAlias`（`VARCHAR(191)`）に入る文字数 */
export const ALIAS_MAX_LENGTH = 191
const ALIAS_SEPARATOR = /[,、|]/

export interface SourceOption {
    /** 名前欄へ入れる表記 */
    name: string
    amount: number
    /** 同じ名前の行が複数ある銘柄の行数。合計で出す */
    rows: number
}

/** 取得できている項目。銘柄（`口座名/銘柄名`）の後に、口座の残高を並べる */
export function listSourceOptions(snapshot: Pick<ZaimSnapshot, "balances" | "holdings">): SourceOption[] {
    const options = new Map<string, SourceOption>()
    for (const holding of snapshot.holdings) {
        const name = accountHoldingName(holding)
        const current = options.get(toMatchKey(name))
        if (!current) options.set(toMatchKey(name), { name, amount: holding.amount, rows: 1 })
        else {
            current.amount += holding.amount
            current.rows += 1
        }
    }
    for (const balance of snapshot.balances) {
        const key = toMatchKey(balance.name)
        if (!options.has(key)) options.set(key, { name: balance.name, amount: balance.amount, rows: 1 })
    }
    return [...options.values()]
}

const aliasParts = (alias: string | null) => (alias ?? "").split(ALIAS_SEPARATOR).map((part) => part.trim()).filter(Boolean)

/** 名前欄にその項目が登録されているか */
export function hasAliasName(alias: string | null, name: string): boolean {
    return splitAliases(alias).includes(toMatchKey(name))
}

/** 項目を押したときの名前欄。登録済みなら外し、無ければ足す。足せないときは理由を返す */
export function toggleAliasName(alias: string | null, name: string): { alias: string | null } | { error: string } {
    const key = toMatchKey(name)
    const parts = aliasParts(alias)
    const rest = parts.filter((part) => toMatchKey(part) !== key)
    if (rest.length !== parts.length) return { alias: rest.join(",") || null }
    if (ALIAS_SEPARATOR.test(name)) return { error: "名前に区切り文字（, 、 |）を含むため登録できません" }
    const next = [...parts, name].join(",")
    if ([...next].length > ALIAS_MAX_LENGTH) return { error: `名前欄の上限（${ALIAS_MAX_LENGTH}文字）を超えるため追加できません` }
    return { alias: next }
}
