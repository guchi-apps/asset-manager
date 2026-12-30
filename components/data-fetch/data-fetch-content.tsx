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
import { runMfLedgerSyncAction, runZaimLedgerSyncAction } from "@/app/actions/ledger"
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

/** ボタンから寄せるセクション。固定ヘッダーに見出しが隠れないようにする */
const SCROLL_TARGET = "scroll-mt-20"

type SourceKey = "ZAIM" | "MONEYFORWARD"

const SOURCE_NAMES: Record<SourceKey, string> = { ZAIM: "Zaim", MONEYFORWARD: "ME" }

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
    // 取り込み中の取得元。家計簿の取り込みは同時に1つしか動かせないため、片方の実行中はもう片方も押せなくする
    const [syncing, setSyncing] = React.useState<SourceKey | null>(null)
    const [isSettingsOpen, setIsSettingsOpen] = React.useState(false)
    const [isRecurringOpen, setIsRecurringOpen] = React.useState(false)
    // カードの内訳から「見送った項目を見る」で開くため、Zaimの明細の開閉とタブは外で持つ（#1227）
    const [isZaimRunOpen, setIsZaimRunOpen] = React.useState(openSection === "zaim-run")
    const [zaimRunTab, setZaimRunTab] = React.useState<ZaimRunTab>("reflected")
    React.useEffect(() => {
        if (openSection === "zaim-run") setIsZaimRunOpen(true)
    }, [openSection])

    // MEの欄の案内から開くため、「口座の対応」の開閉も外で持つ
    const [isMappingOpen, setIsMappingOpen] = React.useState(openSection === "zaim-mapping")
    React.useEffect(() => {
        if (openSection === "zaim-mapping") setIsMappingOpen(true)
    }, [openSection])

    // 開いた中身が描画されてから寄せる
    const scrollToSection = (id: string) =>
        requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }))

    const showSkippedItems = () => {
        setZaimRunTab("skipped")
        setIsZaimRunOpen(true)
        scrollToSection("zaim-run")
    }

    const showAccountMapping = () => {
        setIsMappingOpen(true)
        scrollToSection("zaim-mapping")
    }

    const zaimRun = data.latestRuns.find((run) => run.job === "ZAIM_VALUATION") ?? null
    const moneyForwardRun = data.latestRuns.find((run) => run.job === "MF_VALUATION") ?? null
    const recurringRun = data.latestRuns.find((run) => run.job === "RECURRING_DEPOSIT") ?? null
    const ledger = data.ledger
    // 明細がまだ無いMEの連携先は、対応付けなくても取りこぼしにならないので数えない（#2155）
    const unmappedCount = ledger
        ? ledger.mapping.accounts.filter((a) => a.target === null && !a.followsBase && !(a.entryCount === 0 && a.sourceCount === 0)).length
        : 0
    const unmappedCategoryCount = ledger ? ledger.mapping.categories.filter((c) => c.resolvedCategoryId === null).length : 0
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
                await syncValuations(source)
                // 取り込み開始日を決めるまで、Zaimの明細は取り込めない
                if (ledger?.sync.startDate) await syncLedger(source)
            } else {
                if (moneyForward?.usedByAssets) await syncValuations(source)
                if (moneyForward?.usedByLedger) await syncLedger(source)
            }
            router.refresh()
        } finally {
            setSyncing(null)
        }
    }

    // 画面名はヘッダーの `PageTitle` が出すため、ここでは繰り返さない。
    // 取得は取得元ごと（「Zaim」「マネーフォワード ME」）、設定は用途ごと（「投資資産」「家計簿」「積立」「記録」）に分け、ボタンや設定はその見出しの下に置く。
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
                <Group
                    title="Zaim"
                    description="投資資産の評価額と家計簿の明細を、毎日自動で取り込みます"
                    action={
                        data.canUseZaim && (
                            <SyncButton source="ZAIM" syncing={syncing} onClick={() => handleSync("ZAIM")} />
                        )
                    }
                >
                    {/* 巡回はAIDEが日次で行うため、押した瞬間の値ではない。いつの値かを常に出す。 */}
                    {freshnessLabel && (
                        <SourceStatus
                            label={freshnessLabel.label.replace(/^Zaim取得:/, "Zaimの最新の値:")}
                            warn={freshnessLabel.warn}
                        />
                    )}
                    {data.sourceError && <SourceStatus label={data.sourceError} warn />}
                    <RunSummaryCard job="ZAIM_VALUATION" run={zaimRun} onShowSkipped={showSkippedItems} />
                    <AccordionSection
                        id="zaim-run"
                        title="最新のZaim自動取得の明細"
                        summary={zaimRun ? runSummary(zaimRun) : "まだ実行されていません"}
                        open={isZaimRunOpen}
                        onOpenChange={setIsZaimRunOpen}
                        className={SCROLL_TARGET}
                    >
                        {/* ここが拾うのは定期実行だけ。「Zaimを取り込む」を押しても
                            この欄は変わらないため、失敗したと読まれないよう明記する。 */}
                        {data.canUseZaim && <ScheduledOnlyNote />}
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

            {(moneyForward || moneyForwardRun) && (
                <Group
                    title="マネーフォワード ME"
                    description="取得元をMEにした投資資産と口座だけを、毎日自動で取り込みます"
                    action={
                        moneyForward && (
                            <SyncButton
                                source="MONEYFORWARD"
                                syncing={syncing}
                                disabled={!usesMoneyForward}
                                onClick={() => handleSync("MONEYFORWARD")}
                            />
                        )
                    }
                >
                    {moneyForward && <SourceStatus label={moneyForward.label} warn={moneyForward.warn} />}
                    {moneyForward?.warning && <SourceStatus label={moneyForward.warning} warn />}
                    {moneyForward && !usesMoneyForward && (
                        <div className="flex flex-col gap-2.5 rounded-xl border border-dashed px-3.5 py-3">
                            <p className="text-sm">
                                まだMEから取り込む資産・口座がありません。取得元をMEに変えると、ここから取り込めます。
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="outline" size="sm" onClick={() => setIsSettingsOpen(true)}>
                                    投資資産の取得元を選ぶ
                                </Button>
                                {ledger && (
                                    <Button variant="outline" size="sm" onClick={showAccountMapping}>
                                        家計簿の口座の取り込み元を選ぶ
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}
                    {(moneyForward?.usedByAssets || moneyForwardRun) && (
                        <>
                            <RunSummaryCard job="MF_VALUATION" run={moneyForwardRun} />
                            <AccordionSection
                                id="mf-run"
                                title="最新のME自動取得の明細"
                                summary={moneyForwardRun ? runSummary(moneyForwardRun) : "まだ実行されていません"}
                                defaultOpen={openSection === "mf-run"}
                            >
                                {moneyForward && <ScheduledOnlyNote />}
                                <ZaimRunDetail
                                    run={moneyForwardRun}
                                    sourceName="ME"
                                    source={null}
                                    sourceError={null}
                                />
                            </AccordionSection>
                        </>
                    )}
                </Group>
            )}

            {data.canUseZaim && (
                <Group title="投資資産" description="資産ごとに、評価額をZaimとMEのどちらから取るかを決めます">
                    <SettingRow
                        icon={Settings}
                        title="対応付け設定"
                        summary="取得元（Zaim・ME）と名前"
                        onClick={() => setIsSettingsOpen(true)}
                    />
                </Group>
            )}

            {ledger && (
                <Group title="家計簿の明細" description="ZaimとMEの入出金を、家計簿のどの口座・カテゴリに入れるかを決めます">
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
                        open={isMappingOpen}
                        onOpenChange={setIsMappingOpen}
                        className={`${FLAT_CARD} ${SCROLL_TARGET}`}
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
function Group({
    title,
    description,
    action,
    children,
}: {
    title: string
    description: string
    /** 見出しの右に置く操作 */
    action?: React.ReactNode
    children: React.ReactNode
}) {
    return (
        <section className="flex flex-col gap-2">
            <div className="flex items-start justify-between gap-3 px-0.5">
                <div className="min-w-0">
                    <h2 className="text-base font-semibold">{title}</h2>
                    <p className="text-xs text-muted-foreground">{description}</p>
                </div>
                {action}
            </div>
            {children}
        </section>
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
        <Button size="sm" className="shrink-0" disabled={disabled || syncing !== null} onClick={onClick}>
            {isSyncing ? <Loader2 className="size-4 animate-spin" /> : <DownloadCloud className="size-4" />}
            {isSyncing ? "取り込み中..." : `${SOURCE_NAMES[source]}を取り込む`}
        </Button>
    )
}

function SourceStatus({ label, warn }: { label: string; warn: boolean }) {
    return (
        <p className={`px-0.5 text-xs ${warn ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground"}`}>{label}</p>
    )
}

function ScheduledOnlyNote() {
    return (
        <p className="mb-2 text-xs text-muted-foreground">
            自動取得の結果です。手動の取り込みは「実行履歴」にあります
        </p>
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
