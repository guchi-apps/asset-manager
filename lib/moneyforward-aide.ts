/**
 * マネーフォワード MEの残高・保有銘柄をAIDEの読み取りAPI（`GET /api/money/mf/summary`）から受け取る（Issue #2129）。
 *
 * 巡回はAIDEの責務で、ここは応答をZaimと同じ取得結果の形（`ZaimSnapshot`）へ組み替えるだけ。
 * 対応付け・鮮度・±50%の見送りは `lib/zaim-match.ts`・`lib/zaim-sync.ts` をそのまま通す。
 *
 * Zaimと違い、MEの `balances` は**預金・電子マネーと負債の内訳**で、証券口座の合計を含まない。
 * そのため次の形に組み直す。
 *
 * - 内訳（`holdings`）: 銘柄に加え、預金・負債も「金融機関/名称」の行にする。同じ金融機関の同名の預金は合算する
 * - 合計（`balances`）: 金融機関ごとに内訳をすべて足した1行。内訳を1つでも使った金融機関の合計は、
 *   対応付け（`matchZaimSnapshot`）が二重計上を避けて使わない
 */

import { requestAideJson, ZaimAideError, type ZaimAideSnapshot, type ZaimHolding } from "./zaim-aide"
import { oldestTimestamp, toMatchKey } from "./zaim-match"
import type { ZaimOnlineAccount } from "./zaim-freshness"

export const MONEYFORWARD_SUMMARY_PATH = "/api/money/mf/summary"

export interface MoneyForwardSnapshot extends ZaimAideSnapshot {
    /** AIDEが取得を止めている理由。止めていない・応答に項目が無ければ null */
    stopped: { since: string | null; reason: string } | null
}

interface Row {
    account: string
    name: string
    amount: number
    lastUpdatedAt: string | null
    profit?: number
}

function toText(value: unknown): string {
    return typeof value === "string" ? value.trim() : ""
}

function toNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null
}

function toRows(value: unknown): Row[] {
    if (!Array.isArray(value)) return []
    return value.flatMap((item) => {
        const record = item as Record<string, unknown>
        const name = toText(record?.name)
        const amount = toNumber(record?.amount)
        if (!name || amount === null) return []
        // 金融機関の無い行（手入力の財布など）は、名称を金融機関名としても扱う
        const account = toText(record?.account) || name
        const profit = toNumber(record?.profit)
        return [{ account, name, amount, lastUpdatedAt: toText(record?.lastUpdatedAt) || null, ...(profit !== null && { profit }) }]
    })
}

const rowKey = (row: Row) => `${toMatchKey(row.account)}\n${toMatchKey(row.name)}`

/** 同じ金融機関の同名の預金は区別できないので、1行にまとめる */
function mergeSameName(rows: Row[]): Row[] {
    const merged = new Map<string, Row>()
    for (const row of rows) {
        const current = merged.get(rowKey(row))
        if (!current) {
            merged.set(rowKey(row), { ...row })
            continue
        }
        current.amount += row.amount
        current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, row.lastUpdatedAt)
    }
    return [...merged.values()]
}

/** 同じ金融機関の同名の行（旧NISA・新NISAなど）へ、表示順の番号を振る */
function withOccurrence(rows: Row[]): ZaimHolding[] {
    const counts = new Map<string, number>()
    const numbered = rows.map((row) => {
        const occurrence = (counts.get(rowKey(row)) ?? 0) + 1
        counts.set(rowKey(row), occurrence)
        return { row, occurrence }
    })
    return numbered.map(({ row, occurrence }) => ({
        ...row,
        occurrence,
        occurrenceCount: counts.get(rowKey(row)) ?? 1,
    }))
}

function institutionTotals(rows: Row[]) {
    const totals = new Map<string, { name: string; amount: number; lastUpdatedAt: string | null }>()
    for (const row of rows) {
        const key = toMatchKey(row.account)
        const current = totals.get(key)
        if (!current) {
            totals.set(key, { name: row.account, amount: row.amount, lastUpdatedAt: row.lastUpdatedAt })
            continue
        }
        current.amount += row.amount
        current.lastUpdatedAt = oldestTimestamp(current.lastUpdatedAt, row.lastUpdatedAt)
    }
    return [...totals.values()]
}

function toAccounts(value: unknown): ZaimOnlineAccount[] {
    if (!Array.isArray(value)) return []
    return value.flatMap((item) => {
        const record = item as Record<string, unknown>
        const name = toText(record?.name)
        return name ? [{ name, lastUpdatedAt: toText(record?.lastUpdatedAt) || null }] : []
    })
}

export function parseMoneyForwardStopped(value: unknown): MoneyForwardSnapshot["stopped"] {
    if (!value || typeof value !== "object") return null
    const record = value as Record<string, unknown>
    return { since: toText(record.since) || null, reason: toText(record.reason) || "取得を停止しています" }
}

/** 応答を取得結果へ畳む。**純粋関数。** */
export function parseMoneyForwardSummary(payload: unknown): MoneyForwardSnapshot {
    const summary = payload as Record<string, unknown>
    if (!summary || typeof summary !== "object") {
        throw new ZaimAideError("unreachable", "AIDEの応答を解釈できませんでした")
    }

    const deposits = mergeSameName(toRows(summary.balances))
    const rows = [...deposits.map((row) => ({ ...row, cash: true })), ...toRows(summary.holdings)]

    return {
        snapshot: {
            balances: institutionTotals(rows),
            holdings: withOccurrence(rows),
            // MEのポイントは評価額の取得には使わない。口座の残高には `parseMfPoints`（`lib/ledger-sources/mf/balances.ts`）で読む（#2195）
            points: [],
            pointsPresent: false,
        },
        fetchedAt: toText(summary.fetchedAt) || null,
        ageMinutes: toNumber(summary.ageMinutes),
        stale: summary.stale === true,
        empty: summary.empty === true,
        staleAccounts: toAccounts(summary.staleAccounts),
        stopped: parseMoneyForwardStopped(summary.stopped),
    }
}

/** AIDEのキャッシュを読むだけで、MEへは取りに行かない */
export async function fetchMoneyForwardSnapshotFromAide(): Promise<MoneyForwardSnapshot> {
    return parseMoneyForwardSummary(await requestAideJson(MONEYFORWARD_SUMMARY_PATH))
}

/** 取得が止まっている・古いときに画面と通知へ出す一文。問題が無ければ null */
export function describeMoneyForwardHealth(
    snapshot: Pick<MoneyForwardSnapshot, "stopped" | "stale" | "empty">
): string | null {
    if (snapshot.stopped) {
        return `マネーフォワード MEの取得が停止しています（${snapshot.stopped.reason}）。再ログインが必要です。`
    }
    if (snapshot.empty) return "マネーフォワード MEの取得結果がまだありません。"
    if (snapshot.stale) {
        return "マネーフォワード MEの取得が18時間以上止まっています。読み取りの失敗か、ログイン切れの可能性があります。"
    }
    return null
}
