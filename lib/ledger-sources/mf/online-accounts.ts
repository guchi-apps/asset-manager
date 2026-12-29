/**
 * MEの連携口座の一覧（AIDEの `onlineAccounts`）を、明細・残高に出てくる連携先の名前へ突き合わせる（#2155）。DBに触らない純粋な関数。
 *
 * 一覧と明細・残高で表記が違うことがあるため、完全一致で決まらない名前どうしはAIDEと同じ前方一致（最も長いもの）で当てる。
 * 当たらなかった連携先だけを `missing` に返す（明細も残高も取れていない）。
 */
import { toMatchKey } from "@/lib/zaim-match"

export interface MfOnlineAccount {
    name: string
    lastUpdatedAt: string | null
}

export function matchMfOnlineAccounts(
    baseNames: Iterable<string>,
    online: readonly MfOnlineAccount[]
): { updatedAt: Map<string, string | null>; missing: string[] } {
    const updatedAt = new Map(online.map((o) => [o.name, o.lastUpdatedAt]))
    const bases = new Set(baseNames)
    const rest = online.filter((o) => !bases.has(o.name)).map((o) => ({ ...o, key: toMatchKey(o.name) }))
    const matched = new Set<string>()
    for (const base of bases) {
        if (updatedAt.has(base)) continue
        const key = toMatchKey(base)
        const [best] = rest
            .filter((o) => key !== "" && o.key !== "" && (key.startsWith(o.key) || o.key.startsWith(key)))
            .sort((a, b) => b.key.length - a.key.length)
        if (!best) continue
        updatedAt.set(base, best.lastUpdatedAt)
        matched.add(best.name)
    }
    return { updatedAt, missing: rest.filter((o) => !matched.has(o.name)).map((o) => o.name) }
}
