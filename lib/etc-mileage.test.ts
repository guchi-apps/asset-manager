import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parseAccountInput } from "@/lib/ledger-input"
import { buildMileageProgress, parseMfMileage, parseMileageSnapshotInput } from "@/lib/etc-mileage"

describe("buildMileageProgress（還元額とポイント数）", () => {
    it("還元額は日付が最も新しい値をそのまま出し、未来の日付は使わない", () => {
        const p = buildMileageProgress(
            [
                { id: 1, date: "2026-10-01", amount: 9000 },
                { id: 2, date: "2026-11-01", amount: 8000 },
                { id: 3, date: "2026-12-01", amount: 1 },
            ],
            "2026-11-23"
        )
        assert.deepEqual(p.credit, { date: "2026-11-01", amount: 8000, source: "manual" })
        assert.equal(p.points, null)
        assert.deepEqual(p.snapshots.map((s) => s.id), [3, 2, 1])
    })

    it("還元額を削除した行は、ポイント数だけを使う", () => {
        const p = buildMileageProgress(
            [
                { id: 1, date: "2026-11-01", amount: 8000, points: 100 },
                { id: 2, date: "2026-11-20", amount: null, points: 1230, source: "mf" },
            ],
            "2026-11-23"
        )
        assert.equal(p.credit?.amount, 8000)
        assert.deepEqual(p.points, { date: "2026-11-20", value: 1230 })
        assert.deepEqual(p.snapshots.map((s) => s.id), [1])
    })

    it("値が無ければ両方とも null", () => {
        const p = buildMileageProgress([], "2026-11-23")
        assert.deepEqual([p.credit, p.points], [null, null])
    })
})

describe("parseMileageSnapshotInput", () => {
    it("日付と金額を読む。カンマ・円分は取り除く", () => {
        assert.deepEqual(parseMileageSnapshotInput({ date: "2026-11-20", amount: "7,060円分" }, "2026-11-23"), { ok: true, value: { date: "2026-11-20", amount: 7060 } })
    })
    it("未来の日付・実在しない日付・負数・小数は弾く", () => {
        assert.equal(parseMileageSnapshotInput({ date: "2026-11-24", amount: "1" }, "2026-11-23").ok, false)
        assert.equal(parseMileageSnapshotInput({ date: "2026-02-30", amount: "1" }, "2026-11-23").ok, false)
        assert.equal(parseMileageSnapshotInput({ date: "2026-11-20", amount: "-1" }, "2026-11-23").ok, false)
        assert.equal(parseMileageSnapshotInput({ date: "2026-11-20", amount: "1.5" }, "2026-11-23").ok, false)
    })
})

describe("口座の設定（mileageEnabled）", () => {
    it("種類が「その他」の口座だけが ETCマイレージを出せる", () => {
        const on = (kind: string) => {
            const r = parseAccountInput({ name: "ETC 利用照会", kind, mileageEnabled: true })
            return r.ok ? r.value.mileageEnabled : null
        }
        assert.equal(on("OTHER"), true)
        assert.equal(on("BANK"), false)
        assert.equal(on("CARD"), false)
    })
})

describe("parseMfMileage（MEの還元額・ポイント数）", () => {
    const row = (name: string, amount: number, lastUpdatedAt: string | null = "2026-11-20T23:30:00+09:00") => ({ name: `ETCマイレージ／${name}`, amount, lastUpdatedAt })

    it("還元額とポイント数を読み、日付はMEが値を取った日（JST）にする", () => {
        const rows = [row("ETCマイレージポイント(NEXCO)", 1200), row("ETCマイレージポイント(本四)", 30), row("ETCマイレージ還元額", 5000)]
        assert.deepEqual(parseMfMileage(rows, "2026-11-23"), { date: "2026-11-20", amount: 5000, points: 1230 })
    })

    it("取得日が分からない・還元額の行が無いときは取り込まない", () => {
        assert.equal(parseMfMileage([row("ETCマイレージ還元額", 5000, null)], "2026-11-23"), null)
        assert.equal(parseMfMileage([row("ETCマイレージポイント(NEXCO)", 1200)], "2026-11-23"), null)
    })

    it("ポイント数は、ポイント数を持つ最新の値を出す（後の手入力があっても残る）", () => {
        const p = buildMileageProgress([
            { id: 1, date: "2026-11-20", amount: 5000, points: 1230, source: "mf" },
            { id: 2, date: "2026-11-22", amount: 4000, points: null, source: "manual" },
        ], "2026-11-23")
        assert.equal(p.credit?.amount, 4000)
        assert.equal(p.credit?.source, "manual")
        assert.deepEqual(p.points, { date: "2026-11-20", value: 1230 })
    })
})
