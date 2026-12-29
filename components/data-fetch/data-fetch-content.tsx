"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CalendarClock, ChevronRight, DownloadCloud, Loader2, RefreshCw, Settings } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { AccordionSection } from "@/components/ui/accordion"
import { SyncSettings } from "@/components/ledger/sync-settings"
import { CsvImport } from "@/components/ledger/csv-import"
import { AccountMappingSettings, CategoryMappingSettings } from "@/components/ledger/mapping-settings"
import type { DataFetchPageData } from "@/app/actions/data-fetch"
import { runLedgerSyncAction } from "@/app/actions/ledger"
import { runZaimSyncAction } from "@/app/actions/zaim"
import type { DataFetchRunDetail } from "@/lib/data-fetch-log"
import { describeDataFetchStatus, formatDataFetchTimestamp } from "@/lib/data-fetch-view"
import { describeZaimFreshness } from "@/lib/zaim-freshness"
import { RunSummaryCard } from "./run-summary-card"
import { ZaimRunDetail, type ZaimRunTab } from "./run-detail"
import { RunHistory } from "./run-history"
import { ZaimSettingsDialog } from "./zaim-settings-dialog"
import { RecurringDepositDialog } from "./recurring-deposit-dialog"
import { RecurringDepositSection } from "./recurring-deposit-section"
import { ZaimOperationsGuide } from "./zaim-operations-guide"

/** アコーディオンの中に入れる既存のカードは、外枠を二重にしない */
const FLAT_CARD = "[&_[data-slot=card]]:border-0 [&_[data-slot=card]]:shadow-none [&_[data-slot=card]]:bg-transparent"

/** 見出し行に出す、直近の実行の1行要約 */
function runSummary(run: DataFetchRunDetail): React.ReactNode {
    // 閉じたままでも、反映しなかったものが何件あるかを読めるようにする（#1227）
    const counts = [
        run.alreadyRecorded > 0 ? `記録済み${run.alreadyRecorded}` : null,
        run.resolved > 0 ? `確認済み${run.resolved}` : null,
        run.skipped > 0 ? `見送り${run.skipped}` : null,
    ].filter(Boolean)
    return (
        <span className="flex flex-wrap justify-end gap-x-3">
            <span>{formatDataFetchTimestamp(run.startedAt)}</span>
            <span>{describeDataFetchStatus(run.status, run).label}</span>
            {counts.map((count) => <span key={count as string}>{count}</span>)}
        </span>
    )
}

/**
 * 「データ取得状況」画面（Issue #269）。
 *
 * 自動取得の結果はこれまでVPSのPM2ログと、異常時だけ飛ぶ通知にしか出ておらず、
 * うまくいった日に何が反映されたのかを確かめる場所が無かった。
 */
export function DataFetchContent({
    data,
    openSection = null,
}: {
    data: DataFetchPageData
    /** 開いた状態で表示するセクションのid（`?open=`） */
    openSection?: string | null
}) {
    const router = useRouter()
    const [isRefreshing, startTransition] = React.useTransition()
    const [isSyncing, setIsSyncing] = React.useState(false)
    const [isSettingsOpen, setIsSettingsOpen] = React.useState(false)
    const [isRecurringOpen, setIsRecurringOpen] = React.useState(false)
    // カードの内訳から「見送った項目を見る」で開くため、Zaimの明細の開閉とタブは外で持つ（#1227）
    const [isZaimRunOpen, setIsZaimRunOpen] = React.useState(openSection === "zaim-run")
    const [zaimRunTab, setZaimRunTab] = React.useState<ZaimRunTab>("reflected")
    React.useEffect(() => {
        if (openSection === "zaim-run") setIsZaimRunOpen(true)
    }, [openSection])

    const showSkippedItems = () => {
        setZaimRunTab("skipped")
        setIsZaimRunOpen(true)
        // 開いた中身が描画されてから寄せる
        requestAnimationFrame(() =>
            document.getElementById("zaim-run")?.scrollIntoView({ behavior: "smooth", block: "start" })
        )
    }

    const zaimRun = data.latestRuns.find((run) => run.job === "ZAIM_VALUATION") ?? null
    const moneyForwardRun = data.latestRuns.find((run) => run.job === "MF_VALUATION") ?? null
    const recurringRun = data.latestRuns.find((run) => run.job === "RECURRING_DEPOSIT") ?? null
    const ledger = data.ledger
    const unmappedCount = ledger ? ledger.mapping.accounts.filter((a) => a.target === null).length : 0
    const unmappedCategoryCount = ledger ? ledger.mapping.categories.filter((c) => c.resolvedCategoryId === null).length : 0
    const freshnessLabel = data.source ? describeZaimFreshness(data.source.freshness) : null

    // 夜間の定期実行が落ちた日に、その場で取り込み直すための口（#340）。
    // 評価額を保存するため、結果は件数まで出して何が起きたかを分かるようにする。
    // 評価額と家計簿の明細は別の処理なので、片方が失敗してももう片方は取り込み、結果を分けて出す（#2102）。
    const handleSync = async () => {
        setIsSyncing(true)
        try {
            try {
                const result = await runZaimSyncAction()
                if (result.success) {
                    // 結果のカードは定期実行（SCHEDULED）だけを拾うため、押しても変わらない。
                    // 「失敗した」と読めてしまうので、件数と結果の在り処をここで必ず伝える。
                    toast.success(`投資資産の評価額を取り込みました（${result.recordDayKey}ぶん）`, {
                        description: `反映 ${result.updated}件、見送り ${result.skipped}件、未対応 ${result.unmatched}件。内訳は「実行履歴」にあります。`,
                    })
                    // 片方の取得元だけ失敗した場合
                    for (const error of result.errors) toast.error(error)
                } else {
                    toast.error("投資資産の評価額を取り込めませんでした", { description: result.error })
                }
            } catch (error) {
                console.error("Zaim valuation sync failed:", error)
                toast.error("投資資産の評価額を取り込めませんでした")
            }

            // 取り込み開始日を決めるまで、家計簿の明細は取り込めない
            if (ledger?.sync.startDate) {
                try {
                    const result = await runLedgerSyncAction()
                    if (result.success) {
                        toast.success("家計簿の明細を取り込みました", { description: result.message })
                    } else {
                        toast.error("家計簿の明細を取り込めませんでした", { description: result.error })
                    }
                } catch (error) {
                    console.error("Ledger sync failed:", error)
                    toast.error("家計簿の明細を取り込めませんでした")
                }
            }
            router.refresh()
        } finally {
            setIsSyncing(false)
        }
    }

    // 画面名はヘッダーの `PageTitle` が出すため、ここでは繰り返さない。
    // 何のための操作かで「Zaimの取得（共通）」「投資資産」「家計簿」「積立」「記録」に分け、ボタンや設定はその見出しの下に置く。
    return (
        <div className="flex flex-col gap-6 px-1 py-2 md:px-2 md:py-4">
            <div className="-mb-4 flex justify-end">
                <Button
                    variant="ghost"
                    size="sm"
                    disabled={isRefreshing}
                    onClick={() => startTransition(() => router.refresh())}
                >
                    {isRefreshing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                    最新の状態に更新
                </Button>
            </div>

            <ZaimSettingsDialog
                open={isSettingsOpen}
                onOpenChange={setIsSettingsOpen}
                ledgerAccounts={data.ledgerAccounts}
                onSaved={() => router.refresh()}
            />

            <RecurringDepositDialog
                open={isRecurringOpen}
                onOpenChange={setIsRecurringOpen}
                onSaved={() => router.refresh()}
            />

            {(data.canUseZaim || zaimRun) && (
                <Group title="Zaimの取得" description="投資資産の評価額と家計簿の明細を、毎日自動で取り込みます">
                    {data.canUseZaim && (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                            {/* 巡回はAIDEが日次で行うため、押した瞬間の値ではない。いつの値かを常に出す。 */}
                            {freshnessLabel && (
                                <span
                                    className={
                                        freshnessLabel.warn
                                            ? "text-xs text-amber-600 dark:text-amber-500"
                                            : "text-xs text-muted-foreground"
                                    }
                                >
                                    {freshnessLabel.label.replace(/^Zaim取得:/, "Zaimの最新の値:")}
                                </span>
                            )}
                            <Button size="sm" className="ml-auto" disabled={isSyncing} onClick={handleSync}>
                                {isSyncing ? (
                                    <Loader2 className="size-4 animate-spin" />
                                ) : (
                                    <DownloadCloud className="size-4" />
                                )}
                                {isSyncing ? "取り込み中..." : "今すぐ取り込む"}
                            </Button>
                        </div>
                    )}
                    <AccordionSection
                        id="zaim-run"
                        title="最新のZaim自動取得の明細"
                        summary={zaimRun ? runSummary(zaimRun) : "まだ実行されていません"}
                        open={isZaimRunOpen}
                        onOpenChange={setIsZaimRunOpen}
                    >
                        {/* ここが拾うのは毎晩の定期実行だけ。「今すぐ取り込む」を押しても
                            この欄は変わらないため、失敗したと読まれないよう明記する。 */}
                        {data.canUseZaim && (
                            <p className="mb-2 text-xs text-muted-foreground">
                                毎晩の定期実行の結果です。手動の取り込みは「実行履歴」にあります
                            </p>
                        )}
                        <ZaimRunDetail
                            run={zaimRun}
                            tab={zaimRunTab}
                            onTabChange={setZaimRunTab}
                            source={data.source}
                            sourceError={data.sourceError}
                            ledgerAccounts={data.ledgerAccounts}
                            onRegistered={() => router.refresh()}
                        />
                    </AccordionSection>
                    {data.canUseZaim && (
                        <AccordionSection
                            id="zaim-guide"
                            title="こんなときは"
                            summary="口座や銘柄を変えたときの手順"
                            defaultOpen={openSection === "zaim-guide"}
                        >
                            <ZaimOperationsGuide />
                        </AccordionSection>
                    )}
                </Group>
            )}

            {(data.canUseZaim || zaimRun) && (
                <Group title="投資資産" description="取得元の金額を毎晩、投資資産の評価額に記録します">
                    <RunSummaryCard job="ZAIM_VALUATION" run={zaimRun} onShowSkipped={showSkippedItems} />
                    {data.canUseZaim && (
                        <SettingRow
                            icon={Settings}
                            title="対応付け設定"
                            summary="取得元（Zaim・ME）と名前"
                            onClick={() => setIsSettingsOpen(true)}
                        />
                    )}
                </Group>
            )}

            {(data.moneyForward || moneyForwardRun) && (
                <Group title="マネーフォワード MEの取得" description="取得元をMEにした投資資産の評価額を取り込みます">
                    {data.moneyForward && (
                        <div className="space-y-1 px-0.5 text-xs">
                            <p className="text-muted-foreground">{data.moneyForward.label}</p>
                            {data.moneyForward.warning && (
                                <p className="text-amber-600 dark:text-amber-500">{data.moneyForward.warning}</p>
                            )}
                        </div>
                    )}
                    <RunSummaryCard job="MF_VALUATION" run={moneyForwardRun} />
                    <AccordionSection id="mf-run" title="最新のME自動取得の明細" defaultOpen={openSection === "mf-run"}>
                        <ZaimRunDetail
                            run={moneyForwardRun}
                            sourceName="ME"
                            source={null}
                            sourceError={null}
                        />
                    </AccordionSection>
                </Group>
            )}

            {ledger && (
                <Group title="家計簿の明細" description="Zaimの入出金を家計簿へ取り込みます">
                    <AccordionSection
                        id="zaim-sync"
                        title="明細の取り込み"
                        summary="開始日と直近の実行"
                        badge={
                            ledger.sync.review.length > 0 ? (
                                <span className="shrink-0 rounded-full bg-amber-100 px-2 text-[11px] font-normal text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                    要対応 {ledger.sync.review.length}
                                </span>
                            ) : null
                        }
                        defaultOpen={openSection === "zaim-sync"}
                        className={FLAT_CARD}
                    >
                        <SyncSettings
                            sync={ledger.sync}
                            suggestedStartDate={ledger.periodStart}
                            onChanged={() => router.refresh()}
                        />
                    </AccordionSection>
                    <AccordionSection
                        id="zaim-mapping"
                        title="口座の対応"
                        summary="Zaim・MEの口座名の割り当て"
                        badge={
                            unmappedCount > 0 ? (
                                <span className="shrink-0 rounded-full bg-amber-100 px-2 text-[11px] font-normal text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                    未設定 {unmappedCount}
                                </span>
                            ) : null
                        }
                        defaultOpen={openSection === "zaim-mapping"}
                        className={FLAT_CARD}
                    >
                        <AccountMappingSettings mapping={ledger.mapping} accounts={ledger.accounts} onChanged={() => router.refresh()} />
                    </AccordionSection>
                    <AccordionSection
                        id="zaim-category-mapping"
                        title="カテゴリの対応"
                        summary="Zaim・MEのカテゴリの割り当て"
                        badge={
                            unmappedCategoryCount > 0 ? (
                                <span className="shrink-0 rounded-full bg-amber-100 px-2 text-[11px] font-normal text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                    未設定 {unmappedCategoryCount}
                                </span>
                            ) : null
                        }
                        defaultOpen={openSection === "zaim-category-mapping"}
                        className={FLAT_CARD}
                    >
                        <CategoryMappingSettings mapping={ledger.mapping} categories={ledger.categories} onChanged={() => router.refresh()} />
                    </AccordionSection>
                    <AccordionSection
                        id="zaim-csv"
                        title="CSVから過去分を移行"
                        summary="過去の明細を移す"
                        defaultOpen={openSection === "zaim-csv"}
                        className={FLAT_CARD}
                    >
                        <CsvImport
                            batches={ledger.batches}
                            startDate={ledger.sync.startDate}
                            onChanged={() => router.refresh()}
                        />
                    </AccordionSection>
                </Group>
            )}

            {/* 積立の自動登録はZaim連携の有無と関係なく使える */}
            <Group title="積立の自動登録" description="毎月の積立の入金を自動で記録します">
                <SettingRow
                    icon={CalendarClock}
                    title="積立設定"
                    summary="資産ごとの毎月の入金額"
                    onClick={() => setIsRecurringOpen(true)}
                />
                <AccordionSection
                    id="recurring"
                    title="月ごとの登録状況"
                    summary={`設定 ${data.recurringDeposits.length}件`}
                    defaultOpen={openSection === "recurring"}
                >
                    <RecurringDepositSection
                        run={recurringRun}
                        rules={data.recurringDeposits}
                        initial={data.recurringMonth}
                        onChanged={() => router.refresh()}
                    />
                </AccordionSection>
            </Group>

            <Group title="記録" description="自動と手動の取り込み・積立の実行結果">
                <AccordionSection
                    id="history"
                    title="実行履歴"
                    summary={`直近${data.history.length}件`}
                    defaultOpen={openSection === "history"}
                >
                    <RunHistory history={data.history} />
                </AccordionSection>
            </Group>
        </div>
    )
}

/** 用途ごとのまとまり。見出しと説明の下に、その用途の操作と設定を並べる */
function Group({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-2">
            <div className="px-0.5">
                <h2 className="text-base font-semibold">{title}</h2>
                <p className="text-xs text-muted-foreground">{description}</p>
            </div>
            {children}
        </section>
    )
}

/** 押すとダイアログが開く設定の行。開閉するセクションと同じ見た目にし、矢印の向きで区別する */
function SettingRow({
    icon: Icon,
    title,
    summary,
    onClick,
}: {
    icon: React.ComponentType<{ className?: string }>
    title: string
    summary: string
    onClick: () => void
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="flex w-full items-center gap-2 rounded-xl border bg-card px-3.5 py-3 text-left text-sm font-semibold hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="shrink-0">{title}</span>
            <span className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground">{summary}</span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
    )
}
