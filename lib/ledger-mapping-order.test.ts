import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildAccountMappingLayout } from "./ledger-mapping-order"

const account = (id: number, groupName: string | null, extra: { kind?: string; hidden?: boolean } = {}) => ({
    id,
    groupName,
    kind: extra.kind ?? "BANK",
    hidden: extra.hidden ?? false,
})
const row = (accountId: number | null, extra: { target?: "ACCOUNT" | "INFO_SOURCE" | null; retired?: boolean; lastEntryDate?: string } = {}) => ({
    accountId,
    target: extra.target === undefined ? (accountId === null ? null : ("ACCOUNT" as const)) : extra.target,
    retired: extra.retired ?? false,
    lastEntryDate: extra.lastEntryDate ?? null,
})

describe("buildAccountMappingLayout", () => {
    it("ポイントと非表示の口座を除いてグループの順を決め、ポイントは別にする", () => {
        const accounts = [
            account(1, "B", { hidden: true }),
            account(2, "B", { kind: "POINT" }),
            account(3, "A"),
            account(4, null),
            account(5, "B"),
        ]
        const layout = buildAccountMappingLayout(accounts.map((a) => row(a.id)), accounts)
        assert.deepEqual(layout.groups.map((g) => g.title), ["A", "B", "未分類"])
        assert.deepEqual(layout.groups.flatMap((g) => g.items.map((i) => i.account.id)), [3, 5, 4])
        assert.deepEqual(layout.points.map((i) => i.account.id), [2])
        assert.deepEqual(layout.hidden.map((i) => i.account.id), [1])
        assert.deepEqual(layout.options.flatMap((o) => o.accounts.map((a) => a.id)), [3, 5, 4, 2])
    })

    it("グループが無ければ口座の順のまま、見出しを付けない", () => {
        const accounts = [account(2, null), account(1, null)]
        const layout = buildAccountMappingLayout([row(1), row(2)], accounts)
        assert.deepEqual(layout.groups.map((g) => g.title), [null])
        assert.deepEqual(layout.groups[0].items.map((i) => i.account.id), [2, 1])
    })

    it("同じ口座の名前は旧口座を後ろにまとめ、未対応・情報源・消えた口座を分ける", () => {
        const old = row(1, { retired: true, lastEntryDate: "2030-01-01" })
        const current = row(1, { lastEntryDate: "2029-01-01" })
        const unmapped = row(null)
        const orphan = row(99)
        const info = row(null, { target: "INFO_SOURCE" })
        const layout = buildAccountMappingLayout([old, current, unmapped, orphan, info], [account(1, null)])
        assert.deepEqual(layout.groups[0].items[0].rows, [current, old])
        assert.deepEqual(layout.unmapped, [unmapped, orphan])
        assert.deepEqual(layout.infoSources, [info])
    })

    it("利用者のグループ名が固定の見出しと同じでも、選択肢のキーは重ならない", () => {
        const accounts = [account(1, "ポイント"), account(2, "未分類"), account(3, null), account(4, null, { kind: "POINT" })]
        const keys = buildAccountMappingLayout([], accounts).options.map((o) => o.key)
        assert.equal(keys.length, 4)
        assert.equal(new Set(keys).size, 4)
    })
})

describe("buildAccountMappingLayout（連携先に従う行）", () => {
    it("未対応にせず、従う口座の下に置く", () => {
        const following = { ...row(null), followsBase: { target: "ACCOUNT" as const, accountId: 1 } }
        const layout = buildAccountMappingLayout([row(1), following], [account(1, null)])
        assert.equal(layout.unmapped.length, 0)
        assert.equal(layout.groups[0].items[0].rows.length, 2)
    })
})
