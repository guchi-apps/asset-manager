"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CalendarClock, ChevronLeft } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SyncSettings } from "@/components/ledger/sync-settings"
import { CsvImport } from "@/components/ledger/csv-import"
import { ExportSection } from "./export-section"
import { AccountMappingSettings, CategoryMappingSettings } from "@/components/ledger/mapping-settings"
import type { DataFetchPageData } from "@/app/actions/data-fetch"
import { RunSummaryCard } from "./run-summary-card"
import { ZaimRunDetail, type ZaimRunTab } from "./run-detail"
import { RunHistory } from "./run-history"
import { RecurringDepositDialog } from "./recurring-deposit-dialog"
import { RecurringDepositSection } from "./recurring-deposit-section"
import { ValuationSettings } from "./valuation-settings"
import { ZaimOperationsGuide } from "./zaim-operations-guide"
import { DATA_FETCH_SECTIONS, type DataFetchSection } from "./sections"

/** データ連携の別画面1つぶん（#2171） */
export function DataFetchSectionContent({ section, data }: { section: DataFetchSection; data: DataFetchPageData }) {
    const router = useRouter()
    const refresh = () => router.refresh()
    const ledger = data.ledger
    const noLedger = <p className="text-sm text-muted-foreground">家計簿のデータを読み込めませんでした。</p>

    const body = () => {
        switch (section) {
            case "accounts":
                return ledger ? (
                    <AccountMappingSettings mapping={ledger.mapping} accounts={ledger.accounts} showBalance={data.canUseZaim} onChanged={refresh} />
                ) : noLedger
            case "categories":
                return ledger ? <CategoryMappingSettings mapping={ledger.mapping} categories={ledger.categories} onChanged={refresh} /> : noLedger
            case "valuations":
                return data.canUseZaim ? (
                    <ValuationSettings />
                ) : (
                    <p className="text-sm text-muted-foreground">Zaim連携は管理者のアカウントでのみ利用できます。</p>
                )
            case "sync":
                return ledger ? <SyncSettings sync={ledger.sync} suggestedStartDate={ledger.periodStart} onChanged={refresh} /> : noLedger
            case "csv":
                return ledger ? <CsvImport batches={ledger.batches} startDate={ledger.sync.startDate} onChanged={refresh} /> : noLedger
            case "export":
                return <ExportSection />
            case "runs":
                return <Runs data={data} />
            case "recurring":
                return <Recurring data={data} />
            case "history":
                return <RunHistory history={data.history} />
            case "guide":
                return <ZaimOperationsGuide />
        }
    }

    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-1 py-2 md:px-2 md:py-4">
            <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon" asChild>
                    <Link href="/data-fetch" aria-label="データ連携へ戻る">
                        <ChevronLeft />
                    </Link>
                </Button>
                <h1 className="text-base font-semibold">{DATA_FETCH_SECTIONS[section]}</h1>
            </div>
            {body()}
        </div>
    )
}

/** 定期実行の最新の結果と明細（ZaimとME） */
function Runs({ data }: { data: DataFetchPageData }) {
    const router = useRouter()
    const [tab, setTab] = React.useState<ZaimRunTab>("reflected")
    const detailRef = React.useRef<HTMLDivElement>(null)
    const zaimRun = data.latestRuns.find((run) => run.job === "ZAIM_VALUATION") ?? null
    const moneyForwardRun = data.latestRuns.find((run) => run.job === "MF_VALUATION") ?? null
    const showSkipped = () => {
        setTab("skipped")
        detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }

    return (
        <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">自動取得の結果です。手動の取り込みは「実行履歴」にあります</p>
            <h2 className="text-sm font-semibold">Zaim</h2>
            <RunSummaryCard job="ZAIM_VALUATION" run={zaimRun} onShowSkipped={showSkipped} />
            <div ref={detailRef} className="scroll-mt-20">
                <ZaimRunDetail
                    run={zaimRun}
                    tab={tab}
                    onTabChange={setTab}
                    source={data.source}
                    sourceError={data.sourceError}
                    ledgerAccounts={data.ledgerAccounts}
                    onRegistered={() => router.refresh()}
                />
            </div>
            {(data.moneyForward?.usedByAssets || moneyForwardRun) && (
                <>
                    <h2 className="text-sm font-semibold">マネーフォワード ME</h2>
                    <RunSummaryCard job="MF_VALUATION" run={moneyForwardRun} />
                    <ZaimRunDetail run={moneyForwardRun} sourceName="ME" source={null} sourceError={null} />
                </>
            )}
        </div>
    )
}

function Recurring({ data }: { data: DataFetchPageData }) {
    const router = useRouter()
    const [isOpen, setIsOpen] = React.useState(false)
    return (
        <div className="flex flex-col gap-3">
            <Button variant="outline" className="self-start" onClick={() => setIsOpen(true)}>
                <CalendarClock />
                積立設定
            </Button>
            <RecurringDepositDialog open={isOpen} onOpenChange={setIsOpen} onSaved={() => router.refresh()} />
            <RecurringDepositSection
                run={data.latestRuns.find((run) => run.job === "RECURRING_DEPOSIT") ?? null}
                rules={data.recurringDeposits}
                initial={data.recurringMonth}
                onChanged={() => router.refresh()}
            />
        </div>
    )
}
