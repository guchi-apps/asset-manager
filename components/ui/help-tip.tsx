"use client"

import * as React from "react"
import { CircleHelp } from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

/**
 * 優先度の低い説明を「？」の中に隠す（#2061）。
 * ツールチップはスマホで開けないため、押して開くポップオーバーにしている。
 * ボタンなので、`<Label>` や別のボタン（開閉の見出しなど）の内側には置かない。
 */
export function HelpTip({
    children,
    label = "説明を表示",
    className,
}: {
    children: React.ReactNode
    label?: string
    className?: string
}) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    className={cn(
                        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full align-middle text-muted-foreground after:absolute after:-inset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        className
                    )}
                >
                    <CircleHelp className="size-4" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={12} className="w-72 max-w-[calc(100vw-1.5rem)] p-3 text-left text-xs font-normal leading-relaxed whitespace-normal">
                {children}
            </PopoverContent>
        </Popover>
    )
}
