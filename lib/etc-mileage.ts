/**
 * ETCマイレージのポイント数（pt）と還元額（円分）。DBに触らない純粋な関数だけを置く。
 *
 * どちらも家計簿の明細からは計算しない（ETC利用の明細とは別物として扱う。#2240）。MEから取り込むか、還元額は
 * 見た値を日付つきで手入力した `LedgerMileageSnapshot` を、そのまま出す。
 *
 * 持ち方と画面は `docs/etc-mileage.md`。
 */
import type { ExternalBalanceSource } from "@/lib/ledger-external-balance"
import { baseAccountName, composeAccountName } from "@/lib/ledger-sources/mapping"
import { getCalendarDayKey } from "@/lib/valuation-day"

/** MEの金融機関名。この連携先のポイント・マイルの行から読む */
const MF_MILEAGE_ACCOUNT = "ETCマイレージ"

/** `manual`（手入力）か `mf`（MEから取り込み） */
export type MileageSource = "manual" | "mf"

/** ある日の還元額（円分）とポイント数。`LedgerMileageSnapshot` の1行 */
export interface MileageSnapshot {
    id: number
    /** その値がいつ時点か（JSTの `YYYY-MM-DD`） */
    date: string
    /** 還元額を削除してポイント数だけが残った行は null */
    amount: number | null
    source?: MileageSource
    /** マイレージのポイント数（pt）。MEから取り込んだ値だけが持つ */
    points?: number | null
}

/** 還元額を持つ値 */
export type MileageCreditSnapshot = MileageSnapshot & { amount: number }

export interface MileageProgress {
    /** 直近の還元額（円分）。まだ無ければ null */
    credit: { date: string; amount: number; source: MileageSource } | null
    /** ポイント数を持つ最新の日の値（pt）。まだ無ければ null */
    points: { date: string; value: number } | null
    /** これまでの還元額（新しい日付から） */
    snapshots: MileageCreditSnapshot[]
}

/** 今日以前で日付が最も新しいもの（同じ日付なら id の大きいもの） */
export function pickLatestMileage<T extends MileageSnapshot>(snapshots: readonly T[], today: string): T | null {
    let best: T | null = null
    for (const s of snapshots) {
        if (s.date > today) continue
        if (!best || s.date > best.date || (s.date === best.date && s.id > best.id)) best = s
    }
    return best
}

export function buildMileageProgress(snapshots: readonly MileageSnapshot[], today: string): MileageProgress {
    const credits = snapshots.filter((s): s is MileageCreditSnapshot => s.amount !== null)
    const latest = pickLatestMileage(credits, today)
    const withPoints = pickLatestMileage(snapshots.filter((s) => s.points != null), today)
    return {
        credit: latest ? { date: latest.date, amount: latest.amount, source: latest.source ?? "manual" } : null,
        points: withPoints ? { date: withPoints.date, value: withPoints.points! } : null,
        snapshots: credits.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1)),
    }
}

/** MEから取り込む1日ぶんの値 */
export interface MfMileage {
    date: string
    amount: number
    points: number | null
}

/**
 * MEのポイント・マイルの行（`金融機関／名称`）から、ETCマイレージの還元額とポイント数を読む。
 * 日付は読んだ日ではなく、MEが金融機関から値を取った日（`lastUpdatedAt`）。読んだ日にすると、MEの更新が
 * 止まっている間の古い値が新しい値に見え、新しい手入力も負ける。還元額の行か、その日付が無ければ null
 */
export function parseMfMileage(rows: readonly ExternalBalanceSource[], today: string): MfMileage | null {
    const mine = rows.filter((r) => baseAccountName(r.name) === MF_MILEAGE_ACCOUNT)
    // 還元額は「ETCマイレージ還元額」、ポイントは道路会社ごとの「ETCマイレージポイント(…)」
    const prefix = composeAccountName(MF_MILEAGE_ACCOUNT, MF_MILEAGE_ACCOUNT)
    const credit = mine.find((r) => r.name === `${prefix}還元額`)
    if (!credit?.lastUpdatedAt || credit.amount < 0) return null
    const updatedAt = new Date(credit.lastUpdatedAt)
    if (Number.isNaN(updatedAt.getTime())) return null
    const date = getCalendarDayKey(updatedAt)
    if (date > today) return null
    const pointRows = mine.filter((r) => r.name.startsWith(`${prefix}ポイント`))
    return {
        date,
        amount: Math.round(credit.amount),
        points: pointRows.length === 0 ? null : Math.round(pointRows.reduce((sum, r) => sum + r.amount, 0)),
    }
}

/** 還元額の入力を検証する。日付は実在する今日以前の日、金額は0以上の整数 */
export function parseMileageSnapshotInput(
    input: { date: unknown; amount: unknown },
    today: string
): { ok: true; value: { date: string; amount: number } } | { ok: false; error: string } {
    const date = typeof input.date === "string" ? input.date.trim() : ""
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "日付を入力してください" }
    const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))))
    if (d.toISOString().slice(0, 10) !== date) return { ok: false, error: "日付が正しくありません" }
    if (date > today) return { ok: false, error: "未来の日付は入力できません" }
    const raw = typeof input.amount === "number" ? String(input.amount) : typeof input.amount === "string" ? input.amount : ""
    const text = raw.normalize("NFKC").replace(/[,，¥円分\s]/g, "")
    if (!/^\d+$/.test(text)) return { ok: false, error: "還元額は0以上の整数で入力してください" }
    const amount = Number(text)
    if (!Number.isSafeInteger(amount) || amount > 10_000_000) return { ok: false, error: "還元額が大きすぎます" }
    return { ok: true, value: { date, amount } }
}
