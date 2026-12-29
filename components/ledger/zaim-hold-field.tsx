"use client"

import * as React from "react"

import { Checkbox } from "@/components/ui/checkbox"

/**
 * 「Zaimが更新されるまで、この記録の残高を使う」（Issue #2077）。Zaimの更新時刻が取れない口座だけに出す。
 * 時刻が取れる口座は、記録とZaimの新しいほうを自動で選べるので聞かない（`prefersBalanceRecord`）。
 */
export function ZaimHoldField({
    source,
    checked,
    onCheckedChange,
}: {
    /** 残高の取り込み元の名前（Zaim / ME） */
    source: string
    checked: boolean
    onCheckedChange: (checked: boolean) => void
}) {
    return (
        <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(v) => onCheckedChange(v === true)} />
            <span className="min-w-0">
                {source}が更新されるまで、この記録の残高を使う
                <span className="block text-xs text-muted-foreground">
                    更新の時刻が分からない口座があります。{source}の残高が今の金額から変わったら、自動で{source}に戻します。
                </span>
            </span>
        </label>
    )
}
