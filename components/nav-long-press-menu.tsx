"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { useSearchParams } from "next/navigation"
import { ChartLine, Landmark, Layers, List, Settings, Tags, type LucideIcon } from "lucide-react"

import { TabLink } from "@/components/section-nav"
import { useShellPathname } from "@/components/shell-pathname-provider"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import type { SectionTab } from "@/lib/nav-sections"
import { cn } from "@/lib/utils"

/** 長押しとみなすまでの時間 */
const LONG_PRESS_MS = 500
/** これ以上指が動いたら、スクロールやスワイプとみなして長押しにしない */
const MOVE_TOLERANCE_PX = 10

const ITEM_ICONS: Record<string, LucideIcon> = {
    "/ledger?tab=accounts": Landmark,
    "/ledger?tab=entries": List,
    "/ledger?tab=categories": Tags,
    "/assets/analysis": ChartLine,
    "/assets/settings": Settings,
    "/assets/groups": Layers,
}

interface NavLongPressMenuProps {
    label: string
    items: SectionTab[]
    side: "top" | "right" | "bottom"
    /** 開いている間、背景を暗くする（下部タブ） */
    dim?: boolean
    /** メニューの項目を選んだとき（スマホのドロワーを閉じる） */
    onNavigate?: () => void
    /** 長押しを受け付ける要素。DOMへ属性とイベントを渡せる1要素にする */
    children: React.ReactElement
}

/**
 * ナビゲーションの項目を長押しすると、配下の画面へ直接移動できるメニューを出す（Issue #1916）。
 * 短く押したときは項目そのもののリンクがそのまま働く。右クリックはブラウザのメニューのまま。
 */
export function NavLongPressMenu({ label, items, side, dim = false, onNavigate, children }: NavLongPressMenuProps) {
    const [open, setOpen] = React.useState(false)
    const anchorRef = React.useRef<HTMLDivElement>(null)
    const timerRef = React.useRef<number | null>(null)
    const startRef = React.useRef({ x: 0, y: 0 })
    const pointerTypeRef = React.useRef<string | null>(null)
    /** 長押しでメニューを開いた直後の click は、リンクの遷移にしない */
    const longPressedRef = React.useRef(false)

    const cancel = React.useCallback(() => {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current)
        timerRef.current = null
    }, [])

    React.useEffect(() => cancel, [cancel])

    const openByLongPress = () => {
        cancel()
        longPressedRef.current = true
        setOpen(true)
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverAnchor
                asChild
                ref={anchorRef}
                data-menu-open={open}
                // iOSの長押しで出るリンクのプレビューと文字選択を止める
                className="select-none [-webkit-touch-callout:none]"
                onPointerDown={(event: React.PointerEvent) => {
                    longPressedRef.current = false
                    pointerTypeRef.current = event.pointerType
                    cancel()
                    if (event.button !== 0) return
                    startRef.current = { x: event.clientX, y: event.clientY }
                    timerRef.current = window.setTimeout(openByLongPress, LONG_PRESS_MS)
                }}
                onPointerMove={(event: React.PointerEvent) => {
                    const { x, y } = startRef.current
                    if (Math.hypot(event.clientX - x, event.clientY - y) > MOVE_TOLERANCE_PX) cancel()
                }}
                onPointerUp={cancel}
                onPointerCancel={cancel}
                onPointerLeave={cancel}
                onContextMenu={(event: React.MouseEvent) => {
                    // Androidは長押しで contextmenu が飛ぶ。タッチ・ペンのときだけ差し替える
                    if (pointerTypeRef.current === null || pointerTypeRef.current === "mouse") return
                    event.preventDefault()
                    openByLongPress()
                }}
                onDragStart={(event: React.DragEvent) => event.preventDefault()}
                onClickCapture={(event: React.MouseEvent) => {
                    // detail が0の click はキーボード操作なので止めない
                    if (longPressedRef.current && event.detail !== 0) {
                        event.preventDefault()
                        event.stopPropagation()
                    } else {
                        setOpen(false)
                    }
                    longPressedRef.current = false
                }}
            >
                {children}
            </PopoverAnchor>
            {open && dim && createPortal(<div aria-hidden className="fixed inset-0 z-[19] bg-black/40 md:hidden" />, document.body)}
            <PopoverContent
                side={side}
                align={side === "top" ? "center" : "start"}
                sideOffset={side === "top" ? 12 : 8}
                collisionPadding={12}
                aria-label={`${label}のメニュー`}
                className="w-52 rounded-2xl p-1.5 select-none"
                // 指やマウスを離す前に項目へフォーカスを移さない
                onOpenAutoFocus={(event) => event.preventDefault()}
                // 長押しした項目自身への操作（指を離したときのフォーカスなど）では閉じない
                onInteractOutside={(event) => {
                    if (anchorRef.current?.contains(event.target as Node)) event.preventDefault()
                }}
            >
                <MenuItems
                    label={label}
                    items={items}
                    onSelect={() => {
                        setOpen(false)
                        onNavigate?.()
                    }}
                />
            </PopoverContent>
        </Popover>
    )
}

/** `useSearchParams` を使うため、開いたときだけ描画する */
function MenuItems({ label, items, onSelect }: { label: string; items: SectionTab[]; onSelect: () => void }) {
    const pathname = useShellPathname()
    const tab = useSearchParams().get("tab")
    const current = tab ? `${pathname}?tab=${tab}` : pathname

    return (
        <>
            <p className="px-3 pt-1.5 pb-1 text-[11px] text-muted-foreground">{label}</p>
            <ul>
                {items.map((item) => {
                    const Icon = ITEM_ICONS[item.url]
                    const isCurrent = item.url === current
                    return (
                        <li key={item.url}>
                            <TabLink
                                href={item.url}
                                onClick={onSelect}
                                aria-current={isCurrent ? "page" : undefined}
                                className={cn(
                                    "flex h-12 items-center gap-3 rounded-xl px-3 text-[15px] hover:bg-muted active:bg-muted",
                                    isCurrent && "bg-muted text-primary"
                                )}
                            >
                                {Icon && <Icon className="size-5 shrink-0" />}
                                {item.title}
                            </TabLink>
                        </li>
                    )
                })}
            </ul>
        </>
    )
}
