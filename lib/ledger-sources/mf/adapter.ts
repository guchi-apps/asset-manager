/**
 * AIDE の `GET /api/money/mf/transactions` の応答を、取り込み元に依存しない形へ変換する（Issue #2130）。
 *
 * 応答はZaim版（`/api/money/transactions`）と同じ形（guchi-apps/aide#1113）なので、読み方はZaimのアダプタを使い、
 * MEで違うところだけを直す。
 * - 内容（`name`）をお店として扱う（MEには店名の欄が無い）
 * - `months` は全日を読めた暦月だけ。空なら「見当たらない」の判定をしない（Zaimの推定はしない）
 * - 「未分類」の大項目・中項目は分類なし
 * - 口座名の「未設定」は口座が選ばれていないという表示なので、口座名なしにする（#2155）。名前のまま扱うと未対応の口座と
 *   みなされ、相手の口座が未設定の振替が取り込まれない
 * - 振替の `account` / `toAccount` は画面の並びのまま。先の口座を出金元とみなす（向きは未確認）
 * - `accountDetail`（`account` の口座のカード名など。収入では入金先）と `toAccountDetail`（振替の入金先）があれば、
 *   口座名を `連携先／内訳` にする（#2140）
 */
import { composeAccountName, MF_PROVIDER, normalizeExternalName } from "@/lib/ledger-sources/mapping"
import type { SourceSnapshot } from "@/lib/ledger-sources/types"
import { parseZaimTransactions } from "@/lib/ledger-sources/zaim/adapter"

const UNCLASSIFIED = "未分類"
const UNSET_ACCOUNT = "未設定"

function classified(value: string | null): string | null {
    return value === UNCLASSIFIED ? null : value
}

export function parseMfTransactions(payload: unknown, now: Date = new Date()): SourceSnapshot {
    const base = parseZaimTransactions(payload, now)
    const body = payload as { months?: unknown; entries?: unknown } | null
    const months = body?.months
    const details = new Map<string, { detail: string | null; toDetail: string | null }>()
    for (const entry of Array.isArray(body?.entries) ? (body.entries as Record<string, unknown>[]) : []) {
        details.set(String(entry?.id), {
            detail: normalizeExternalName(entry?.accountDetail),
            toDetail: normalizeExternalName(entry?.toAccountDetail),
        })
    }
    const withDetail = (name: string | null, detail: string | null | undefined) =>
        name === null || name === UNSET_ACCOUNT ? null : composeAccountName(name, detail ?? null)
    return {
        ...base,
        provider: MF_PROVIDER,
        coveredMonths: Array.isArray(months) ? months.filter((m): m is string => typeof m === "string" && /^\d{6}$/.test(m)) : [],
        records: base.records.map((r) => ({
            ...r,
            fromName: withDetail(r.fromName, details.get(r.externalId)?.detail),
            toName: withDetail(r.toName, r.kind === "INCOME" ? details.get(r.externalId)?.detail : details.get(r.externalId)?.toDetail),
            place: r.place ?? r.name,
            category: classified(r.category),
            genre: classified(r.genre),
        })),
    }
}
