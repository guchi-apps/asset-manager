"use client"

import * as React from "react"

import { getExternalBalancesAction } from "@/app/actions/ledger"
import type { ExternalBalance } from "@/lib/ledger-external-balance"
import type { PointSettingView } from "@/lib/ledger-points"
import type { ZaimPoint } from "@/lib/zaim-aide"

/**
 * 明細が届く口座の、Zaimの現在の残高（#881）。画面を開いたあとに読むので、AIDEが遅くても一覧は先に出る。
 * 読めないときは空のまま（家計簿の計算の残高だけを出す）
 */
export function useExternalBalances(accountKey: string, enabled = true) {
    const [balances, setBalances] = React.useState<Map<number, ExternalBalance>>(new Map())
    const [fetchedAt, setFetchedAt] = React.useState<string | null>(null)
    const [points, setPoints] = React.useState<ZaimPoint[]>([])
    const [pointSettings, setPointSettings] = React.useState<Record<string, PointSettingView>>({})
    // 設定を保存したあとに同じ読み込みをやり直すための番号（#1603）
    const [reloadKey, setReloadKey] = React.useState(0)
    const [error, setError] = React.useState<string | null>(null)
    React.useEffect(() => {
        // 明細画面のダイアログだけの使い方（#1051）では一覧を出さないので、Zaimの残高は読まない
        if (!enabled) return
        let cancelled = false
        getExternalBalancesAction()
            .then((result) => {
                if (cancelled || !result) return
                if (!result.success) {
                    setError(result.error)
                    return
                }
                setError(null)
                setBalances(new Map(result.data.balances.map((b) => [b.accountId, b])))
                setFetchedAt(result.data.fetchedAt)
                setPoints(result.data.points)
                setPointSettings(result.data.pointSettings ?? {})
            })
            .catch(() => {
                if (!cancelled) setError("Zaimの残高を読めませんでした")
            })
        return () => {
            cancelled = true
        }
    }, [accountKey, enabled, reloadKey])
    const reload = React.useCallback(() => setReloadKey((k) => k + 1), [])
    return { balances, fetchedAt, points, pointSettings, reload, error }
}
