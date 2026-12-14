"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useShellPathname } from "@/components/shell-pathname-provider"
import { Camera, LayoutDashboard, Menu, NotebookPen, PenLine, Plus, Wallet } from "lucide-react"

import { canUseReceiptsAction } from "@/app/actions/receipts"
import { NavLongPressMenu } from "@/components/nav-long-press-menu"
import { useReceiptCapture } from "@/components/receipts/receipt-import-provider"
import { Sheet, SheetContent, SheetDescription, SheetDragHandle, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useSidebar } from "@/components/ui/sidebar"
import { LONG_PRESS_MENUS, resolveMainMenu } from "@/lib/nav-sections"
import { cn } from "@/lib/utils"

/**
 * スマホの下部タブ（Issue #819）。毎日の入力が片手で届くように、家計簿の操作を5つ並べる。
 * 分析・定期払い・給与・設定は「その他」からサイドバーを開いて辿る。PC（md以上）では出さない。
 * 家計簿・投資資産は長押しで配下の画面を選べる（Issue #1916）。
 */
export function BottomNav() {
    const pathname = useShellPathname()
    const menu = resolveMainMenu(pathname)
    const { setOpenMobile } = useSidebar()
    const router = useRouter()
    const [addOpen, setAddOpen] = React.useState(false)
    /** レシート取込は管理者のアカウントだけ（サーバー側でも弾く）。シートを初めて開いたときに確かめる */
    const [canReceipt, setCanReceipt] = React.useState<boolean | null>(null)
    const capture = useReceiptCapture()

    React.useEffect(() => {
        if (!addOpen || canReceipt !== null) return
        void canUseReceiptsAction().then(setCanReceipt, () => setCanReceipt(false))
    }, [addOpen, canReceipt])

    const item = "flex h-full flex-1 flex-col items-center justify-center gap-0.5 rounded-[1.625rem] text-[11px] transition-colors"
    /** 選択中のタブは半透明の白い粒で囲む */
    const activeItem = "bg-[var(--glass-active)] shadow-[inset_0_1px_0_oklch(1_0_0/60%),0_1px_4px_oklch(0_0_0/8%)]"

    /** 長押しメニューを開いている間は、押した項目を持ち上げて示す */
    const menuAnchorItem = "data-[menu-open=true]:scale-110 data-[menu-open=true]:bg-[var(--glass-active)] transition-all"

    return (
        <nav
            aria-label="主なメニュー"
            className="fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-20 flex h-[var(--bottom-nav-body-height)] items-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-1.5 shadow-[var(--glass-shadow)] backdrop-blur-xl backdrop-saturate-150 md:hidden"
        >
            <Link href="/" className={cn(item, menu === "home" ? cn("text-primary", activeItem) : "text-muted-foreground")}>
                <LayoutDashboard className="size-5" />
                ホーム
            </Link>
            <NavLongPressMenu label="家計簿" items={LONG_PRESS_MENUS.ledger ?? []} side="top" dim>
                <Link href="/ledger" className={cn(item, menuAnchorItem, menu === "ledger" ? cn("text-primary", activeItem) : "text-muted-foreground")}>
                    <NotebookPen className="size-5" />
                    家計簿
                </Link>
            </NavLongPressMenu>
            <button type="button" onClick={() => setAddOpen(true)} className={cn(item, "text-primary")} aria-label="取引を追加">
                <Plus className="size-5" />
                追加
            </button>
            <NavLongPressMenu label="投資資産" items={LONG_PRESS_MENUS.assets ?? []} side="top" dim>
                <Link href="/assets" className={cn(item, menuAnchorItem, menu === "assets" ? cn("text-primary", activeItem) : "text-muted-foreground")}>
                    <Wallet className="size-5" />
                    投資資産
                </Link>
            </NavLongPressMenu>
            <button type="button" onClick={() => setOpenMobile(true)} className={cn(item, "text-muted-foreground")}>
                <Menu className="size-5" />
                その他
            </button>
            <Sheet open={addOpen} onOpenChange={setAddOpen}>
                <SheetContent side="bottom" showCloseButton={false} className="gap-3 rounded-t-2xl pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
                    <SheetDragHandle className="-mb-3" />
                    <SheetHeader className="pt-2">
                        <SheetTitle>取引を追加</SheetTitle>
                        <SheetDescription>追加のしかたを選んでください</SheetDescription>
                    </SheetHeader>
                    <div className="grid gap-2 px-4">
                        {canReceipt !== false && (
                            <button
                                type="button"
                                disabled={canReceipt === null}
                                onClick={() => {
                                    // 「取引を追加」を閉じて、すぐカメラ画面を出す（Issue #1087）
                                    setAddOpen(false)
                                    capture.open()
                                }}
                                className="flex items-center gap-3 rounded-xl border p-4 text-left disabled:opacity-60"
                            >
                                <Camera className="size-6" />
                                <span>
                                    <span className="block font-medium">レシートから読み込む</span>
                                    <span className="block text-xs text-muted-foreground">続けて何枚でも撮れます。AIが裏で明細を作ります</span>
                                </span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                setAddOpen(false)
                                router.push("/ledger?add=1")
                            }}
                            className="flex items-center gap-3 rounded-xl border p-4 text-left disabled:opacity-60"
                        >
                            <PenLine className="size-6" />
                            <span>
                                <span className="block font-medium">手入力で追加</span>
                                <span className="block text-xs text-muted-foreground">金額・カテゴリを入力します</span>
                            </span>
                        </button>
                    </div>
                </SheetContent>
            </Sheet>
        </nav>
    )
}
