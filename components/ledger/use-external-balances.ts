"use client"

import * as React from "react"

import { getExternalBalancesAction } from "@/app/actions/ledger"
import { unreadExternalSources, type ExternalBalance, type SavedExternalBalance } from "@/lib/ledger-external-balance"
import type { MfReadStatus } from "@/lib/ledger-external-balance-service"
import { MF_PROVIDER } from "@/lib/ledger-sources/mapping"
import type { PointSettingView } from "@/lib/ledger-points"
import type { ZaimPoint } from "@/lib/zaim-aide"

/**
 * 明細が届く口座の、Zaimの現在の残高（#881）。画面を開いたあとに読むので、AIDEが遅くても一覧は先に出る。
 * 読めないときは空のまま（家計簿の計算の残高だけを出す）
 */
export function useExternalBalances(accountKey: string, enabled = true) {
    const [balances, setBalances] = React.useState<Map<number, ExternalBalance>>(new Map())
    const [saved, setSaved] = React.useState<Map<number, SavedExternalBalance>>(new Map())
    const [fetchedAt, setFetchedAt] = React.useState<string | null>(null)
    const [mf, setMf] = React.useState<MfReadStatus | null>(null)
    const [unmatched, setUnmatched] = React.useState<Map<number, string>>(new Map())
    const [points, setPoints] = React.useState<ZaimPoint[]>([])
    const [pointSettings, setPointSettings] = React.useState<Record<string, PointSettingView>>({})
    // 設定を保存したあとに同じ読み込みをやり直すための番号（#1603）
    const [reloadKey, setReloadKey] = React.useState(0)
    const [error, setError] = React.useState<string | null>(null)
    // `error` がZaimだけの失敗か（MEの口座に「読めなかった」を出さないため。#2167）
    const [zaimOnly, setZaimOnly] = React.useState(false)
    // 今回の読み込みでETCマイレージの値が新しくなった（#2230）
    const [mileageUpdated, setMileageUpdated] = React.useState(false)
    // 読み込みが終わった（成功・失敗）か。終わる前に保存すると「Zaimが更新されるまで使う」が付かない（#2082）
    const [settled, setSettled] = React.useState(false)
    React.useEffect(() => {
        // 明細画面のダイアログだけの使い方（#1051）では一覧を出さないので、Zaimの残高は読まない
        if (!enabled) return
        let cancelled = false
        setSettled(false)
        setError(null)
        setZaimOnly(false)
        setMileageUpdated(false)
        getExternalBalancesAction()
            .then((result) => {
                if (cancelled) return
                setSettled(true)
                if (!result) return
                if (!result.success) {
                    setError(result.error)
                    return
                }
                const next = result.data.balances.map((b) => [b.accountId, b] as const)
                setMf(result.data.mf)
                setMileageUpdated(result.data.mileageUpdated)
                setUnmatched(new Map(result.data.unmatched.map((u) => [u.accountId, u.reason])))
                setSaved(new Map(result.data.saved.map((b) => [b.accountId, b])))
                // Zaimを読めないときのポイントは最後に見た残高で届く。読み込み済みの値があればそちらを残し、口座へ移したものは消す（#2195）
                setPoints((prev) => result.data.points.map((p) => (p.saved ? (prev.find((q) => q.name === p.name) ?? p) : p)))
                setPointSettings(result.data.pointSettings ?? {})
                if (result.data.zaimError !== null) {
                    // Zaimだけ読めなかったときは、読み込み済みのZaimの残高を残す（#2159）
                    setError(result.data.zaimError)
                    setZaimOnly(true)
                    setBalances((prev) => new Map([...[...prev].filter(([, b]) => b.provider !== MF_PROVIDER), ...next]))
                    return
                }
                setBalances(new Map(next))
                setFetchedAt(result.data.fetchedAt)
            })
            .catch(() => {
                if (cancelled) return
                setSettled(true)
                setError("Zaimの残高を読めませんでした")
            })
        return () => {
            cancelled = true
        }
    }, [accountKey, enabled, reloadKey])
    const reload = React.useCallback(() => setReloadKey((k) => k + 1), [])
    const unread = unreadExternalSources({ error, zaimOnly, mf })
    return { balances, unmatched, saved, fetchedAt, mf, mileageUpdated, points, pointSettings, reload, error, unread, loading: enabled && !settled }
}
