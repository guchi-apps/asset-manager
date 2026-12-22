import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { formatStatementAmount, type StatementGroup, type StatementLine } from "@/lib/payroll/statement"

function GroupCard({ title, lines }: { title: string; lines: StatementLine[] }) {
    if (lines.length === 0) return null
    return (
        <Card className="min-w-0">
            <CardHeader>
                <CardTitle>{title}</CardTitle>
            </CardHeader>
            <CardContent>
                <ul className="divide-y rounded-md border text-sm">
                    {lines.map((line, index) => (
                        <li
                            key={`${line.label}-${index}`}
                            className={`flex justify-between gap-2 px-3 py-2 ${line.total ? "bg-muted/50 font-semibold" : ""}`}
                        >
                            <span className="min-w-0 break-words">{line.label}</span>
                            <span className="shrink-0 tabular-nums">{formatStatementAmount(line.amount, line.money)}</span>
                        </li>
                    ))}
                </ul>
            </CardContent>
        </Card>
    )
}

export function AgentStatementView({ lines }: { lines: StatementLine[] }) {
    const of = (group: StatementGroup) => lines.filter((line) => line.group === group)
    return (
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-4">
                <GroupCard title="支給" lines={of("pay")} />
                <GroupCard title="勤怠・その他" lines={of("other")} />
            </div>
            <div className="min-w-0">
                <GroupCard title="控除" lines={of("deduction")} />
            </div>
        </div>
    )
}
