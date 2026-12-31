/**
 * MEの現在の残高を、金融機関ごとに合算する（Issue #2130）。AIDEの `balances`（預金と負債）だけを使い、
 * 保有銘柄（`holdings`）は含めない。含めると銀行口座の残高が「預金＋評価額」になる。
 *
 * カード・口座ごとに分けて対応付けられるよう、`金融機関／名称` の行ごとの残高も返す（#2140）。
 */
import { requestAideJson } from "@/lib/zaim-aide"
import { baseAccountName, composeAccountName, hasAccountDetail, MF_PROVIDER, normalizeExternalName } from "@/lib/ledger-sources/mapping"
import type { ExternalBalanceSource } from "@/lib/ledger-external-balance"
import { describeMoneyForwardHealth, MONEYFORWARD_SUMMARY_PATH, parseMoneyForwardStopped } from "@/lib/moneyforward-aide"
import { oldestTimestamp } from "@/lib/zaim-match"

export interface MfInstitutionBalances {
    /** AIDEがMEを読んだ時刻。MEが金融機関から取った時刻（`lastUpdatedAt`）とは別 */
    fetchedAt: string | null
    /** 取得の停止・遅れを伝える文。問題が無ければ null（#2159） */
    warning: string | null
    /** AIDEが負債（カード・ローン）を読めなかった（`unavailable: ["liabilities"]`。#2193） */
    liabilitiesUnavailable: boolean
    deposits: ExternalBalanceSource[]
    liabilities: ExternalBalanceSource[]
    /** `金融機関／名称` ごとの残高 */
    depositRows: ExternalBalanceSource[]
    liabilityRows: ExternalBalanceSource[]
    /** ポイント・マイルの `金融機関／名称` ごとの数量（円ではない。#2195）。ポイントの口座だけに当てる */
    pointRows: ExternalBalanceSource[]
}

/** `points`（ポイント・マイル）を `金融機関／名称` ごとに読む。金額は `amount`（数量）で、`value`（円の価値）は使わない（#2195） */
export function parseMfPoints(value: unknown): ExternalBalanceSource[] {
    const rows = new Map<string, ExternalBalanceSource>()
    for (const item of Array.isArray(value) ? (value as Record<string, unknown>[]) : []) {
        const name = normalizeExternalName(item?.name)
        if (name === null || typeof item.amount !== "number" || !Number.isFinite(item.amount)) continue
        const account = normalizeExternalName(item.account)
        const key = account ? composeAccountName(account, name) : name
        const lastUpdatedAt = typeof item.lastUpdatedAt === "string" ? item.lastUpdatedAt : null
        const current = rows.get(key)
        if (!current) rows.set(key, { name: key, amount: item.amount, lastUpdatedAt })
        else {
            current.amount += item.amount
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, lastUpdatedAt)
        }
    }
    return [...rows.values()]
}

export function parseMfInstitutionBalances(payload: unknown): MfInstitutionBalances {
    const body = (payload ?? {}) as Record<string, unknown>
    const totals = { deposit: new Map<string, ExternalBalanceSource>(), liability: new Map<string, ExternalBalanceSource>() }
    const rows = { deposit: new Map<string, ExternalBalanceSource>(), liability: new Map<string, ExternalBalanceSource>() }
    const add = (map: Map<string, ExternalBalanceSource>, name: string, amount: number, lastUpdatedAt: string | null) => {
        const current = map.get(name)
        if (!current) map.set(name, { name, amount, lastUpdatedAt })
        else {
            current.amount += amount
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, lastUpdatedAt)
        }
    }
    for (const item of Array.isArray(body.balances) ? (body.balances as Record<string, unknown>[]) : []) {
        const name = typeof item?.account === "string" ? item.account.trim() : ""
        const kind = item?.kind === "liability" ? "liability" : item?.kind === "deposit" ? "deposit" : null
        if (!name || kind === null || typeof item.amount !== "number" || !Number.isFinite(item.amount)) continue
        const lastUpdatedAt = typeof item.lastUpdatedAt === "string" ? item.lastUpdatedAt : null
        add(totals[kind], name, item.amount, lastUpdatedAt)
        const detail = normalizeExternalName(item.name)
        if (detail) add(rows[kind], composeAccountName(name, detail), item.amount, lastUpdatedAt)
    }
    return {
        fetchedAt: typeof body.fetchedAt === "string" ? body.fetchedAt : null,
        warning: describeMoneyForwardHealth({
            stopped: parseMoneyForwardStopped(body.stopped),
            stale: body.stale === true,
            empty: body.empty === true,
        }),
        liabilitiesUnavailable: Array.isArray(body.unavailable) && body.unavailable.includes("liabilities"),
        deposits: [...totals.deposit.values()],
        liabilities: [...totals.liability.values()],
        depositRows: [...rows.deposit.values()],
        liabilityRows: [...rows.liability.values()],
        pointRows: parseMfPoints(body.points),
    }
}

/**
 * 預金・負債の照合に使う対応だけを残す（#2195）。ポイントの行の対応は預金・負債の内訳ではないので、混ぜると
 * 「内訳を分けた金融機関」とみなされ、カードや銀行の合計が使われなくなる。MEがその回ポイントを返さなくても外せるよう、
 * 行の名前だけでなく、対応先がポイントの口座かでも見る
 */
export function withoutPointMappings<T extends { externalName: string; accountId: number | null }>(
    mappings: readonly T[],
    pointAccountIds: ReadonlySet<number>,
    balances: Pick<MfInstitutionBalances, "depositRows" | "liabilityRows" | "pointRows">
): T[] {
    const yen = new Set([...balances.depositRows, ...balances.liabilityRows].map((r) => r.name))
    const point = new Set(balances.pointRows.map((r) => r.name))
    return mappings.filter((m) => {
        const name = m.externalName.trim()
        if (!hasAccountDetail(MF_PROVIDER, name) || yen.has(name)) return true
        return !point.has(name) && !(m.accountId !== null && pointAccountIds.has(m.accountId))
    })
}

/**
 * 照合に使う残高を選ぶ。内訳の行を別の口座（または連携先とは別に）対応付けた金融機関は、合計を使わず
 * 行ごとの残高を使う（合計を1つの口座へ当てると過大になる。#2140）。それ以外は今までどおり合計だけ。
 *
 * - 行の対応は、その行がある側（預金か負債）だけを分ける。`otherRows`（もう一方の側の行）にしか無い名前では分けない
 * - `rowOnlyAccountIds`（証券の口座）へ内訳を対応付けた金融機関は、連携先も同じ口座でも分ける
 * - 分けた金融機関で同じ口座へ対応付けた行が複数あれば、1つに足し合わせる（#2146）
 */
export function pickMfBalanceSources(
    totals: readonly ExternalBalanceSource[],
    rows: readonly ExternalBalanceSource[],
    mappings: readonly { externalName: string; accountId: number | null; retired?: boolean }[],
    options: { otherRows?: readonly ExternalBalanceSource[]; rowOnlyAccountIds?: ReadonlySet<number> } = {}
): ExternalBalanceSource[] {
    const baseAccounts = new Map(mappings.filter((m) => !hasAccountDetail(MF_PROVIDER, m.externalName)).map((m) => [m.externalName.trim(), m.accountId]))
    const rowNames = new Set(rows.map((r) => r.name))
    const otherNames = new Set((options.otherRows ?? []).map((r) => r.name))
    const split = new Set(
        mappings
            .filter((m) => hasAccountDetail(MF_PROVIDER, m.externalName))
            .filter((m) => rowNames.has(m.externalName.trim()) || !otherNames.has(m.externalName.trim()))
            .filter(
                (m) =>
                    baseAccounts.get(baseAccountName(m.externalName).trim()) !== m.accountId ||
                    (m.accountId !== null && options.rowOnlyAccountIds?.has(m.accountId))
            )
            .map((m) => baseAccountName(m.externalName).trim())
    )

    const rowAccounts = new Map(mappings.filter((m) => !m.retired).map((m) => [m.externalName.trim(), m.accountId]))
    const picked = new Map<string, ExternalBalanceSource>()
    for (const row of rows) {
        const base = baseAccountName(row.name)
        if (!split.has(base)) continue
        const accountId = rowAccounts.get(row.name) ?? null
        const key = accountId === null ? JSON.stringify([row.name]) : JSON.stringify([base, accountId])
        const current = picked.get(key)
        picked.set(
            key,
            current
                ? { name: current.name, amount: current.amount + row.amount, lastUpdatedAt: oldestTimestamp(current.lastUpdatedAt, row.lastUpdatedAt) }
                : row
        )
    }
    return [...totals.filter((t) => !split.has(t.name)), ...picked.values()]
}

export async function fetchMfInstitutionBalances(): Promise<MfInstitutionBalances> {
    return parseMfInstitutionBalances(await requestAideJson(MONEYFORWARD_SUMMARY_PATH))
}
