/**
 * Zaim Web版の家計簿明細一覧をAIDEの読み取りAPIから受け取る（Issue #383）。
 *
 * Zaim公開API `GET /v2/home/money` は**自動連携（スマートレシート・Amazon・銀行・カード）が
 * 作った明細をそもそも返さない**（#379で実測。`docs/receipt-import.md`）。読むにはZaimに
 * ログインしたブラウザでWeb版の画面を開くしかなく、Playwrightとログイン状態（storage state）は
 * AIDEだけが持っている。そこでAIDEが巡回した結果を `GET /api/money/transactions` から読む
 * （AIDE側: guchi-apps/aide#244）。
 *
 * **ここが返すのは「AIDEが最後に巡回したときの、読んだ月ぶん」**。以下は仕様であって不具合ではない。
 *
 * - **読んだ月の分しか無い。** AIDEの巡回ジョブ（`zaim-money-sync`）が読む月だけが入る。
 *   当月だけを読んでいたAIDEは `months` を返さず、当月＋先月を読むAIDE（aide側で対応）は
 *   `months` を返す。範囲外の連携明細は入ってこない
 * - **巡回は1日2回。** 押した瞬間の明細ではないので、`fetchedAt` / `stale` を画面へ出す
 * - **品目名が省略されることがある。** 1件の明細に複数品目があると、一覧には先頭の1件しか
 *   出ず末尾が「…」になる（Zaim Web版の一覧表示自体の仕様）
 *
 * 残高・保有銘柄（`lib/zaim-aide.ts`）とは情報源も粒度も別物なので、AIDE側と同じく分けている。
 */

import { parseDetailItems, type LinkedDetailItem } from "./linked-detail"
import { requestAideJson, ZaimAideError } from "./zaim-aide"

/** Zaim Web版の一覧から読んだ明細1件。カテゴリ・内訳・口座は**名前**で来る。 */
export interface ZaimAideMoneyEntry {
    /** Zaimの明細id。編集リンクから取れなかった行は null。 */
    id: number | null
    /** YYYY-MM-DD（JST）。 */
    date: string
    amount: number
    /** カテゴリ名（例: `食費`）。マスタのidは付いてこない。 */
    category: string
    /** 内訳名（例: `食料品`）。 */
    genre: string
    /** 出金元の口座名。 */
    account: string
    /** 振替の場合の振込先口座名。支出なら空。 */
    toAccount: string
    place: string
    /** 品目名。複数品目の明細では先頭の1件だけで、末尾が「…」で省略されることがある。 */
    name: string
    comment: string
    /**
     * 取引詳細から読めた商品別の明細（Issue #663）。AIDEが返してこない・一部しか読めなかった行は
     * `undefined`。その場合 `name` は代表商品名にすぎず、商品明細として扱ってはいけない。
     */
    items?: LinkedDetailItem[]
}

/** `GET /api/money/transactions` の応答。鮮度の判断は呼び出し側に委ねられている。 */
export interface ZaimAideMoneyList {
    entries: ZaimAideMoneyEntry[]
    /** AIDEが巡回した時刻（ISO8601）。まだ一度も巡回していなければ null。 */
    fetchedAt: string | null
    ageMinutes: number | null
    /** AIDE側の鮮度判定。巡回間隔（最大12時間）を超えていれば true。 */
    stale: boolean
    /** まだ一度も巡回していない。状態であってエラーではない。 */
    empty: boolean
    /**
     * AIDEが読んだ月（`YYYYMM`）。当月だけを読んでいた頃のAIDEは返さないので null（Issue #443）。
     * null のときは巡回した時刻の月だけを読んだものとみなす（`lib/ledger-sources/zaim/adapter.ts` の `coveredMonths`）。
     */
    months: string[] | null
}

function toText(value: unknown): string {
    return typeof value === "string" ? value.trim() : ""
}

function toNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** 明細id。編集リンクから取れなかった行は AIDE 側で null になる。 */
function toMoneyId(value: unknown): number | null {
    const parsed = toNumber(value)
    return parsed !== null && Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * `GET /api/money/transactions` の応答を畳む。**純粋関数。**
 *
 * 日付・金額が読めない行は落とす（対応付けようがないため）。1行の欠けで取得全体を
 * 失敗させない方針は `parseMoneySummary` と揃えている。
 */
export function parseMoneyTransactions(payload: unknown): ZaimAideMoneyList {
    const body = payload as Record<string, unknown>
    if (!body || typeof body !== "object") {
        throw new ZaimAideError("unreachable", "AIDEの応答を解釈できませんでした")
    }

    const rawEntries = Array.isArray(body.entries) ? body.entries : []
    const entries: ZaimAideMoneyEntry[] = rawEntries.flatMap((item) => {
        const record = item as Record<string, unknown>
        const date = toText(record?.date)
        const amount = toNumber(record?.amount)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || amount === null) return []

        const items = parseDetailItems(record?.items)
        return [
            {
                id: toMoneyId(record?.id),
                date,
                amount,
                category: toText(record?.category),
                genre: toText(record?.genre),
                account: toText(record?.account),
                toAccount: toText(record?.toAccount),
                place: toText(record?.place),
                name: toText(record?.name),
                comment: toText(record?.comment),
                // 返してこなかった行にキーを作らない（未取得と空を区別できるようにするため）。
                ...(items ? { items } : {}),
            },
        ]
    })

    return {
        entries,
        fetchedAt: toText(body.fetchedAt) || null,
        ageMinutes: toNumber(body.ageMinutes),
        stale: body.stale === true,
        empty: body.empty === true,
        months: parseMonths(body.months),
    }
}

/** `YYYYMM` の配列。形が違う要素は落とし、1件も残らなければ null（=返してこなかった）とみなす。 */
function parseMonths(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null
    const months = value.filter(
        (month): month is string => typeof month === "string" && /^\d{4}(0[1-9]|1[0-2])$/.test(month)
    )
    return months.length > 0 ? months : null
}

/** AIDEの家計簿明細一覧の口。家計簿の取り込みとスマートレシート・Amazonの取り込みが同じものを読む */
export const AIDE_MONEY_TRANSACTIONS_PATH = "/api/money/transactions"

/**
 * 一覧を取りに行くパス。`from`（`YYYY-MM-DD`）を付けるとその日以降だけが返る（AIDE#785）。
 * 期間を絞ると `months` は月まるごと入る月だけになる（直近数日なら空）ので、「見当たらない」の判定には使えない（#1098）。
 */
export function moneyTransactionsPath(from?: string): string {
    return from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? `${AIDE_MONEY_TRANSACTIONS_PATH}?from=${from}` : AIDE_MONEY_TRANSACTIONS_PATH
}

/**
 * 取得済みの `GET /api/money/transactions` の応答（解釈する前の本文）。
 * 1回の取り込みで家計簿の取り込みとスマートレシート・Amazonの取り込みが同じ一覧を読むため、
 * 先に取ったものを渡して2回目の取得を省く（#1090）。
 */
export interface AideMoneyPayload {
    body: unknown
}

/**
 * AIDEが巡回したZaim家計簿明細（今日を含むZaimの月＋前月。aide#481）を取得する。
 * `prefetched` を渡したときはAIDEへ問い合わせず、その応答を解釈する。**キャッシュを読むだけで、Zaimへは取りに行かない。**
 *
 * キャッシュが空でもエラーにしない（`empty: true` で返る）。設定漏れ・接続不可は
 * `ZaimAideError` を投げるので、呼び出し側は「Zaim APIぶんだけで続ける」判断ができる。
 */
export async function fetchZaimMoneyListFromAide(
    prefetched?: AideMoneyPayload,
    options: { from?: string } = {}
): Promise<ZaimAideMoneyList> {
    const payload = prefetched ? prefetched.body : await requestAideJson(moneyTransactionsPath(options.from))
    try {
        return parseMoneyTransactions(payload)
    } catch (cause) {
        if (cause instanceof ZaimAideError) throw cause
        throw new ZaimAideError("unreachable", "AIDEの応答を解釈できませんでした")
    }
}
