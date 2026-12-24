"use client"

import * as React from "react"
import { Calculator } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { LIFE_PLAN_LIMITS } from "@/lib/life-plan"

const REGION_STORAGE_KEY = "life-plan-estimate-region"

/** 地域は何度も打たずに済むよう、この端末にだけ覚える */
export function useEstimateInputs(resetKey: unknown) {
    const [region, setRegion] = React.useState("")
    const [note, setNote] = React.useState("")

    React.useEffect(() => {
        if (resetKey === undefined) return
        setNote("")
        try {
            setRegion(window.localStorage.getItem(REGION_STORAGE_KEY) ?? "")
        } catch {
            // 保存領域が使えなくても、入力はできる
        }
    }, [resetKey])

    const changeRegion = (value: string) => {
        setRegion(value)
        try {
            window.localStorage.setItem(REGION_STORAGE_KEY, value)
        } catch {
            // 同上
        }
    }
    return { region, setRegion: changeRegion, note, setNote }
}

/**
 * AIの見積もりを1件ずつ呼ぶ。ダイアログを閉じた・別の行に切り替えた・入力を変えたあとに
 * 返ってきた応答は捨てる（別の行の欄へ入れないため）。
 */
export function useEstimateRequest(resetKey: unknown) {
    const [pending, setPending] = React.useState(false)
    const sequence = React.useRef(0)

    const cancel = React.useCallback(() => {
        sequence.current++
        setPending(false)
    }, [])

    React.useEffect(() => cancel, [resetKey, cancel])

    const start = async <T,>(request: () => Promise<T>, done: (result: T | null) => void) => {
        const id = ++sequence.current
        setPending(true)
        let result: T | null = null
        try {
            result = await request()
        } catch (error) {
            console.error("Failed to request life plan estimate:", error)
        }
        if (id !== sequence.current) return
        setPending(false)
        done(result)
    }
    return { pending, start, cancel }
}

/** 地域・補足の入力と「AIで見積もる」ボタン。渡す情報を明記する */
export function AiEstimateBox({
    inputs,
    notePlaceholder,
    sentInfo,
    pending,
    onEstimate,
    children,
}: {
    inputs: ReturnType<typeof useEstimateInputs>
    notePlaceholder: string
    sentInfo: string
    pending: boolean
    onEstimate: () => void
    children?: React.ReactNode
}) {
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-md border bg-muted/30 p-3">
            <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">住んでいる地域（任意）</span>
                <Input
                    value={inputs.region}
                    maxLength={LIFE_PLAN_LIMITS.maxRegionLength}
                    onChange={(e) => inputs.setRegion(e.target.value)}
                    placeholder="例: 東京23区、地方の県庁所在地"
                    className="h-9"
                />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">補足・希望（任意）</span>
                <Textarea
                    value={inputs.note}
                    maxLength={LIFE_PLAN_LIMITS.maxNoteLength}
                    onChange={(e) => inputs.setNote(e.target.value)}
                    placeholder={notePlaceholder}
                    rows={2}
                />
            </label>
            <Button type="button" variant="outline" size="sm" onClick={onEstimate} disabled={pending}>
                <Calculator className="size-3.5" />
                {pending ? "見積もり中…（数十秒かかることがあります）" : "AIで見積もる"}
            </Button>
            <p className="text-[11px] text-muted-foreground">{sentInfo}</p>
            {children}
        </div>
    )
}
