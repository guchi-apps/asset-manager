import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { DRAG_HANDLE_ATTR, NO_SWIPE_ATTR, canStartSwipe, shouldCloseSwipe, swipeDirection, type SwipeNode } from "./sheet-swipe"

type Node = SwipeNode & { touchAction: string }

function node(parent: Node | null, props: { scrollTop?: number; scrollable?: boolean; attr?: string; touchAction?: string } = {}): Node {
    return {
        parentElement: parent,
        scrollTop: props.scrollTop ?? 0,
        scrollHeight: props.scrollable ? 800 : 400,
        clientHeight: 400,
        touchAction: props.touchAction ?? "auto",
        hasAttribute: (name) => name === props.attr,
    }
}

const can = (target: Node, root: Node) => canStartSwipe(target, root, (n) => n.touchAction)

describe("canStartSwipe", () => {
    it("一番上を表示中なら本文からも始められる", () => {
        const root = node(null)
        assert.equal(can(node(node(root, { scrollable: true })), root), true)
    })

    it("途中までスクロールしている領域の中では始めない", () => {
        const root = node(null)
        assert.equal(can(node(node(root, { scrollable: true, scrollTop: 30 })), root), false)
        const scrolledRoot = node(null, { scrollable: true, scrollTop: 30 })
        assert.equal(can(node(scrolledRoot), scrolledRoot), false)
    })

    it("つまみはスクロール位置や touch-action にかかわらず始められる", () => {
        const root = node(null, { scrollable: true, scrollTop: 30 })
        const handle = node(root, { attr: DRAG_HANDLE_ATTR, touchAction: "none" })
        assert.equal(can(node(handle), root), true)
    })

    it("除外指定と touch-action: none の上では始めない", () => {
        const root = node(null)
        assert.equal(can(node(node(root, { attr: NO_SWIPE_ATTR })), root), false)
        assert.equal(can(node(root, { touchAction: "none" }), root), false)
    })

    it("シートの外の要素では始めない", () => {
        assert.equal(can(node(node(null)), node(null)), false)
    })
})

describe("swipeDirection", () => {
    it("下向きが勝つときだけ閉じる操作にする", () => {
        assert.equal(swipeDirection(0, 0), "wait")
        assert.equal(swipeDirection(1, 3), "drag")
        assert.equal(swipeDirection(5, 3), "ignore")
        assert.equal(swipeDirection(0, -3), "ignore")
    })
})

describe("shouldCloseSwipe", () => {
    it("十分引くか、素早くはじいたら閉じる", () => {
        assert.equal(shouldCloseSwipe(121, 0, 600), true)
        assert.equal(shouldCloseSwipe(100, 0, 600), false)
        assert.equal(shouldCloseSwipe(61, 0, 200), true)
        assert.equal(shouldCloseSwipe(60, 0.8, 600), true)
        assert.equal(shouldCloseSwipe(30, 0.8, 600), false)
    })
})
