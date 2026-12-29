/**
 * AIDE の `GET /api/money/mf/transactions` の応答を、取り込み元に依存しない形へ変換する（Issue #2130）。
 *
 * 応答はZaim版（`/api/money/transactions`）と同じ形（guchi-apps/aide#1113）なので、読み方はZaimのアダプタを使い、
 * MEで違うところだけを直す。
 * - 内容（`name`）をお店として扱う（MEには店名の欄が無い）
 * - `months` は全日を読めた暦月だけ。空なら「見当たらない」の判定をしない（Zaimの推定はしない）
 * - 「未分類」の大項目・中項目は分類なし
 * - 振替の `account` / `toAccount` は画面の並びのまま。先の口座を出金元とみなす（向きは未確認）
 */
import { MF_PROVIDER } from "@/lib/ledger-sources/mapping"
import type { SourceSnapshot } from "@/lib/ledger-sources/types"
import { parseZaimTransactions } from "@/lib/ledger-sources/zaim/adapter"

const UNCLASSIFIED = "未分類"

function classified(value: string | null): string | null {
    return value === UNCLASSIFIED ? null : value
}

export function parseMfTransactions(payload: unknown, now: Date = new Date()): SourceSnapshot {
    const base = parseZaimTransactions(payload, now)
    const months = (payload as { months?: unknown } | null)?.months
    return {
        ...base,
        provider: MF_PROVIDER,
        coveredMonths: Array.isArray(months) ? months.filter((m): m is string => typeof m === "string" && /^\d{6}$/.test(m)) : [],
        records: base.records.map((r) => ({
            ...r,
            place: r.place ?? r.name,
            category: classified(r.category),
            genre: classified(r.genre),
        })),
    }
}
