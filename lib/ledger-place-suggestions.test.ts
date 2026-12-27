import assert from "node:assert/strict"
import { test } from "node:test"

import { filterPlaceSuggestions, mergePlaceRows } from "./ledger-place-suggestions"

test("表記ゆれをまとめ、最後に使った表記を残して最近使った順に並べる", () => {
    const merged = mergePlaceRows([
        { place: "ABCマート", count: 2, lastDate: "2026-01-01" },
        { place: "ａｂｃマート", count: 3, lastDate: "2026-03-01" },
        { place: "みなと薬局", count: 1, lastDate: "2026-02-01" },
        { place: "  ", count: 1, lastDate: "2026-04-01" },
        { place: null, count: 1, lastDate: "2026-04-01" },
    ])
    assert.deepEqual(merged, [
        { name: "ａｂｃマート", count: 5, lastDate: "2026-03-01" },
        { name: "みなと薬局", count: 1, lastDate: "2026-02-01" },
    ])
})

test("部分一致で絞り込み、入力欄と同じ名前は出さず、件数を制限する", () => {
    const all = mergePlaceRows([
        { place: "Cafe Alpha", count: 1, lastDate: "2026-03-01" },
        { place: "Cafe Beta", count: 1, lastDate: "2026-02-01" },
        { place: "みなと薬局", count: 1, lastDate: "2026-01-01" },
    ])
    assert.deepEqual(filterPlaceSuggestions(all, "ｃａｆｅ").map((s) => s.name), ["Cafe Alpha", "Cafe Beta"])
    assert.deepEqual(filterPlaceSuggestions(all, "Cafe Alpha"), [])
    assert.deepEqual(filterPlaceSuggestions(all, "", 2).map((s) => s.name), ["Cafe Alpha", "Cafe Beta"])
})
