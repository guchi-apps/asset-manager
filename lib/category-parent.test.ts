import { test } from "node:test"
import assert from "node:assert/strict"
import { canSetParent } from "./category-parent"

// 1 ← 2 ← 3、4 は単独
const categories = [
    { id: 1, parentId: null },
    { id: 2, parentId: 1 },
    { id: 3, parentId: 2 },
    { id: 4, parentId: null },
]

test("本人の資産は親にできる", () => {
    assert.equal(canSetParent(categories, 4, 1), true)
    assert.equal(canSetParent(categories, undefined, 3), true)
})

test("一覧に無い資産は親にできない", () => {
    assert.equal(canSetParent(categories, 4, 99), false)
    assert.equal(canSetParent(categories, undefined, 99), false)
})

test("自分自身・子・孫は親にできない", () => {
    assert.equal(canSetParent(categories, 1, 1), false)
    assert.equal(canSetParent(categories, 1, 2), false)
    assert.equal(canSetParent(categories, 1, 3), false)
})

test("すでに循環している親の下には付けられないが、止まる", () => {
    const looped = [
        { id: 1, parentId: 2 },
        { id: 2, parentId: 1 },
        { id: 3, parentId: null },
    ]
    assert.equal(canSetParent(looped, 3, 1), false)
})
