/**
 * MEの現在の残高を、金融機関ごとに合算する（Issue #2130）。AIDEの `balances`（預金と負債）だけを使い、
 * 保有銘柄（`holdings`）は含めない。含めると銀行口座の残高が「預金＋評価額」になる。
 */
import { requestAideJson } from "@/lib/zaim-aide"
import type { ExternalBalanceSource } from "@/lib/ledger-external-balance"
import { MONEYFORWARD_SUMMARY_PATH } from "@/lib/moneyforward-aide"
import { oldestTimestamp } from "@/lib/zaim-match"

export interface MfInstitutionBalances {
    fetchedAt: string | null
    deposits: ExternalBalanceSource[]
    liabilities: ExternalBalanceSource[]
}

export function parseMfInstitutionBalances(payload: unknown): MfInstitutionBalances {
    const body = (payload ?? {}) as Record<string, unknown>
    const totals = { deposit: new Map<string, ExternalBalanceSource>(), liability: new Map<string, ExternalBalanceSource>() }
    for (const item of Array.isArray(body.balances) ? (body.balances as Record<string, unknown>[]) : []) {
        const name = typeof item?.account === "string" ? item.account.trim() : ""
        const kind = item?.kind === "liability" ? "liability" : item?.kind === "deposit" ? "deposit" : null
        if (!name || kind === null || typeof item.amount !== "number" || !Number.isFinite(item.amount)) continue
        const lastUpdatedAt = typeof item.lastUpdatedAt === "string" ? item.lastUpdatedAt : null
        const current = totals[kind].get(name)
        if (!current) totals[kind].set(name, { name, amount: item.amount, lastUpdatedAt })
        else {
            current.amount += item.amount
            current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, lastUpdatedAt)
        }
    }
    return {
        fetchedAt: typeof body.fetchedAt === "string" ? body.fetchedAt : null,
        deposits: [...totals.deposit.values()],
        liabilities: [...totals.liability.values()],
    }
}

export async function fetchMfInstitutionBalances(): Promise<MfInstitutionBalances> {
    return parseMfInstitutionBalances(await requestAideJson(MONEYFORWARD_SUMMARY_PATH))
}
