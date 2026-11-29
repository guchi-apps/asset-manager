import assert from "node:assert/strict"
import { test } from "node:test"

import { unregisterReceiptFromLedger } from "@/lib/ledger-receipt-service"
import { prisma } from "@/lib/prisma"

/**
 * 分けた取引（元は口座1で2000円）からレシートを外す場面を模す。`merges` は復元のトランザクションが始まるたびに
 * 1件ずつ進む口座の結合で、戻し先の口座をその番号へ付け替える（ロック前に読んだ記録が古くなる。#1709）
 */
function stubUnregister(merges: number[]) {
    const accounts = new Set([1])
    let accountId = 1
    const row = () => {
        const after = { amount: 2360, status: "CONFIRMED", fromAccountId: accountId, counterparty: null, payments: [{ accountId, amount: 2000 }, { accountId: 9, amount: 360 }] }
        const before = { amount: 2000, status: "CONFIRMED", fromAccountId: accountId, counterparty: null, editedFields: [] }
        return { id: 5, kind: "EXPENSE", ...after, editedFields: ["amount", "accounts"], receiptSplitRestore: { before, after } }
    }
    const locked: number[] = []
    const updates: { amount?: number; fromAccountId?: number }[] = []
    const none = { findMany: async () => [] }
    const tx = {
        $queryRaw: async (sql: TemplateStringsArray, _userId: string, id: number) => {
            if (!sql.join("?").includes("FROM LedgerAccount")) return []
            locked.push(id)
            return accounts.has(id) ? [{ id }] : []
        },
        ledgerEntry: { findFirstOrThrow: async () => row(), update: async ({ data }: { data: object }) => void updates.push(data) },
        ledgerPayment: { deleteMany: async () => {} },
        ledgerLine: { deleteMany: async () => {} },
        receiptImport: { update: async () => {}, updateMany: async () => {} },
    }
    Object.assign(prisma, {
        receiptImport: { findFirst: async () => ({ id: 3, ledgerEntryId: 5 }), count: async () => 0 },
        ledgerEntry: { findFirst: async () => row(), findMany: async () => [] },
        ledgerSourceRecord: {
            findMany: async () => [{ provider: "zaim", payload: { amount: 2000, kind: "EXPENSE", name: "品", fromName: null, toName: null, items: null } }],
        },
        ledgerSourceAccountMapping: none,
        ledgerSourceCategoryMapping: none,
        ledgerCategory: none,
        ledgerClassificationRule: none,
        ledgerAccount: none,
        ledgerLine: none,
        $transaction: async (fn: (t: unknown) => Promise<unknown>) => {
            const next = merges.shift()
            if (next != null) {
                accounts.delete(accountId)
                accounts.add(next)
                accountId = next
            }
            return fn(tx)
        },
    })
    return { locked, updates }
}

test("読んだ後に口座が結合されたら、結合先をロックし直してから戻す（#1709）", async () => {
    const { locked, updates } = stubUnregister([2])
    await unregisterReceiptFromLedger("u", 3)
    assert.deepEqual(locked, [1, 2])
    assert.equal(updates.length, 1, "古い口座を見た回は何も書かない")
    assert.equal(updates[0].amount, 2000)
    assert.equal(updates[0].fromAccountId, 2)
})

test("戻し先が付け替わり続けるときは、記録を消さずにやり直しを促す（#1709）", async () => {
    const { updates } = stubUnregister([2, 3, 4])
    await assert.rejects(unregisterReceiptFromLedger("u", 3), /もう一度お試しください/)
    assert.equal(updates.length, 0)
})
