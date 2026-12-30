/**
 * 「対応付け設定」のテスト読み込み結果を、投資資産ごとの「反映される／されない（理由）」へ並べ直す（#2160）。
 * **純粋関数だけを置く**（クライアントコンポーネントから読む）。
 */
import { splitAliases, type ValuationSourceKey, type ZaimResolvedEntry, type ZaimResolveResult } from "./zaim-match"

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
        notReflected.push({ id: item.id, name: item.name, source, alias, reason: describeReason(item.id, hasAlias, source, result) })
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
