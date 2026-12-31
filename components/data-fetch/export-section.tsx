"use client"

import * as React from "react"
import { Download } from "lucide-react"

import { exportLedgerCsvAction, exportSettingsCsvAction, type CsvExportResult } from "@/app/actions/ledger-export"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { getTodayDateInput } from "@/lib/valuation-day"

function download(csv: string, fileName: string) {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
    const a = document.createElement("a")
    a.href = url
    a.download = fileName
    a.click()
    URL.revokeObjectURL(url)
}

/** 家計簿の明細と取得元の設定を、CSVで書き出す（#2211） */
export function ExportSection() {
    const [from, setFrom] = React.useState("")
    const [to, setTo] = React.useState("")
    const [busy, setBusy] = React.useState(false)
    const [message, setMessage] = React.useState<{ error: boolean; text: string } | null>(null)

    const run = async (request: () => Promise<CsvExportResult>, fileName: string) => {
        setBusy(true)
        setMessage(null)
        try {
            const result = await request()
            if (!result.success) return setMessage({ error: true, text: result.error })
            download(result.csv, fileName)
            setMessage({ error: false, text: `${result.rows}件を書き出しました` })
        } catch {
            setMessage({ error: true, text: "書き出せませんでした。通信を確かめてください" })
        } finally {
            setBusy(false)
        }
    }

    const today = getTodayDateInput()

    return (
        <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold">明細</h2>
                <p className="text-sm text-muted-foreground">空欄の側は期間を区切りません。</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="export-from">開始日</Label>
                        <Input id="export-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="export-to">終了日</Label>
                        <Input id="export-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                    </div>
                </div>
                <Button
                    className="self-start"
                    disabled={busy}
                    onClick={() => run(() => exportLedgerCsvAction(from, to), `ledger-${today}.csv`)}
                >
                    <Download />
                    明細を書き出す
                </Button>
            </section>
            <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold">取得元の一覧</h2>
                <p className="text-sm text-muted-foreground">口座と投資資産ごとの取得元と、取り込み元での名前です。</p>
                <Button
                    variant="outline"
                    className="self-start"
                    disabled={busy}
                    onClick={() => run(exportSettingsCsvAction, `sources-${today}.csv`)}
                >
                    <Download />
                    一覧を書き出す
                </Button>
            </section>
            <p role="status" className={message?.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
                {message?.text}
            </p>
        </div>
    )
}
