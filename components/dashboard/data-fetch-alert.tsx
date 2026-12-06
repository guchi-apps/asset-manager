import Link from "next/link"
import { AlertTriangle } from "lucide-react"
import type { DataFetchAlert } from "@/app/actions/data-fetch"

/** 乖離の警告に名前を並べる件数。残りは「ほかN件」へ畳む */
const LARGE_DIFF_NAME_LIMIT = 3

const BASE_CLASS = "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm"
const WARN_CLASS = "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
const ERROR_CLASS = "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400"

/**
 * データ取得に問題があるときだけ、ホームに出す案内（Issue #692）。
 * 取得に失敗したときは赤の「エラー」、一部が反映されなかっただけ（Issue #1093）のときは黄色の案内にする。
 * 取得は成功しているのに「エラー」と出さないため、2つを分けている。
 * 残高が大きく乖離して反映していない項目は、名前と金額を出して判断を促す（#1767）。
 */
export function DataFetchAlertBanner({ alert }: { alert: DataFetchAlert }) {
    const isError = alert.failedJobs.length > 0
    const hasJobs = isError || alert.partialJobs.length > 0
    const rest = alert.largeDiffs.length - LARGE_DIFF_NAME_LIMIT
    return (
        <div className="flex flex-col gap-2">
            {alert.largeDiffs.length > 0 && (
                <div role="alert" className={`${BASE_CLASS} ${WARN_CLASS}`}>
                    <span className="flex min-w-0 items-center gap-2 font-semibold">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        残高が大きく乖離し、反映していない項目があります
                    </span>
                    {/* 狭い画面では項目の下、広い画面では見出しの右に置く */}
                    <Link
                        href="/data-fetch"
                        className="order-last ml-auto shrink-0 font-medium underline underline-offset-2 sm:order-none"
                    >
                        確認する
                    </Link>
                    <ul className="w-full pl-6 text-xs tabular-nums sm:text-sm">
                        {alert.largeDiffs.slice(0, LARGE_DIFF_NAME_LIMIT).map((item, index) => (
                            <li key={index} className="flex flex-wrap gap-x-3">
                                <span className="min-w-0 break-all font-semibold">{item.label}</span>
                                <span>取得 ¥{item.amount.toLocaleString()}</span>
                                {item.previousValue !== null && <span>記録 ¥{item.previousValue.toLocaleString()}</span>}
                            </li>
                        ))}
                        {rest > 0 && <li>ほか{rest}件</li>}
                    </ul>
                </div>
            )}
            {hasJobs && (
                <div role="alert" className={`${BASE_CLASS} ${isError ? ERROR_CLASS : WARN_CLASS}`}>
                    <span className="flex min-w-0 items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        {isError
                            ? `データ取得でエラーが出ています（${alert.failedJobs.join("・")}）`
                            : `一部反映されなかった項目があります（${alert.partialJobs.join("・")}）`}
                    </span>
                    <Link href="/data-fetch" className="shrink-0 font-medium underline underline-offset-2">
                        取得状況を見る
                    </Link>
                </div>
            )}
        </div>
    )
}
