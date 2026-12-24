import Link from "next/link"
import { notFound, redirect } from "next/navigation"

import { AgentStatementView } from "@/components/payroll/agent-statement-view"
import { PaydayBadge } from "@/components/payroll/payday-badge"
import { EntryDetail } from "@/components/payroll/payroll-timeline"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getCurrentUserId } from "@/lib/auth"
import { mergePayrollEntries } from "@/lib/payroll/combined"
import { getAgentImportedSalary } from "@/lib/payroll/queries"
import { isEditedAfterImport } from "@/lib/payroll/statement"

export const dynamic = "force-dynamic"

// 取込明細の詳細（Issue #2034）。支給日前でも表示する
export default async function AgentSalaryPage({ params }: { params: Promise<{ salaryId: string }> }) {
    const userId = await getCurrentUserId()
    if (!userId) redirect("/login")
    const { salaryId } = await params
    const data = await getAgentImportedSalary(userId, salaryId)
    if (!data) notFound()
    const { salary, statement, items } = data
    const gross = Number(salary.grossSalary)
    const net = Number(salary.netSalary)

    return (
        <div className="space-y-4 pt-4">
            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                    <CardTitle>
                        {salary.salaryDate.slice(0, 4)}年{Number(salary.salaryDate.slice(5, 7))}月分
                    </CardTitle>
                    <PaydayBadge salaryDate={salary.salaryDate} />
                </CardHeader>
                <CardContent className="space-y-2">
                    <dl className="grid grid-cols-2 gap-3">
                        <div>
                            <dt className="text-xs text-muted-foreground">手取り</dt>
                            <dd className="text-2xl font-bold tabular-nums">{net.toLocaleString("ja-JP")} 円</dd>
                        </div>
                        <div>
                            <dt className="text-xs text-muted-foreground">総支給</dt>
                            <dd className="text-2xl font-bold tabular-nums">{gross.toLocaleString("ja-JP")} 円</dd>
                        </div>
                    </dl>
                    <p className="text-xs text-muted-foreground">
                        <span className="mr-3">支給日 {salary.salaryDate.slice(0, 10).replaceAll("-", "/")}</span>給与に登録済み
                    </p>
                </CardContent>
            </Card>

            {statement ? (
                <>
                    <h2 className="text-sm font-medium">取り込んだ時点の明細の記載</h2>
                    {isEditedAfterImport(statement.saved, { grossSalary: gross, netSalary: net, data: salary.data }) ? (
                        <p className="text-sm text-muted-foreground">
                            取り込んだあとに給与が編集されています。下の記載は編集前の内容で、上の金額が現在の値です。
                        </p>
                    ) : null}
                    <AgentStatementView lines={statement.lines} />
                </>
            ) : (
                <Card>
                    <CardContent>
                        <EntryDetail entry={mergePayrollEntries([salary], [])[0]} previous={undefined} items={items} />
                    </CardContent>
                </Card>
            )}

            <div className="flex flex-wrap justify-between gap-2">
                <Button asChild variant="outline">
                    <Link href="/salaries/agent">一覧へ</Link>
                </Button>
                <Button asChild variant="outline">
                    <Link href={`/salaries/${salary.id}/edit`}>内容を編集</Link>
                </Button>
            </div>
        </div>
    )
}
