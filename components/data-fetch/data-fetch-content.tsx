"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { DownloadCloud, Loader2, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { DataFetchPageData } from "@/app/actions/data-fetch"
import { runMfLedgerSyncAction, runZaimLedgerSyncAction } from "@/app/actions/ledger"
import { runZaimSyncAction } from "@/app/actions/zaim"
import type { DataFetchRunDetail } from "@/lib/data-fetch-log"
import { accountRowTab } from "@/lib/data-fetch-mapping-view"
import { countRunIssues, describeDataFetchStatus, formatDataFetchTimestamp } from "@/lib/data-fetch-view"
import { describeZaimFreshness } from "@/lib/zaim-freshness"
import { CountBadge, LinkRow, ListGroup } from "./list-ui"
import { DATA_FETCH_SECTIONS, type DataFetchSection } from "./sections"

type SourceKey = "ZAIM" | "MONEYFORWARD"

const SOURCE_NAMES: Record<SourceKey, string> = { ZAIM: "Zaim", MONEYFORWARD: "ME" }

/** 取り込みの行に添える、直近の定期実行の1行要約 */
function runSummary(run: DataFetchRunDetail | null): string | null {
    if (!run) return null
    return [
        `${formatDataFetchTimestamp(run.startedAt)} ${describeDataFetchStatus(run.status, run).label}`,
        run.skipped > 0 ? `見送り${run.skipped}` : null,
    ]
        .filter(Boolean)
        .join("・")
}

/**
 * 「データ連携」のトップ（Issue #269・#2171）。1項目1行で並べ、中身は別画面（`/data-fetch/<キー>`）に置く。
 */
export function DataFetchContent({ data }: { data: DataFetchPageData }) {
    const router = useRouter()
    const [isRefreshing, startTransition] = React.useTransition()
    // 取り込み中の取得元。家計簿の取り込みは同時に1つしか動かせないため、片方の実行中はもう片方も押せなくする
    const [syncing, setSyncing] = React.useState<SourceKey | null>(null)

    const zaimRun = data.latestRuns.find((run) => run.job === "ZAIM_VALUATION") ?? null
    const moneyForwardRun = data.latestRuns.find((run) => run.job === "MF_VALUATION") ?? null
    const ledger = data.ledger
    const accountIds = new Set(ledger?.accounts.map((a) => a.id))
    const accountTabs = (ledger?.mapping.accounts ?? []).map((a) => accountRowTab(a, accountIds))
    const unmappedCount = accountTabs.filter((tab) => tab === "attention").length
    const categories = ledger?.mapping.categories ?? []
    const unmappedCategoryCount = categories.filter((c) => c.resolvedCategoryId === null).length
    const reviewCount = ledger?.sync.review.length ?? 0
    const notReflected = data.valuation?.notReflected ?? 0
    const runIssues = [zaimRun, moneyForwardRun].reduce((sum, run) => sum + (run ? countRunIssues(run) : 0), 0)
    const recurringRun = data.latestRuns.find((run) => run.job === "RECURRING_DEPOSIT")
    const recurringIssues = recurringRun ? countRunIssues(recurringRun) : 0
    const usesZaim = data.zaimUsage.usedByAssets || data.zaimUsage.usedByLedger
    const freshnessLabel = data.source ? describeZaimFreshness(data.source.freshness) : null

    const moneyForward = data.moneyForward
    const usesMoneyForward = moneyForward !== null && (moneyForward.usedByAssets || moneyForward.usedByLedger)

    const syncValuations = async (source: SourceKey) => {
        const name = SOURCE_NAMES[source]
        const failed = `${name}から投資資産の評価額を取り込めませんでした`
        try {
            const result = await runZaimSyncAction(source)
            if (!result.success) {
                toast.error(failed, { description: result.error })
                return
            }
            // 結果のカードは定期実行（SCHEDULED）だけを拾うため、押しても変わらない。
            // 「失敗した」と読めてしまうので、件数と結果の在り処をここで必ず伝える。
            const counts = [
                `反映 ${result.updated}件`,
                `見送り ${result.skipped}件`,
                ...(result.unmatched === null ? [] : [`未対応 ${result.unmatched}件`]),
            ].join("、")
            toast.success(`${name}から投資資産の評価額を取り込みました（${result.recordDayKey}ぶん）`, {
                description: `${counts}。内訳は「実行履歴」にあります。`,
            })
        } catch (error) {
            console.error(`${name} valuation sync failed:`, error)
            toast.error(failed)
        }
    }

    const syncLedger = async (source: SourceKey) => {
        const name = SOURCE_NAMES[source]
        const failed = `${name}から家計簿の明細を取り込めませんでした`
        try {
            const result = await (source === "ZAIM" ? runZaimLedgerSyncAction() : runMfLedgerSyncAction())
            if (!result.success) toast.error(failed, { description: result.error })
            else if (result.skipped) toast.warning(`${name}の家計簿の明細は取り込みを見送りました`, { description: result.message })
            else toast.success(`${name}から家計簿の明細を取り込みました`, { description: result.message })
        } catch (error) {
            console.error(`${name} ledger sync failed:`, error)
            toast.error(failed)
        }
    }

    // 夜間の定期実行が落ちた日に、その場で取り込み直すための口（#340）。押した取得元だけを取り込む。
    // 評価額と家計簿の明細は別の処理なので、片方が失敗してももう片方は取り込み、結果を分けて出す（#2102）。
    const handleSync = async (source: SourceKey) => {
        setSyncing(source)
        try {
            if (source === "ZAIM") {
                if (data.zaimUsage.usedByAssets) await syncValuations(source)
                // 取り込み開始日を決めるまで、Zaimの明細は取り込めない
                if (data.zaimUsage.usedByLedger && ledger?.sync.startDate) await syncLedger(source)
                // 評価額の対象も開始日も無いと何も実行されないので、次にすることを伝える（#2208）
                else if (!data.zaimUsage.usedByAssets) {
                    toast.warning("Zaimから取り込めるものがありません", {
                        description: `家計簿の明細は「${DATA_FETCH_SECTIONS.sync}」で取り込み開始日を設定すると取り込めます。`,
                    })
                }
            } else {
                if (moneyForward?.usedByAssets) await syncValuations(source)
                if (moneyForward?.usedByLedger) await syncLedger(source)
            }
            router.refresh()
        } finally {
            setSyncing(null)
        }
    }

    const link = (section: DataFetchSection, summary?: string, badge?: React.ReactNode) => (
        <LinkRow href={`/data-fetch/${section}`} title={DATA_FETCH_SECTIONS[section]} summary={summary} badge={badge} />
    )
    const badge = (count: number) => (count > 0 ? <CountBadge>{count}件</CountBadge> : null)
    const hasAttention = unmappedCount + unmappedCategoryCount + reviewCount + notReflected + runIssues + recurringIssues > 0

    const refreshButton = (
        <Button
            variant="ghost"
            size="sm"
            className="-my-1 h-6 text-xs"
            disabled={isRefreshing}
            onClick={() => startTransition(() => router.refresh())}
        >
            {isRefreshing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            最新の状態に更新
        </Button>
    )

    // 画面名はヘッダーの `PageTitle` が出すため、ここでは繰り返さない。
    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col px-1 py-1 md:px-2 md:py-4">
            <div className="grid grid-cols-1 items-start gap-2 md:grid-cols-2 md:gap-3">
                <div className="flex min-w-0 flex-col gap-2 md:gap-3">
                    {(data.canUseZaim || moneyForward) && (
                        <ListGroup title="取り込みの状態" action={refreshButton}>
                            {data.canUseZaim && (
                                <SourceRow
                                    name="Zaim"
                                    status={
                                        usesZaim
                                            ? (data.sourceError ?? freshnessLabel?.label.replace(/^Zaim取得:/, "値:") ?? "")
                                            : "Zaimから取り込む資産・口座はまだありません"
                                    }
                                    warn={usesZaim && Boolean(data.sourceError || freshnessLabel?.warn)}
                                    detail={runSummary(zaimRun)}
                                    action={<SyncButton source="ZAIM" syncing={syncing} disabled={!usesZaim} onClick={() => handleSync("ZAIM")} />}
                                />
                            )}
                            {moneyForward && (
                                <SourceRow
                                    name="マネーフォワード ME"
                                    status={
                                        moneyForward.warning ??
                                        (usesMoneyForward ? moneyForward.label : "MEから取り込む資産・口座はまだありません")
                                    }
                                    warn={Boolean(moneyForward.warning) || moneyForward.warn}
                                    detail={runSummary(moneyForwardRun)}
                                    action={
                                        <SyncButton
                                            source="MONEYFORWARD"
                                            syncing={syncing}
                                            disabled={!usesMoneyForward}
                                            onClick={() => handleSync("MONEYFORWARD")}
                                        />
                                    }
                                />
                            )}
                        </ListGroup>
                    )}

                    {hasAttention && (
                        <ListGroup title="対応が必要">
                            {unmappedCount > 0 && link("accounts", undefined, badge(unmappedCount))}
                            {unmappedCategoryCount > 0 && link("categories", undefined, badge(unmappedCategoryCount))}
                            {reviewCount > 0 && (
                                <LinkRow href="/data-fetch/sync" title="明細の確認" summary="変更・見当たらない" badge={badge(reviewCount)} />
                            )}
                            {notReflected > 0 && (
                                <LinkRow href="/data-fetch/valuations" title="投資資産で反映されないもの" badge={badge(notReflected)} />
                            )}
                            {runIssues > 0 && <LinkRow href="/data-fetch/runs" title="取り込みで見送り・失敗" badge={badge(runIssues)} />}
                            {recurringIssues > 0 && (
                                <LinkRow href="/data-fetch/recurring" title="積立の自動登録で失敗" badge={badge(recurringIssues)} />
                            )}
                        </ListGroup>
                    )}
                </div>

                <div className="flex min-w-0 flex-col gap-2 md:gap-3">
                    <ListGroup title="設定" action={data.canUseZaim || moneyForward ? undefined : refreshButton}>
                        {data.canUseZaim && link("valuations", data.valuation ? `${data.valuation.total}件` : undefined)}
                        {ledger && link("accounts", `対応済み ${accountTabs.filter((tab) => tab === "done").length}件`)}
                        {ledger && link("categories", `対応済み ${categories.length - unmappedCategoryCount}件`)}
                        {ledger &&
                            link("sync", ledger.sync.startDate ? `開始日 ${ledger.sync.startDate.replaceAll("-", "/")}` : "開始日が未設定")}
                        {/* 積立の自動登録はZaim連携の有無と関係なく使える */}
                        {link("recurring", `設定 ${data.recurringDeposits.length}件`)}
                    </ListGroup>
                    <ListGroup title="その他">
                        {(data.canUseZaim || zaimRun) && link("runs")}
                        {link("history", `直近${data.history.length}件`)}
                        {ledger && link("csv")}
                        {ledger && link("export")}
                        {data.canUseZaim && link("guide")}
                    </ListGroup>
                </div>
            </div>
        </div>
    )
}

/** 取得元1つぶんの状態と取り込みボタン */
function SourceRow({
    name,
    status,
    warn,
    detail,
    action,
}: {
    name: string
    status: string
    warn: boolean
    detail: string | null
    action: React.ReactNode
}) {
    return (
        <div className="flex items-center gap-2 px-3 py-1">
            <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{name}</p>
                <p className={`text-[11px] ${warn ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{status}</p>
                {detail && <p className="truncate text-[11px] text-muted-foreground">{detail}</p>}
            </div>
            {action}
        </div>
    )
}

/** 取得元1つぶんの取り込みボタン。もう片方の実行中も押せない */
function SyncButton({
    source,
    syncing,
    disabled = false,
    onClick,
}: {
    source: SourceKey
    syncing: SourceKey | null
    disabled?: boolean
    onClick: () => void
}) {
    const isSyncing = syncing === source
    return (
        <Button size="sm" className="shrink-0" aria-label={`${SOURCE_NAMES[source]}を取り込む`} disabled={disabled || syncing !== null} onClick={onClick}>
            {isSyncing ? <Loader2 className="size-4 animate-spin" /> : <DownloadCloud className="size-4" />}
            {isSyncing ? "取り込み中..." : "取り込む"}
        </Button>
    )
}
