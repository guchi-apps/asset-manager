"use client"

import * as React from "react"
import { useParams } from "next/navigation"
import { useShellPathname } from "@/components/shell-pathname-provider"
import { getCategoryDetails } from "@/app/actions/categories"
import { resolveMainMenu } from "@/lib/nav-sections"

export function PageTitle() {
    const pathname = useShellPathname()
    const params = useParams()
    const [title, setTitle] = React.useState("")

    React.useEffect(() => {
        const fetchTitle = async () => {
            if (pathname === "/") {
                setTitle("ホーム")
            } else if (pathname === "/asset-trend") {
                setTitle("資産の推移")
            } else if (pathname === "/assets" || pathname === "/assets/settings" || pathname === "/assets/groups" || pathname === "/assets/analysis") {
                setTitle("投資資産")
            } else if (pathname?.startsWith("/assets/")) {
                const id = params?.id
                if (id) {
                    try {
                        const data = await getCategoryDetails(Number(id))
                        if (data) {
                            setTitle(data.name)
                        } else {
                            setTitle("資産詳細")
                        }
                    } catch {
                        setTitle("資産詳細")
                    }
                } else {
                    setTitle("投資資産")
                }
            } else if (pathname === "/ledger/search") {
                setTitle("明細を検索")
            } else if (pathname === "/ledger") {
                setTitle("家計簿")
            } else if (pathname === "/ledger/review" || pathname === "/ledger/zaim-review" || pathname === "/receipts") {
                setTitle("外部連携")
            } else if (pathname?.startsWith("/receipts/")) {
                setTitle("明細の確認")
            } else if (pathname === "/credit-cards") {
                setTitle("クレジットカード")
            } else if (pathname === "/subscriptions" || pathname?.startsWith("/subscriptions/")) {
                setTitle("定期払い")
            } else if (resolveMainMenu(pathname ?? "") === "payroll") {
                setTitle("給与")
            } else if (resolveMainMenu(pathname ?? "") === "tax") {
                setTitle("税金")
            } else if (resolveMainMenu(pathname ?? "") === "analysis") {
                setTitle("分析")
            } else if (resolveMainMenu(pathname ?? "") === "dataFetch") {
                setTitle("データ連携")
            } else {
                setTitle("投資資産")
            }
        }

        fetchTitle()
    }, [pathname, params])

    return (
        <span className="font-semibold text-sm transition-colors animate-in fade-in duration-500">
            {title}
        </span>
    )
}
