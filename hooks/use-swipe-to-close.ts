import * as React from "react"

import { DRAG_HANDLE_ATTR, canStartSwipe, shouldCloseSwipe, swipeDirection } from "@/lib/sheet-swipe"

type Gesture = {
    id: number
    x: number
    y: number
    lastY: number
    lastT: number
    v: number
    height: number
    active: boolean
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null) {
    if (typeof ref === "function") ref(value)
    else if (ref) ref.current = value
}

/**
 * 下から出るシート・ダイアログを、下へ引いて閉じる（#1999）。指に追従し、暗幕の濃さも引いた量に連動する。
 *
 * React のイベントではなく DOM の `addEventListener` で付ける。React のイベントはポータルに出した
 * 子モーダルからも親へ伝わるため、子を引いたつもりで親まで閉じてしまう。
 */
export function useSwipeToClose({
    enabled,
    isAllowed,
    ref,
}: {
    enabled: boolean
    /** 操作を始めるたびに呼ぶ追加の条件（画面幅など） */
    isAllowed?: () => boolean
    /** 呼び出し側が同じ要素へ付ける ref */
    ref?: React.Ref<HTMLDivElement>
}) {
    const [node, setNode] = React.useState<HTMLDivElement | null>(null)
    const closeRef = React.useRef<HTMLButtonElement>(null)
    const [dragY, setDragY] = React.useState(0)
    const [dragging, setDragging] = React.useState(false)
    const [dismissing, setDismissing] = React.useState(false)
    const latest = React.useRef({ enabled, isAllowed, dismissing })
    React.useEffect(() => {
        latest.current = { enabled, isAllowed, dismissing }
    })

    const setRefs = React.useCallback(
        (element: HTMLDivElement | null) => {
            setNode(element)
            assignRef(ref, element)
        },
        [ref]
    )

    React.useEffect(() => {
        if (!node) return
        let gesture: Gesture | null = null
        let timer: number | undefined

        const start = (id: number, x: number, y: number, t: number, target: EventTarget | null) => {
            const { enabled, isAllowed, dismissing } = latest.current
            if (!enabled || dismissing || (isAllowed && !isAllowed())) return
            if (!(target instanceof HTMLElement || target instanceof SVGElement)) return
            // 入力中の欄の上は、カーソル移動や文字選択に使う
            if (target === document.activeElement && target.matches("input, textarea, [contenteditable]")) return
            if (!canStartSwipe<Element>(target, node, (el) => getComputedStyle(el).touchAction)) return
            gesture = { id, x, y, lastY: y, lastT: t, v: 0, height: node.offsetHeight, active: false }
        }
        const move = (g: Gesture, x: number, y: number, t: number, event: Event) => {
            if (!g.active) {
                const direction = swipeDirection(x - g.x, y - g.y)
                if (direction === "wait") return
                if (direction === "ignore" || !event.cancelable) {
                    gesture = null
                    return
                }
                g.active = true
                setDragging(true)
            }
            if (event.cancelable) event.preventDefault()
            if (t > g.lastT) g.v = (y - g.lastY) / (t - g.lastT)
            g.lastY = y
            g.lastT = t
            // 上へは動かさない
            setDragY(Math.max(0, y - g.y))
        }
        const end = (y: number, t: number, cancelled: boolean) => {
            const g = gesture
            gesture = null
            if (!g?.active) return
            setDragging(false)
            const dy = Math.max(0, y - g.y)
            // 指を止めてから離したときは、はじいたことにしない
            const velocity = t - g.lastT > 100 ? 0 : g.v
            // 引いたあとに、指の下のボタンが押されたことにならないようにする
            if (dy > 8) {
                const swallow = (event: Event) => {
                    event.preventDefault()
                    event.stopPropagation()
                }
                node.addEventListener("click", swallow, { capture: true, once: true })
                window.setTimeout(() => node.removeEventListener("click", swallow, { capture: true }), 50)
            }
            if (cancelled || !shouldCloseSwipe(dy, velocity, g.height)) {
                setDragY(0)
                return
            }
            // 下まで送りきってから閉じる。Radixの閉じるアニメは0位置から始まるため、このときは無効にする
            setDismissing(true)
            setDragY(g.height)
            timer = window.setTimeout(() => {
                closeRef.current?.click()
                timer = window.setTimeout(() => {
                    setDismissing(false)
                    setDragY(0)
                }, 100)
            }, 200)
        }

        const findTouch = (list: TouchList) => Array.from(list).find((touch) => touch.identifier === gesture?.id)
        const onTouchStart = (event: TouchEvent) => {
            if (event.touches.length > 1) {
                end(gesture?.y ?? 0, event.timeStamp, true)
                return
            }
            const touch = event.changedTouches[0]
            start(touch.identifier, touch.clientX, touch.clientY, event.timeStamp, event.target)
        }
        const onTouchMove = (event: TouchEvent) => {
            const touch = findTouch(event.changedTouches)
            if (gesture && touch) move(gesture, touch.clientX, touch.clientY, event.timeStamp, event)
        }
        const onTouchEnd = (event: TouchEvent) => {
            const touch = findTouch(event.changedTouches)
            if (touch) end(touch.clientY, event.timeStamp, event.type === "touchcancel")
        }

        // マウスは本文のドラッグが文字選択になるため、つまみだけで受ける
        const MOUSE = -1
        const onMouseMove = (event: MouseEvent) => {
            if (gesture?.id === MOUSE) move(gesture, event.clientX, event.clientY, event.timeStamp, event)
        }
        const onMouseUp = (event: MouseEvent) => {
            window.removeEventListener("mousemove", onMouseMove)
            window.removeEventListener("mouseup", onMouseUp)
            if (gesture?.id === MOUSE) end(event.clientY, event.timeStamp, false)
        }
        const onMouseDown = (event: MouseEvent) => {
            if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest(`[${DRAG_HANDLE_ATTR}]`)) return
            start(MOUSE, event.clientX, event.clientY, event.timeStamp, event.target)
            if (!gesture) return
            // 引いている間に文字が選択されないようにする
            event.preventDefault()
            window.addEventListener("mousemove", onMouseMove)
            window.addEventListener("mouseup", onMouseUp)
        }

        node.addEventListener("touchstart", onTouchStart, { passive: true })
        node.addEventListener("touchmove", onTouchMove, { passive: false })
        node.addEventListener("touchend", onTouchEnd)
        node.addEventListener("touchcancel", onTouchEnd)
        node.addEventListener("mousedown", onMouseDown)
        return () => {
            node.removeEventListener("touchstart", onTouchStart)
            node.removeEventListener("touchmove", onTouchMove)
            node.removeEventListener("touchend", onTouchEnd)
            node.removeEventListener("touchcancel", onTouchEnd)
            node.removeEventListener("mousedown", onMouseDown)
            window.removeEventListener("mousemove", onMouseMove)
            window.removeEventListener("mouseup", onMouseUp)
            window.clearTimeout(timer)
            // 閉じている途中で外れた場合も、次に開いたときは元の位置から始める
            setDragY(0)
            setDragging(false)
            setDismissing(false)
        }
    }, [node])

    const moved = dragY > 0 || dismissing

    return {
        setRefs,
        closeRef,
        dismissing,
        contentStyle: moved
            ? ({ transform: `translateY(${dragY}px)`, transition: dragging ? "none" : "transform 200ms ease-out" } as const)
            : null,
        overlayStyle: moved
            ? ({ opacity: dismissing ? 0 : Math.max(0, 1 - dragY / 400), transition: dragging ? "none" : "opacity 200ms ease-out" } as const)
            : undefined,
    }
}
