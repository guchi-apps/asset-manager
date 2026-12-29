/** 口座名の対応を、口座画面と同じ順に並べる（Issue #2104）。DBに触らない純粋な関数 */
import { groupAccounts, type GroupableAccount } from "@/lib/ledger-account-groups"
import { splitPointAccounts } from "@/lib/ledger-points"

export interface OrderableAccount extends GroupableAccount {
    kind: string
    hidden: boolean
}

export interface OrderableMappingRow {
    target: "ACCOUNT" | "INFO_SOURCE" | null
    accountId: number | null
    retired: boolean
    lastEntryDate: string | null
    /** 連携先の対応に従う行は、その対応先の下に置く（#2153） */
    followsBase?: { target: "ACCOUNT" | "INFO_SOURCE"; accountId: number | null }
}

export interface MappedAccount<A, R> {
    account: A
    rows: R[]
}

export interface AccountMappingLayout<A, R> {
    unmapped: R[]
    /** `title` はグループの見出し。グループが1つも無いときは null（見出しを出さない） */
    groups: { name: string | null; title: string | null; items: MappedAccount<A, R>[] }[]
    points: MappedAccount<A, R>[]
    infoSources: R[]
    hidden: MappedAccount<A, R>[]
    /** 対応先の選択肢（表示中の口座すべて。上と同じ順）。`name` は利用者のグループ名と重なりうるので、区別には `key` を使う */
    options: { key: string; name: string | null; accounts: A[] }[]
}

/**
 * `accounts` は口座の表示順で渡す。口座画面と同じく、非表示とポイントの口座を除いてからグループにする
 * （混ぜると「最初に出た口座」で決まるグループの順が変わる）。ポイントはグループの後に置く。
 * 同じ口座の名前は、旧口座を後ろにして、最終の取引が新しい順に並べる
 */
export function buildAccountMappingLayout<A extends OrderableAccount, R extends OrderableMappingRow>(
    rows: readonly R[],
    accounts: readonly A[]
): AccountMappingLayout<A, R> {
    const ids = new Set(accounts.map((a) => a.id))
    const byAccount = new Map<number, R[]>()
    const unmapped: R[] = []
    const infoSources: R[] = []
    for (const row of rows) {
        const { target, accountId } = row.followsBase ?? row
        if (target === "INFO_SOURCE") infoSources.push(row)
        else if (accountId === null || !ids.has(accountId)) unmapped.push(row)
        else byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), row])
    }
    const mapped = (list: readonly A[]): MappedAccount<A, R>[] =>
        list.flatMap((account) => {
            const own = byAccount.get(account.id)
            if (!own) return []
            const sorted = [...own].sort(
                (a, b) => Number(a.retired) - Number(b.retired) || (b.lastEntryDate ?? "").localeCompare(a.lastEntryDate ?? "")
            )
            return [{ account, rows: sorted }]
        })

    const { yen, point } = splitPointAccounts(accounts.filter((a) => !a.hidden))
    const grouped = groupAccounts(yen, () => 0)
    const sections =
        grouped.length > 0
            ? grouped.map((g) => ({ name: g.name, title: g.name ?? "未分類", accounts: g.accounts }))
            : [{ name: null, title: null, accounts: yen }]

    return {
        unmapped,
        groups: sections.flatMap((s) => {
            const items = mapped(s.accounts)
            return items.length > 0 ? [{ name: s.name, title: s.title, items }] : []
        }),
        points: mapped(point),
        infoSources,
        hidden: mapped(accounts.filter((a) => a.hidden)),
        options: [
            ...sections.map((s) => ({ key: `g:${s.name ?? ""}`, name: s.title, accounts: s.accounts })),
            { key: "points", name: "ポイント", accounts: point },
        ].filter((o) => o.accounts.length > 0),
    }
}
