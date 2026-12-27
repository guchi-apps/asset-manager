/**
 * 「お店・相手」の入力欄に出す、以前登録したお店の候補（Issue #2112）。
 *
 * DBもサーバーの機能も使わないので、クライアントからも読み込める。
 */

import { normalizeForMatch } from "@/lib/ledger-rules"

/** 一覧に出す件数 */
export const PLACE_SUGGESTION_LIMIT = 6

export interface PlaceSuggestion {
    name: string
    /** 登録した回数 */
    count: number
    /** 最後に登録した日（`YYYY-MM-DD`） */
    lastDate: string
}

/**
 * 表記ゆれ（全角・半角、大文字・小文字、空白）をまとめ、最近使った順に並べる。
 * まとめた中では、最後に使った表記を名前にする。
 */
export function mergePlaceRows(rows: ReadonlyArray<{ place: string | null; count: number; lastDate: string | null }>): PlaceSuggestion[] {
    const merged = new Map<string, PlaceSuggestion>()
    for (const row of rows) {
        const name = row.place?.trim()
        if (!name || !row.lastDate) continue
        const key = normalizeForMatch(name)
        const prev = merged.get(key)
        if (!prev) {
            merged.set(key, { name, count: row.count, lastDate: row.lastDate })
            continue
        }
        prev.count += row.count
        if (row.lastDate > prev.lastDate) {
            prev.name = name
            prev.lastDate = row.lastDate
        }
    }
    return [...merged.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate) || b.count - a.count || a.name.localeCompare(b.name, "ja"))
}

/** 入力中の文字を含むお店に絞る。入力欄と同じ名前は、選んでも変わらないので出さない */
export function filterPlaceSuggestions(all: readonly PlaceSuggestion[], input: string, limit = PLACE_SUGGESTION_LIMIT): PlaceSuggestion[] {
    const query = normalizeForMatch(input)
    return all.filter((s) => s.name !== input && normalizeForMatch(s.name).includes(query)).slice(0, limit)
}
