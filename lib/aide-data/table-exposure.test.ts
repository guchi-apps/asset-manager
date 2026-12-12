import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { SOURCES } from "@/lib/aide-data/catalog"
import { TABLE_EXPOSURE } from "@/lib/aide-data/table-exposure"

// テーブルの一覧はスキーマの正本から取る（`prisma generate` に依存しない）
const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8")
const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1])
const declared = Object.keys(TABLE_EXPOSURE)

test("スキーマの全テーブルに、公開可否の宣言がある", () => {
    assert.ok(models.includes("User") && models.length > 10, "model を読めていない")
    assert.deepEqual(
        models.filter((m) => !declared.includes(m)),
        [],
        "lib/aide-data/table-exposure.ts に宣言を足してください"
    )
})

test("宣言にあるテーブルは、スキーマに実在する", () => {
    assert.deepEqual(
        declared.filter((t) => !models.includes(t)),
        [],
        "消したテーブルの宣言が残っています"
    )
})

test("expose の情報名は目録に実在し、目録の情報はどれかのテーブルから出ている", () => {
    const sources: string[] = SOURCES.map((s) => s.name)
    const exposed = new Set<string>()
    for (const [table, exposure] of Object.entries(TABLE_EXPOSURE)) {
        if (!("expose" in exposure)) continue
        assert.ok(exposure.expose.length > 0, `${table}: expose が空です`)
        for (const name of exposure.expose) {
            assert.ok(sources.includes(name), `${table}: 目録に無い情報 ${name}`)
            exposed.add(name)
        }
    }
    assert.deepEqual(
        sources.filter((s) => !exposed.has(s)),
        []
    )
})

test("出さないテーブルには理由がある", () => {
    for (const [table, exposure] of Object.entries(TABLE_EXPOSURE)) {
        if ("hidden" in exposure) assert.ok(exposure.hidden.trim(), `${table}: 理由が空です`)
    }
})

test("取引の明細・レシート・給与・認証のテーブルは出さない", () => {
    for (const table of ["User", "Transaction", "LedgerEntry", "LedgerLine", "ReceiptImport", "Salary", "NativeAuthHandoff"]) {
        assert.ok("hidden" in TABLE_EXPOSURE[table], table)
    }
})
