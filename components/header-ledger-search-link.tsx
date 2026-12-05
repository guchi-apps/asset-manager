"use client"

import Link from "next/link"
import { Search } from "lucide-react"
import { useShellPathname } from "@/components/shell-pathname-provider"

/**
 * ヘッダー右上の「明細を検索」アイコン（Issue #1755）。家計簿の本体（`/ledger`）にだけ、全部の画面幅で出す。
 */
export function HeaderLedgerSearchLink() {
    const pathname = useShellPathname()
    if (pathname !== "/ledger") return null

    return (
        <Link
            href="/ledger/search"
            aria-label="明細を検索"
            title="明細を検索"
            className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
            <Search className="size-5" />
        </Link>
    )
}
