/**
 * MEの現在の残高を、金融機関ごとに合算する（Issue #2130）。AIDEの `balances`（預金と負債）だけを使い、
 * 保有銘柄（`holdings`）は含めない。含めると銀行口座の残高が「預金＋評価額」になる。
 *
 * カード・口座ごとに分けて対応付けられるよう、`金融機関／名称` の行ごとの残高も返す（#2140）。
 */
import { requestAideJson } from "@/lib/zaim-aide"
import { baseAccountName, composeAccountName, hasAccountDetail, MF_PROVIDER, normalizeExternalName } from "@/lib/ledger-sources/mapping"
import type { ExternalBalanceSource } from "@/lib/ledger-external-balance"
import { MONEYFORWARD_SUMMARY_PATH } from "@/lib/moneyforward-aide"
import { oldestTimestamp } from "@/lib/zaim-match"

export interface MfInstitutionBalances {
    fetchedAt: string | null
    deposits: ExternalBalanceSource[]
    liabilities: ExternalBalanceSource[]
    /** `金融機関／名称` ごとの残高 */
    depositRows: ExternalBalanceSource[]
    liabilityRows: ExternalBalanceSource[]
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
        deposits: [...totals.deposit.values()],
        liabilities: [...totals.liability.values()],
        depositRows: [...rows.deposit.values()],
        liabilityRows: [...rows.liability.values()],
    }
}

/**
 * 照合に使う残高を選ぶ。内訳の行を別の口座（または連携先とは別に）対応付けた金融機関は、合計を使わず
 * 行ごとの残高を使う（合計を1つの口座へ当てると過大になる。#2140）。それ以外は今までどおり合計だけ
 */
export function pickMfBalanceSources(
    totals: readonly ExternalBalanceSource[],
    rows: readonly ExternalBalanceSource[],
    mappings: readonly { externalName: string; accountId: number | null }[]
): ExternalBalanceSource[] {
    const baseAccounts = new Map(mappings.filter((m) => !hasAccountDetail(MF_PROVIDER, m.externalName)).map((m) => [m.externalName.trim(), m.accountId]))
    const split = new Set(
        mappings
            .filter((m) => hasAccountDetail(MF_PROVIDER, m.externalName))
            .filter((m) => baseAccounts.get(baseAccountName(m.externalName).trim()) !== m.accountId)
            .map((m) => baseAccountName(m.externalName).trim())
    )
    return [...totals.filter((t) => !split.has(t.name)), ...rows.filter((r) => split.has(baseAccountName(r.name)))]
}

export async function fetchMfInstitutionBalances(): Promise<MfInstitutionBalances> {
    return parseMfInstitutionBalances(await requestAideJson(MONEYFORWARD_SUMMARY_PATH))
}
