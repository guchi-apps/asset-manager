import type { ZaimHolding, ZaimSnapshot } from "./zaim-aide"
import {
    accountHoldingName,
    holdingRowName,
    oldestTimestamp,
    toMatchKey,
    type ZaimResolvedEntry,
} from "./zaim-match"

/**
 * 「対応付かなかった」保有銘柄を、アセットとしてまとめて登録する候補（#1726）。
 * **純粋関数だけを置く**（Prismaに依存させず、テストで取得結果を差し替えて確かめるため）。
 *
 * 決めたこと（Issueの「決めること」）:
 *
 * - **証券口座の合計をアセットとして持っている口座の銘柄は登録させない。** 銘柄を1件でも反映すると、
 *   残高一覧の口座合計は二重計上の防止で使われなくなる（`matchZaimSnapshot` の5.）。合計側のアセットは
 *   最後の値のまま止まり、銘柄と同じ金額を二重に数え続ける。銘柄ごとの管理へ切り替えるのは、
 *   合計のアセットを「Zaim対応付け設定」で自動取得から外し、評価額を0円にしてから（候補には理由とアセット名を出す。
 *   外しただけでは最後の値が残るが、そこまではこの判定では見ない）
 * - **同じ口座の同名銘柄（旧NISA・新NISAなど）は、合計を1つのアセットにする**（`口座名/銘柄名`）。
 *   表示順で分けて持つと、片方を全額売ったときに「対応付けの確認が必要」で止まる（#1724）。
 *   分けたい場合は、登録後に「Zaim対応付け設定」で同じ表示名を2つ目のアセットにも付ける
 * - 一部の行だけがすでに `口座名/銘柄名#N` で対応付いている場合は、残った行を `#N` のまま1件ずつ出す
 */
export interface ZaimHoldingCandidate {
    /** そのまま `valuationAlias` に入れる表記（`口座名/銘柄名` か `口座名/銘柄名#N`） */
    alias: string
    account: string
    /** 銘柄名 */
    holdingName: string
    /** 作るアセットの名前。銘柄名を基本に、他と重なるときだけ口座名を添える */
    categoryName: string
    amount: number
    /** 合算したZaimの行数。同名銘柄を1つにまとめたときだけ2以上 */
    rows: number
    lastUpdatedAt: string | null
    /** 口座の合計を反映しているアセット名。あれば登録できない（二重計上になる） */
    accountTotalCategory: string | null
    /** 名前の同じアセットがすでにある（手で作ったまま対応付けていない可能性がある） */
    sameNameCategory: string | null
}

/** アセット名の上限（`registerZaimBalancesAction` と同じ） */
export const CATEGORY_NAME_MAX_LENGTH = 50

/**
 * 口座の合計（残高一覧の行）をいま反映しているアセットを、口座の照合キーで引けるようにする。
 * `entries` は**自動取得の対象のカテゴリだけ**で解決した結果を渡す（対象外のアセットは合計を受け取っていない）。
 */
export function findAccountTotalCategories(
    snapshot: ZaimSnapshot,
    entries: readonly ZaimResolvedEntry[]
): Map<string, string> {
    const balanceKeys = new Set(snapshot.balances.map((balance) => toMatchKey(balance.name)))
    const result = new Map<string, string>()
    for (const entry of entries) {
        for (const source of entry.sources) {
            const key = toMatchKey(source)
            if (balanceKeys.has(key) && !result.has(key)) result.set(key, entry.categoryName)
        }
    }
    return result
}

function truncateName(name: string): string {
    return Array.from(name).slice(0, CATEGORY_NAME_MAX_LENGTH).join("")
}

interface Draft {
    alias: string
    account: string
    holdingName: string
    occurrence: number | null
    amount: number
    rows: number
    lastUpdatedAt: string | null
}

/**
 * 未対応の保有銘柄から登録の候補を作る。
 *
 * @param unmatched `resolveZaimEntries` の `unmatched`（すべてのカテゴリで解決したもの。
 *   自動取得から外しただけのアセットを未登録として出すと、同じ銘柄をもう1件作ってしまうため）
 * @param accountTotals `findAccountTotalCategories` の結果
 * @param existingCategoryNames 既存のアセット名
 */
export function buildZaimHoldingCandidates(
    snapshot: ZaimSnapshot,
    unmatched: readonly string[],
    accountTotals: ReadonlyMap<string, string>,
    existingCategoryNames: readonly string[]
): ZaimHoldingCandidate[] {
    const unmatchedNames = new Set(unmatched)

    // 口座+銘柄ごとに行をまとめる（Zaimの表示順を保つ）
    const groups = new Map<string, ZaimHolding[]>()
    for (const holding of snapshot.holdings) {
        const key = toMatchKey(accountHoldingName(holding))
        const list = groups.get(key)
        if (list) list.push(holding)
        else groups.set(key, [holding])
    }

    const drafts: Draft[] = []
    for (const rows of groups.values()) {
        const open = rows.filter((holding) => unmatchedNames.has(holdingRowName(holding)))
        if (open.length === 0) continue

        if (open.length === rows.length) {
            // 同名の行がすべて未対応なら、合計を1件にする
            drafts.push({
                alias: accountHoldingName(rows[0]),
                account: rows[0].account,
                holdingName: rows[0].name,
                occurrence: null,
                amount: rows.reduce((sum, holding) => sum + holding.amount, 0),
                rows: rows.length,
                lastUpdatedAt: rows.reduce<string | null>(
                    (oldest, holding) => oldestTimestamp(oldest, holding.lastUpdatedAt),
                    null
                ),
            })
            continue
        }

        // 一部の行だけが `#N` で対応付いている。残りの行は行単位のまま出す
        for (const holding of open) {
            drafts.push({
                alias: holdingRowName(holding),
                account: holding.account,
                holdingName: holding.name,
                occurrence: holding.occurrenceCount > 1 ? holding.occurrence : null,
                amount: holding.amount,
                rows: 1,
                lastUpdatedAt: holding.lastUpdatedAt,
            })
        }
    }

    // マイナス・0の銘柄は登録しない（投資資産に負債を入れない。#1617）
    const positive = drafts.filter((draft) => draft.amount > 0)

    const existingByKey = new Map<string, string>()
    for (const name of existingCategoryNames) {
        const key = toMatchKey(name)
        if (!existingByKey.has(key)) existingByKey.set(key, name)
    }
    // 銘柄名だけで区別できないもの（別口座の同じ銘柄・同じ銘柄の別の行）には口座名を添える
    const holdingNameCounts = new Map<string, number>()
    for (const draft of positive) {
        const key = toMatchKey(draft.holdingName)
        holdingNameCounts.set(key, (holdingNameCounts.get(key) ?? 0) + 1)
    }

    return positive.map((draft) => {
        const key = toMatchKey(draft.holdingName)
        const sameNameCategory = existingByKey.get(key) ?? null
        const ambiguous = (holdingNameCounts.get(key) ?? 0) > 1 || sameNameCategory !== null
        const suffix = draft.occurrence !== null ? `#${draft.occurrence}` : ""
        const categoryName = ambiguous
            ? `${draft.holdingName}（${draft.account}${suffix}）`
            : `${draft.holdingName}${suffix}`

        return {
            alias: draft.alias,
            account: draft.account,
            holdingName: draft.holdingName,
            categoryName: truncateName(categoryName),
            amount: draft.amount,
            rows: draft.rows,
            lastUpdatedAt: draft.lastUpdatedAt,
            accountTotalCategory: accountTotals.get(toMatchKey(draft.account)) ?? null,
            sameNameCategory,
        }
    })
}
