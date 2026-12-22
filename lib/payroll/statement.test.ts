import assert from "node:assert/strict"
import { describe, it } from "node:test"

import type { AgentStatement } from "./statement"

import {
    buildStatement,
    formatStatementAmount,
    isBeforePayday,
    isEditedAfterImport,
    isSameItemDefinitions,
    pickItemDefinitions,
} from "./statement"
import type { AgentImportLine } from "./agent-import"

const items = [{ id: "a", itemType: "deduction", isTaxable: false }]
const line = (label: string, kind: AgentImportLine["kind"], destination: AgentImportLine["destination"]) => ({
    label,
    amount: 10,
    kind,
    destination,
    destinationLabel: null,
})
const lines = [
    line("時間", "value", "field:overtimeHours"),
    line("基本給", "value", "field:baseSalary"),
    line("総支給", "grossTotal", null),
    line("積立", "value", "item:a"),
    line("控除計", "subtotal", null),
    line("差引", "netTotal", null),
    line("参考", "skip", null),
]
const payload = {
    grossSalary: 100,
    netSalary: 80,
    data: { baseSalary: 100, customItemValues: { a: -20 } },
} as unknown as Parameters<typeof buildStatement>[0]["payload"]

describe("取込明細の表示", () => {
    it("区分と単位を決め、差引支給は入れない", () => {
        const { lines: result } = buildStatement({ lines, payload }, items)
        assert.deepEqual(
            result.map((l) => [l.label, l.group, l.money]),
            [
                ["時間", "other", false],
                ["基本給", "pay", true],
                ["総支給", "pay", true],
                ["積立", "deduction", true],
                ["控除計", "deduction", true],
                ["参考", "other", false],
            ]
        )
        assert.equal(formatStatementAmount(36.6, false), "36.6")
        assert.equal(formatStatementAmount(1000, true), "1,000 円")
    })

    it("反映先の項目定義の変更・削除を検知する", () => {
        const before = pickItemDefinitions(lines, items)
        assert.equal(isSameItemDefinitions(before, items), true)
        assert.equal(isSameItemDefinitions(before, []), false)
        assert.equal(isSameItemDefinitions(before, [{ ...items[0], isTaxable: true }]), false)
    })

    it("取込後の編集を、キー順と項目名の控えに影響されずに判定する", () => {
        const saved = payload as unknown as AgentStatement["saved"]
        const current = { grossSalary: 100, netSalary: 80, data: { customItemValues: { a: -20 }, baseSalary: 100, itemSnapshots: {} } }
        assert.equal(isEditedAfterImport(saved, current), false)
        assert.equal(isEditedAfterImport(saved, { ...current, netSalary: 70 }), true)
        assert.equal(isEditedAfterImport(saved, { ...current, data: { ...current.data, baseSalary: 90 } }), true)
    })

    it("支給日の当日は支給日前ではない", () => {
        assert.equal(isBeforePayday("2030-04-25T00:00:00.000Z", "2030-04-24"), true)
        assert.equal(isBeforePayday("2030-04-25T00:00:00.000Z", "2030-04-25"), false)
    })
})
