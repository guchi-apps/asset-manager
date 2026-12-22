import Link from "next/link"
import { redirect } from "next/navigation"
import { ChevronRight } from "lucide-react"

import { PaydayBadge } from "@/components/payroll/payday-badge"
import { Card, CardContent } from "@/components/ui/card"
import { getCurrentUserId } from "@/lib/auth"
import { getAgentImportedSalaries } from "@/lib/payroll/queries"

export const dynamic = "force-dynamic"

// メールから取り込んだ給与明細の一覧（Issue #2034）
export default async function AgentSalariesPage() {
    const userId = await getCurrentUserId()
    if (!userId) redirect("/login")
    const salaries = await getAgentImportedSalaries(userId)

    return (
        <div className="space-y-2 pt-4">
            {salaries.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">メールから取り込んだ明細はまだありません</p>
            ) : (
                salaries.map((salary) => (
                    <Link key={salary.id} href={`/salaries/agent/${salary.id}`} className="block">
                        <Card>
                            <CardContent className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <p className="flex flex-wrap items-center gap-2 font-medium">
                                        {salary.salaryDate.slice(0, 4)}年{Number(salary.salaryDate.slice(5, 7))}月分
                                        <PaydayBadge salaryDate={salary.salaryDate} />
                                    </p>
                                    <p className="text-xs text-muted-foreground">支給日 {salary.salaryDate.slice(0, 10).replaceAll("-", "/")}</p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2 text-right tabular-nums">
                                    <div>
                                        <p className="font-medium">
                                            <span className="mr-1 text-xs text-muted-foreground">手取り</span>
                                            {Number(salary.netSalary).toLocaleString("ja-JP")} 円
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                            総支給 {Number(salary.grossSalary).toLocaleString("ja-JP")} 円
                                        </p>
                                    </div>
                                    <ChevronRight className="size-4 text-muted-foreground" />
                                </div>
                            </CardContent>
                        </Card>
                    </Link>
                ))
            )}
            <p className="pt-2 text-xs text-muted-foreground">この一覧はメールから取り込んだ明細だけです。</p>
        </div>
    )
}
