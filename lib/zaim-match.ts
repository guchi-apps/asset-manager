import type { ZaimHolding, ZaimSnapshot } from "./zaim-aide"

/**
 * 照合用キー。ZaimのDOMは名称の途中で要素が分かれ「楽天カー ド」のように
 * 空白・改行が混ざるため、空白を完全に除去した文字列で突き合わせる。
 */
export function toMatchKey(text: string): string {
    return text.replace(/\s+/g, "")
}

/** 証券銘柄を口座ごとに区別するための区切り文字（例: `SBI証券/eMAXIS Slim 全世界株式`） */
export const ACCOUNT_NAME_SEPARATOR = "/"

/** 同一口座内の同名銘柄を出現順で区別するための接尾辞（例: `SBI証券/オルカン#2`） */
export const OCCURRENCE_PREFIX = "#"

export interface ZaimMatchedEntry {
    /** 一致した valuationAlias の照合キー */
    aliasKey: string
    /** 画面表示・ログ用の名称 */
    name: string
    amount: number
    /**
     * 反映元の行のうち、もっとも古い最終更新（ISO8601）。連携していない行だけなら null。
     * 合算した1件でも古ければ合計そのものが古いため、いちばん古い値を代表にする。
     */
    lastUpdatedAt: string | null
}

/**
 * 2つの最終更新のうち古い方を返す。null（連携していない行）は判断材料にならないため無視する。
 * 手入力の口座しか含まないまとまりは null のままになり、鮮度による除外の対象にならない。
 */
export function oldestTimestamp(a: string | null, b: string | null): string | null {
    if (!a) return b
    if (!b) return a

    // 文字列の大小では比較しない。AIDEは「+09:00」付きで返すが、形が変わっても壊れないようにする。
    const left = Date.parse(a)
    const right = Date.parse(b)
    if (Number.isNaN(left)) return b
    if (Number.isNaN(right)) return a
    return left <= right ? a : b
}

export interface ZaimMatchResult {
    matched: ZaimMatchedEntry[]
    /** どの valuationAlias にも一致しなかった項目。alias にそのまま貼れる表記で返す。 */
    unmatched: string[]
    /** 内訳を反映済みのため使わなかった合計の照合キー（二重計上の防止） */
    shadowed: string[]
}

/** 口座単位の名称（同名行がある場合はその合計を指す） */
export function accountHoldingName(holding: ZaimHolding): string {
    return `${holding.account}${ACCOUNT_NAME_SEPARATOR}${holding.name}`
}

/** 行単位の名称。同名行が複数ある場合だけ出現順の接尾辞を付ける。 */
export function holdingRowName(holding: ZaimHolding): string {
    const base = accountHoldingName(holding)
    return holding.occurrenceCount > 1 ? `${base}${OCCURRENCE_PREFIX}${holding.occurrence}` : base
}

/**
 * 取得結果を valuationAlias の照合キーへ突き合わせる。
 *
 * 優先順位は次のとおり。
 * 1. `口座名/銘柄名#N` — 同一口座内で同名の銘柄を、表示順のN行目として指定する
 *    （Zaimは旧NISA・新NISA等の口座区分を表示しないため、順番でしか区別できない）
 * 2. `口座名/銘柄名` — その口座の同名銘柄の合計。証券口座ごとに分けて管理する場合
 * 3. `銘柄名` — 口座をまたいだ同名銘柄の合計。1カテゴリにまとめる場合
 * 4. 残高一覧の名称 — 銀行・電子マネー等、および銘柄を反映していない証券口座の合計
 *
 * 同じ金額を二重に計上しないよう、上位で消費された行を含むまとまりは下位の候補から除外する。
 */
export function matchZaimSnapshot(
    snapshot: ZaimSnapshot,
    aliasKeys: Iterable<string>
): ZaimMatchResult {
    const keys = new Set(aliasKeys)
    const matched: ZaimMatchedEntry[] = []
    const unmatched: string[] = []
    const shadowed: string[] = []
    const usedKeys = new Set<string>()
    // 銘柄を反映済みの証券口座。残高一覧側の口座合計と二重計上しないために記録する。
    const consumedAccounts = new Set<string>()
    const consumed = snapshot.holdings.map(() => false)

    const accountKeyOf = (holding: ZaimHolding) => toMatchKey(accountHoldingName(holding))
    const nameKeyOf = (holding: ZaimHolding) => toMatchKey(holding.name)

    // 1. 行単位（`口座名/銘柄名#N`）
    snapshot.holdings.forEach((holding, index) => {
        const name = `${accountHoldingName(holding)}${OCCURRENCE_PREFIX}${holding.occurrence}`
        const key = toMatchKey(name)
        if (!keys.has(key) || usedKeys.has(key)) return

        usedKeys.add(key)
        consumed[index] = true
        consumedAccounts.add(toMatchKey(holding.account))
        matched.push({
            aliasKey: key,
            name,
            amount: holding.amount,
            lastUpdatedAt: holding.lastUpdatedAt,
        })
    })

    // 行単位で一部でも消費された「口座+銘柄」は、合計側の候補から外す（二重計上の防止）
    const pinnedAccountKeys = new Set<string>()
    snapshot.holdings.forEach((holding, index) => {
        if (consumed[index]) pinnedAccountKeys.add(accountKeyOf(holding))
    })

    // 2. 口座単位（`口座名/銘柄名`）
    const consumedNameKeys = new Set<string>()
    const accountTotals = new Map<
        string,
        {
            name: string
            amount: number
            indexes: number[]
            account: string
            lastUpdatedAt: string | null
        }
    >()
    snapshot.holdings.forEach((holding, index) => {
        if (consumed[index]) return
        const key = accountKeyOf(holding)
        if (pinnedAccountKeys.has(key)) return

        const current = accountTotals.get(key)
        if (current) {
            current.amount += holding.amount
            current.indexes.push(index)
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, holding.lastUpdatedAt)
            return
        }
        accountTotals.set(key, {
            name: accountHoldingName(holding),
            amount: holding.amount,
            indexes: [index],
            account: holding.account,
            lastUpdatedAt: holding.lastUpdatedAt,
        })
    })

    for (const [key, total] of accountTotals) {
        if (!keys.has(key) || usedKeys.has(key)) continue

        usedKeys.add(key)
        for (const index of total.indexes) {
            consumed[index] = true
            consumedNameKeys.add(nameKeyOf(snapshot.holdings[index]))
        }
        consumedAccounts.add(toMatchKey(total.account))
        matched.push({
            aliasKey: key,
            name: total.name,
            amount: total.amount,
            lastUpdatedAt: total.lastUpdatedAt,
        })
    }

    // 上位で消費された銘柄は、銘柄名だけのaliasで合算しない（何を指すか曖昧になるため）
    snapshot.holdings.forEach((holding, index) => {
        if (consumed[index]) consumedNameKeys.add(nameKeyOf(holding))
    })

    // 3. 銘柄単位（`銘柄名`）
    const nameTotals = new Map<
        string,
        {
            name: string
            amount: number
            indexes: number[]
            accounts: string[]
            lastUpdatedAt: string | null
        }
    >()
    snapshot.holdings.forEach((holding, index) => {
        if (consumed[index]) return
        const key = nameKeyOf(holding)
        if (consumedNameKeys.has(key)) return

        const current = nameTotals.get(key)
        if (current) {
            current.amount += holding.amount
            current.indexes.push(index)
            current.accounts.push(holding.account)
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, holding.lastUpdatedAt)
            return
        }
        nameTotals.set(key, {
            name: holding.name,
            amount: holding.amount,
            indexes: [index],
            accounts: [holding.account],
            lastUpdatedAt: holding.lastUpdatedAt,
        })
    })

    for (const [key, total] of nameTotals) {
        if (!keys.has(key) || usedKeys.has(key)) continue

        usedKeys.add(key)
        for (const index of total.indexes) consumed[index] = true
        for (const account of total.accounts) consumedAccounts.add(toMatchKey(account))
        matched.push({
            aliasKey: key,
            name: total.name,
            amount: total.amount,
            lastUpdatedAt: total.lastUpdatedAt,
        })
    }

    // 4. どの alias にも一致しなかった銘柄は、そのまま alias に貼れる表記で報告する
    snapshot.holdings.forEach((holding, index) => {
        if (!consumed[index]) unmatched.push(holdingRowName(holding))
    })

    // 5. 残高一覧
    for (const balance of snapshot.balances) {
        const key = toMatchKey(balance.name)
        // 銘柄を反映済みの証券口座は、合計を足すと同じ資産を二重に数えることになる。
        if (consumedAccounts.has(key)) {
            if (keys.has(key) && !usedKeys.has(key)) shadowed.push(key)
            continue
        }

        if (keys.has(key) && !usedKeys.has(key)) {
            usedKeys.add(key)
            matched.push({
                aliasKey: key,
                name: balance.name,
                amount: balance.amount,
                lastUpdatedAt: balance.lastUpdatedAt,
            })
            continue
        }
        unmatched.push(balance.name)
    }

    return { matched, unmatched, shadowed }
}

export interface ZaimAliasCategory {
    id: number
    name: string
    valuationAlias: string | null
}

/** 評価額の取得元。Prismaの `ValuationSource` と同じ値を使う */
export type ValuationSourceKey = "ZAIM" | "MONEYFORWARD"

export interface SourcedAliasCategory extends ZaimAliasCategory {
    /** 省略時はZaim */
    valuationSource?: ValuationSourceKey
    moneyForwardAlias?: string | null
}

export interface SourceResolveResult extends ZaimResolveResult {
    /** 取得元がこの口なのに、その名称が未入力のカテゴリ（MEのみ） */
    aliasMissing: ZaimCategoryRef[]
}

/**
 * 取得元1つぶんの対応付け（Issue #2129）。
 *
 * **対応付けは全カテゴリの名称で行い、結果だけを取得元で絞る。** 先に絞ると、同じ名称を分け合う
 * カテゴリの片方が別の取得元へ移ったときに、残った側へ全行の合計が入る（二重計上）。
 * 移ったカテゴリは、元の取得元の名称を持ち続けるかぎりその行を使い続ける。
 */
export function resolveEntriesForSource(
    categories: SourcedAliasCategory[],
    snapshot: ZaimSnapshot,
    source: ValuationSourceKey
): SourceResolveResult {
    const targets = categories.map((category) => ({
        id: category.id,
        name: category.name,
        valuationAlias: source === "ZAIM" ? category.valuationAlias : (category.moneyForwardAlias ?? null),
    }))
    const resolved = resolveZaimEntries(targets, snapshot)
    const own = categories.filter((category) => (category.valuationSource ?? "ZAIM") === source)
    const ownIds = new Set(own.map((category) => category.id))
    const isOwn = (ref: { categoryId: number }) => ownIds.has(ref.categoryId)

    return {
        entries: resolved.entries.filter(isOwn),
        unmatched: resolved.unmatched,
        needsReview: resolved.needsReview.flatMap((group) => {
            const refs = group.categories.filter(isOwn)
            return refs.length > 0 ? [{ ...group, categories: refs }] : []
        }),
        missing: resolved.missing.filter(isOwn),
        shadowed: resolved.shadowed.filter(isOwn),
        aliasMissing:
            source === "ZAIM"
                ? []
                : own
                      .filter((category) => splitAliases(category.moneyForwardAlias ?? null).length === 0)
                      .map((category) => ({ categoryId: category.id, categoryName: category.name })),
    }
}

/** 保存前の対応付け設定（「投資資産の取得元」で編集中の1件） */
export interface ZaimAliasSetting {
    id: number
    valuationAlias: string | null
    isValuationTarget: boolean
    valuationSource?: ValuationSourceKey
    moneyForwardAlias?: string | null
}

/**
 * 編集中の設定で対応付けを試すときの対象を組み立てる。
 *
 * **`settings` の並び順をそのまま保つ。** 同名の行が複数あるときの割り当ては
 * `resolveZaimEntries` へ渡した配列の順で決まるため、保存済みの `valuationOrder` や
 * DBの返す順で組み直すと、**画面で入れ替えた順番がその場の表示に反映されない**（#340）。
 *
 * 名称は必ずDB側（`categories`）から取り、クライアントの値は使わない。
 * DBに無いID・対象外の項目は落とす。
 */
export function buildZaimAliasTargets(
    settings: ZaimAliasSetting[],
    categories: SourcedAliasCategory[]
): SourcedAliasCategory[] {
    const categoryById = new Map(categories.map((category) => [category.id, category]))

    return settings.flatMap((setting) => {
        const category = categoryById.get(setting.id)
        if (!category || !setting.isValuationTarget) return []
        return [
            {
                id: category.id,
                name: category.name,
                valuationAlias: setting.valuationAlias ?? category.valuationAlias,
                ...(setting.valuationSource
                    ? {
                          valuationSource: setting.valuationSource,
                          moneyForwardAlias: setting.moneyForwardAlias ?? null,
                      }
                    : {}),
            },
        ]
    })
}

export interface ZaimResolvedEntry {
    categoryId: number
    categoryName: string
    /** 反映元となったZaim側の名称（複数一致した場合は合算元をすべて含む） */
    sources: string[]
    amount: number
    /**
     * 反映元の行のうち、もっとも古い最終更新（ISO8601）。連携していない行だけなら null。
     * 定期実行は、これが記録日と違う日であれば「Zaim側が当日の残高を持っていない」とみなす。
     */
    lastUpdatedAt: string | null
}

/** valuationAlias は「,」「、」「|」区切りで複数の名称を設定できる。 */
export function splitAliases(valuationAlias: string | null): string[] {
    if (!valuationAlias) return []
    return valuationAlias
        .split(/[,、|]/)
        .map((alias) => toMatchKey(alias))
        .filter(Boolean)
}

/** 対応付けたカテゴリ */
export interface ZaimCategoryRef {
    categoryId: number
    categoryName: string
}

/**
 * 同じ銘柄を表示順で分けて指定したのに、Zaimの行が指定より少ないまとまり（#1724）。
 *
 * 旧NISA・新NISAのように同名の行を表示順で割り当てている場合、片方を全額売ると残った行が
 * **どちらの行なのかを判別できない**。そのまま割り当てると、売っていない側の値が売った側へ入り、
 * 売っていない側が「Zaimに見当たらない」に見える。まとまりごと保存を見送り、対応付けを直してもらう。
 */
export interface ZaimReviewGroup {
    /** まとまりの名称（`口座名/銘柄名` か `銘柄名`） */
    name: string
    categories: ZaimCategoryRef[]
    /** 指定された行数（同じ表示名のカテゴリ数、または `#N` の最大値） */
    expectedRows: number
    /** Zaimにあった行数 */
    foundRows: number
}

/**
 * Zaim表示名を設定しているのに、そのどれもが取得元の残高・銘柄の名称に無いカテゴリ（#1724）。
 * 全額売却・Zaimでの削除・非表示で起きる。名前が取得元にあれば（二重計上の防止で合計を
 * 使わなかった口座も含めて）ここには入らない。
 */
export interface ZaimMissingCategory extends ZaimCategoryRef {
    /** 設定されているZaim表示名（照合キー） */
    aliases: string[]
}

export interface ZaimResolveResult {
    entries: ZaimResolvedEntry[]
    unmatched: string[]
    needsReview: ZaimReviewGroup[]
    /**
     * 取得元に見当たらないカテゴリ。**残高か銘柄の一覧が丸ごと空の取得結果では判定しない**
     * （取得の一部が欠けた回に全カテゴリが「見当たらない」になるため）。巡回が古い・空の回を
     * 除くのは呼び出し側の責務（`lib/zaim-sync.ts`）。
     */
    missing: ZaimMissingCategory[]
    /** 合計を指定したが、内訳を別のカテゴリが使っているため何も反映しないカテゴリ */
    shadowed: ZaimCategoryRef[]
}

/** `口座名/銘柄名#N` を基底名とNに分ける。`#N` 指定でなければ null */
function parseOccurrenceAlias(aliasKey: string): { base: string; occurrence: number } | null {
    const match = aliasKey.match(/^(.+)#(\d+)$/)
    if (!match || !match[1].includes(ACCOUNT_NAME_SEPARATOR)) return null
    return { base: match[1], occurrence: Number(match[2]) }
}

/**
 * 取得結果とカテゴリの valuationAlias から、カテゴリごとの反映値を求める。
 * DBに依存しないため、保存前の編集中の alias でも試せる。
 */
export function resolveZaimEntries(
    categories: ZaimAliasCategory[],
    snapshot: ZaimSnapshot
): ZaimResolveResult {
    const refOf = (category: ZaimAliasCategory): ZaimCategoryRef => ({
        categoryId: category.id,
        categoryName: category.name,
    })
    // 行が足りず、どれがどの行か判別できないまとまり。照合キーで重複を除く。
    const reviewByKey = new Map<string, ZaimReviewGroup>()
    const addReview = (key: string, group: ZaimReviewGroup) => {
        const current = reviewByKey.get(key)
        if (!current) {
            reviewByKey.set(key, group)
            return
        }
        for (const ref of group.categories) {
            if (!current.categories.some((c) => c.categoryId === ref.categoryId)) current.categories.push(ref)
        }
        current.expectedRows = Math.max(current.expectedRows, group.expectedRows)
    }

    // 同じZaim表示名を複数のカテゴリに設定した場合、証券詳細ページの同名行を
    // 表示順に1件ずつ割り当てる。証券会社由来の銘柄名は利用者が変えられないため、
    // 旧NISA・新NISA等の区別を `#N` の手入力なしで行えるようにする。
    const categoriesByAliasKey = new Map<string, ZaimAliasCategory[]>()
    for (const category of categories) {
        for (const aliasKey of splitAliases(category.valuationAlias)) {
            const list = categoriesByAliasKey.get(aliasKey)
            if (list) list.push(category)
            else categoriesByAliasKey.set(aliasKey, [category])
        }
    }

    const categoryByAliasKey = new Map<string, ZaimAliasCategory>()
    for (const [aliasKey, sharing] of categoriesByAliasKey) {
        if (sharing.length === 1) {
            categoryByAliasKey.set(aliasKey, sharing[0])
            continue
        }

        // 口座名付きで一致する行を優先し、無ければ銘柄名だけで一致する行を使う。
        const rows =
            snapshot.holdings.filter(
                (holding) => toMatchKey(accountHoldingName(holding)) === aliasKey
            ) ?? []
        const candidates =
            rows.length > 0
                ? rows
                : snapshot.holdings.filter((holding) => toMatchKey(holding.name) === aliasKey)

        // 銘柄の行はあるがカテゴリより少ない＝どれかを全額売った。表示順ではどれを売ったか
        // 分からないため、まとまりごと見送る（#1724）。割り当て自体は下で行い（行を「対応付かなかった」
        // に出さないため）、結果から外す。
        if (candidates.length > 0 && candidates.length < sharing.length) {
            addReview(aliasKey, {
                name: rows.length > 0 ? accountHoldingName(candidates[0]) : candidates[0].name,
                categories: sharing.map(refOf),
                expectedRows: sharing.length,
                foundRows: candidates.length,
            })
        }

        if (candidates.length < 2) {
            // 分割できる行が無い場合は従来どおり先の1件だけへ割り当てる。
            categoryByAliasKey.set(aliasKey, sharing[0])
            continue
        }

        sharing.forEach((category, index) => {
            const row = candidates[index]
            if (!row) return
            const rowKey = toMatchKey(
                `${accountHoldingName(row)}${OCCURRENCE_PREFIX}${row.occurrence}`
            )
            if (!categoryByAliasKey.has(rowKey)) categoryByAliasKey.set(rowKey, category)
        })
    }

    const { matched, unmatched, shadowed: shadowedKeys } = matchZaimSnapshot(snapshot, categoryByAliasKey.keys())

    // 1つのカテゴリに複数のaliasを設定して複数一致した場合は、
    // どれか1つだけ反映して残りを捨てないよう合算する。
    const entryByCategoryId = new Map<number, ZaimResolvedEntry>()
    for (const item of matched) {
        const category = categoryByAliasKey.get(item.aliasKey)
        if (!category) continue

        const current = entryByCategoryId.get(category.id)
        if (current) {
            current.amount += item.amount
            current.sources.push(item.name)
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, item.lastUpdatedAt)
            continue
        }
        entryByCategoryId.set(category.id, {
            categoryId: category.id,
            categoryName: category.name,
            sources: [item.name],
            amount: item.amount,
            lastUpdatedAt: item.lastUpdatedAt,
        })
    }

    // `口座名/銘柄名#N` を手で指定したまとまりも同じ。行が減ると #2 が無くなり、#1 には
    // 残った行（売っていない側かもしれない）が入る（#1724）。
    const occurrenceGroups = new Map<string, { categories: ZaimAliasCategory[]; maxOccurrence: number }>()
    for (const category of categories) {
        for (const aliasKey of splitAliases(category.valuationAlias)) {
            const parsed = parseOccurrenceAlias(aliasKey)
            if (!parsed) continue
            const group = occurrenceGroups.get(parsed.base) ?? { categories: [], maxOccurrence: 0 }
            if (!group.categories.includes(category)) group.categories.push(category)
            group.maxOccurrence = Math.max(group.maxOccurrence, parsed.occurrence)
            occurrenceGroups.set(parsed.base, group)
        }
    }
    for (const [base, group] of occurrenceGroups) {
        const rows = snapshot.holdings.filter((holding) => toMatchKey(accountHoldingName(holding)) === base)
        // 行が1つも無いなら全部売った（見当たらない側で扱う）。
        if (rows.length === 0 || rows.length >= group.maxOccurrence) continue
        addReview(base, {
            name: accountHoldingName(rows[0]),
            categories: group.categories.map(refOf),
            expectedRows: group.maxOccurrence,
            foundRows: rows.length,
        })
    }

    const needsReview = [...reviewByKey.values()]
    const reviewIds = new Set(needsReview.flatMap((group) => group.categories.map((c) => c.categoryId)))
    const entries = [...entryByCategoryId.values()].filter((entry) => !reviewIds.has(entry.categoryId))

    const shadowed = shadowedKeys.flatMap((key) => {
        const category = categoryByAliasKey.get(key)
        // 別の名称で反映できているカテゴリは、反映されたものとして扱う
        if (!category || entryByCategoryId.has(category.id)) return []
        return [refOf(category)]
    })

    return {
        entries,
        unmatched,
        needsReview,
        missing: findMissingCategories(categories, snapshot, reviewIds),
        shadowed,
    }
}

/**
 * Zaim表示名のどれもが取得元に無いカテゴリを返す。
 *
 * 「対応付いた結果が無い」ではなく**名前が取得元にあるか**で判定する。証券口座の合計
 * （残高一覧の `SBI証券`）は、銘柄を反映すると二重計上の防止で使われないが、口座は残っている。
 */
function findMissingCategories(
    categories: ZaimAliasCategory[],
    snapshot: ZaimSnapshot,
    excludedIds: Set<number>
): ZaimMissingCategory[] {
    if (snapshot.balances.length === 0 || snapshot.holdings.length === 0) return []

    const names = new Set<string>()
    for (const balance of snapshot.balances) names.add(toMatchKey(balance.name))
    for (const holding of snapshot.holdings) {
        names.add(toMatchKey(holding.name))
        names.add(toMatchKey(accountHoldingName(holding)))
        names.add(toMatchKey(`${accountHoldingName(holding)}${OCCURRENCE_PREFIX}${holding.occurrence}`))
    }

    const missing: ZaimMissingCategory[] = []
    for (const category of categories) {
        if (excludedIds.has(category.id)) continue
        const aliases = splitAliases(category.valuationAlias)
        if (aliases.length === 0 || aliases.some((alias) => names.has(alias))) continue
        missing.push({ categoryId: category.id, categoryName: category.name, aliases })
    }
    return missing
}
