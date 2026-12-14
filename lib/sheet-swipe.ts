/** 下から出るシートを下スワイプで閉じる操作の判定（#1999）。DOMに依存しない部分だけを置く */

/** この属性を付けた領域は、どこで引いても閉じる操作を始められる（つまみ・見出し） */
export const DRAG_HANDLE_ATTR = "data-sheet-drag-handle"
/** この属性を付けた領域では閉じる操作を始めない（ホイールなど、縦の操作を自分で使うもの） */
export const NO_SWIPE_ATTR = "data-sheet-no-swipe"

export type SwipeNode = {
    scrollTop: number
    scrollHeight: number
    clientHeight: number
    parentElement: SwipeNode | null
    hasAttribute(name: string): boolean
}

/**
 * 触れた要素からシート本体までをたどり、下へ引いたら閉じる操作にしてよいかを返す。
 * 途中までスクロールしている領域・`touch-action: none` の領域（並べ替えのつまみ等）の上では始めない。
 */
export function canStartSwipe<T extends SwipeNode>(target: T, root: T, touchActionOf: (node: T) => string): boolean {
    for (let node: T | null = target; node; node = node.parentElement as T | null) {
        if (node.hasAttribute(DRAG_HANDLE_ATTR)) return true
        if (node.hasAttribute(NO_SWIPE_ATTR)) return false
        if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return false
        if (touchActionOf(node) === "none") return false
        if (node === root) return true
    }
    return false
}

/**
 * 指が動いた向きから、閉じる操作（drag）か別の操作（ignore）かを決める。まだ動いていなければ wait。
 * iOSは最初の touchmove を止めないとスクロールが始まって取り消せないため、遊びは設けない。
 */
export function swipeDirection(dx: number, dy: number): "wait" | "drag" | "ignore" {
    if (dx === 0 && dy === 0) return "wait"
    return dy > 0 && dy > Math.abs(dx) ? "drag" : "ignore"
}

/** 指を離した位置と速さ（px/ms）から、閉じるかどうかを返す */
export function shouldCloseSwipe(dy: number, velocity: number, height: number): boolean {
    return dy > Math.min(120, height * 0.3) || (velocity > 0.6 && dy > 48)
}
