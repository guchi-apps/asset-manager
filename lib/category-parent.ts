/**
 * `parentId` を `categoryId` の親にしてよいかを返す（#1894）。
 * `categories` は本人の資産だけを渡す。そこに無い親、自分自身・子孫を親にする指定（循環）は不可。
 * 新しく作る資産は `categoryId` を渡さない。
 */
export function canSetParent(
    categories: readonly { id: number; parentId: number | null }[],
    categoryId: number | undefined,
    parentId: number,
): boolean {
    const byId = new Map(categories.map((c) => [c.id, c]))
    const seen = new Set<number>()
    let current: number | null = parentId
    while (current !== null) {
        if (current === categoryId || seen.has(current)) return false
        seen.add(current)
        const node = byId.get(current)
        // 指定した親そのものが本人の資産でなければ不可。さらに上の祖先が欠けているのはそこで打ち切る
        if (!node) return current !== parentId
        current = node.parentId
    }
    return true
}
