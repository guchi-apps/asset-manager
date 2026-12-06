"use client"

import * as React from "react"
import { Plus } from "lucide-react"
import { toast } from "sonner"
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

import { saveLifePlan } from "@/app/actions/life-plan"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { EventDialog, PremiseDialog, StreamDialog, type PremiseValues, type StreamKind } from "@/components/life-plan/life-plan-dialogs"
import { formatManYen, simulateLifePlan, type LifePlanData, type LifePlanEvent, type LifePlanRow, type LifePlanStream } from "@/lib/life-plan"
import type { LifePlanPageData } from "@/lib/life-plan-service"
import { cn } from "@/lib/utils"

const INCOME_COLOR = "#16a34a"
const EXPENSE_COLOR = "#f97316"
const BALANCE_COLOR = "#6366f1"

/** グラフの縦軸。「1億」「5,000万」 */
function axisLabel(yen: number): string {
    const man = Math.round(yen / 10_000)
    if (Math.abs(man) >= 10_000) return `${Math.round((man / 10_000) * 10) / 10}億`
    return `${man.toLocaleString("ja-JP")}万`
}

type MobilePanel = "table" | "premise" | "plans" | "events"

const MOBILE_PANELS: { value: MobilePanel; label: string }[] = [
    { value: "table", label: "年ごと" },
    { value: "premise", label: "前提" },
    { value: "plans", label: "収入・支出" },
    { value: "events", label: "イベント" },
]

interface ChartPoint {
    age: number
    year: number
    収入: number
    支出: number
    資産残高: number
    events: string[]
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: ChartPoint }[] }) {
    const p = payload?.[0]?.payload
    if (!active || !p) return null
    return (
        <div className="min-w-44 rounded-md border bg-background px-2.5 py-1.5 text-xs shadow-md tabular-nums">
            <div className="text-muted-foreground">
                {p.year}年（{p.age}歳）
            </div>
            <div className="flex justify-between gap-4">
                <span>収入</span>
                <span>{formatManYen(p.収入)}</span>
            </div>
            <div className="flex justify-between gap-4">
                <span>支出</span>
                <span>{formatManYen(p.支出)}</span>
            </div>
            <div className="flex justify-between gap-4 font-medium">
                <span>年末資産</span>
                <span className={cn(p.資産残高 < 0 && "text-destructive")}>{formatManYen(p.資産残高)}</span>
            </div>
            {p.events.length > 0 && <div className="mt-1 text-muted-foreground">{p.events.join("・")}</div>}
        </div>
    )
}

function Kpi({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
    return (
        <Card className="gap-1 py-3">
            <CardContent className="flex flex-col px-4">
                <span className="text-xs text-muted-foreground">{label}</span>
                <span className={cn("text-lg font-bold tabular-nums md:text-xl", warn && "text-destructive")}>{value}</span>
                {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
            </CardContent>
        </Card>
    )
}

function SectionCard({
    title,
    description,
    action,
    className,
    children,
}: {
    title: string
    description?: string
    action?: React.ReactNode
    className?: string
    children: React.ReactNode
}) {
    return (
        <Card className={cn("gap-2 py-4", className)}>
            <CardHeader className="flex flex-row items-start justify-between gap-2 px-4">
                <div className="flex min-w-0 flex-col gap-1">
                    <CardTitle className="text-sm">{title}</CardTitle>
                    {description && <CardDescription>{description}</CardDescription>}
                </div>
                {action}
            </CardHeader>
            <CardContent className="px-4">{children}</CardContent>
        </Card>
    )
}

function AddButton({ onClick }: { onClick: () => void }) {
    return (
        <Button variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={onClick}>
            <Plus className="size-3.5" />
            追加
        </Button>
    )
}

function ListRow({ name, sub, amount, positive, onClick }: { name: string; sub: string; amount: string; positive?: boolean; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className="flex w-full items-center justify-between gap-2 border-t py-2 text-left first:border-t-0 hover:bg-muted/40">
            <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{name}</span>
                <span className="text-[11px] text-muted-foreground">{sub}</span>
            </span>
            <span className={cn("shrink-0 text-sm tabular-nums", positive && "text-emerald-700 dark:text-emerald-400")}>{amount}</span>
        </button>
    )
}

/** ライフプラン（生涯収支計画。Issue #1758） */
export function LifePlanView({ data }: { data: LifePlanPageData }) {
    const { actuals, currentYear } = data
    const [birthYear, setBirthYear] = React.useState(data.birthYear)
    const [retirementAge, setRetirementAge] = React.useState(data.retirementAge)
    const [plan, setPlan] = React.useState<LifePlanData>(data.plan)
    const [panel, setPanel] = React.useState<MobilePanel>("table")
    const [premiseOpen, setPremiseOpen] = React.useState(false)
    const [streamEdit, setStreamEdit] = React.useState<{ kind: StreamKind; target: LifePlanStream | null } | null>(null)
    const [eventTarget, setEventTarget] = React.useState<LifePlanEvent | null | undefined>(undefined)

    const persist = async (next: { birthYear?: number | null; retirementAge?: number | null; plan?: LifePlanData }): Promise<boolean> => {
        const input = {
            birthYear: next.birthYear !== undefined ? next.birthYear : birthYear,
            retirementAge: next.retirementAge !== undefined ? next.retirementAge : retirementAge,
            plan: next.plan ?? plan,
        }
        const result = await saveLifePlan(input)
        if (!result.success) {
            toast.error(result.error)
            return false
        }
        setBirthYear(input.birthYear)
        setRetirementAge(input.retirementAge)
        setPlan(result.plan)
        toast.success("ライフプランを保存しました")
        return true
    }

    const currentAge = birthYear != null ? currentYear - birthYear : null
    const sim = React.useMemo(
        () => (birthYear != null ? simulateLifePlan({ birthYear, retirementAge, currentYear, fallbackAssets: actuals.assets, plan }) : null),
        [birthYear, retirementAge, currentYear, actuals.assets, plan]
    )
    const chartData: ChartPoint[] = React.useMemo(
        () => (sim?.rows ?? []).map((r) => ({ age: r.age, year: r.year, 収入: r.income, 支出: r.expense, 資産残高: r.balance, events: r.events })),
        [sim]
    )

    const premise: PremiseValues = React.useMemo(
        () => ({
            birthYear,
            retirementAge,
            endAge: plan.endAge,
            currentAssets: plan.currentAssets,
            returnRate: plan.returnRate,
            inflationRate: plan.inflationRate,
        }),
        [birthYear, retirementAge, plan]
    )

    const savePremise = (values: PremiseValues) =>
        persist({
            birthYear: values.birthYear,
            retirementAge: values.retirementAge,
            plan: { ...plan, endAge: values.endAge, currentAssets: values.currentAssets, returnRate: values.returnRate, inflationRate: values.inflationRate },
        })

    const saveStream = (kind: StreamKind, stream: LifePlanStream) => {
        const list = plan[kind]
        const next = list.some((s) => s.id === stream.id) ? list.map((s) => (s.id === stream.id ? stream : s)) : [...list, stream]
        return persist({ plan: { ...plan, [kind]: next } })
    }
    const deleteStream = (kind: StreamKind, id: string) => persist({ plan: { ...plan, [kind]: plan[kind].filter((s) => s.id !== id) } })

    const saveEvent = (event: LifePlanEvent) => {
        const next = plan.events.some((e) => e.id === event.id) ? plan.events.map((e) => (e.id === event.id ? event : e)) : [...plan.events, event]
        return persist({ plan: { ...plan, events: next } })
    }
    const deleteEvent = (id: string) => persist({ plan: { ...plan, events: plan.events.filter((e) => e.id !== id) } })

    const hidden = (p: MobilePanel) => panel !== p && "max-md:hidden"
    const sortedEvents = React.useMemo(() => [...plan.events].sort((a, b) => a.age - b.age), [plan.events])
    const assetsSource = plan.currentAssets != null ? "入力した値" : actuals.assets != null ? "投資資産・口座の残高" : "未入力（0円）"
    const actualMonths = actuals.months < 12 && actuals.months > 0 ? `（${actuals.months}か月分を年額に換算）` : ""

    return (
        <div className="flex flex-col gap-4 px-1 py-2 md:px-2 md:py-4">
            {sim && currentAge != null ? (
                <div className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4">
                    <Kpi
                        label={retirementAge != null ? `退職時（${retirementAge}歳）の資産` : "退職時の資産"}
                        value={sim.atRetirement ? formatManYen(sim.atRetirement.balance) : "—"}
                        sub={sim.atRetirement ? `${sim.atRetirement.year}年末` : retirementAge == null ? "退職年齢が未設定です" : "試算の範囲外です"}
                        warn={(sim.atRetirement?.balance ?? 0) < 0}
                    />
                    <Kpi
                        label="資産のピーク"
                        value={sim.peak ? formatManYen(sim.peak.balance) : "—"}
                        sub={sim.peak ? `${sim.peak.age}歳（${sim.peak.year}年）` : undefined}
                    />
                    {sim.depletion ? (
                        <Kpi label="資産が尽きる年齢" value={`${sim.depletion.age}歳`} sub={`${sim.depletion.year}年に残高がマイナス`} warn />
                    ) : (
                        <Kpi
                            label={`${plan.endAge}歳時点の資産`}
                            value={sim.last ? formatManYen(sim.last.balance) : "—"}
                            sub={sim.last ? "最後まで尽きません" : undefined}
                        />
                    )}
                    <Kpi
                        label="前提"
                        value={`利回り ${plan.returnRate}%・物価 ${plan.inflationRate}%`}
                        sub={`${currentAge}歳〜${plan.endAge}歳・1年単位`}
                    />
                </div>
            ) : (
                <Card className="py-4">
                    <CardContent className="flex flex-col items-start gap-2 px-4 text-sm">
                        <p>生年を入れると、今年から何歳までの収入・支出と資産の残高を1年ごとに試算します。</p>
                        <Button size="sm" onClick={() => setPremiseOpen(true)}>
                            前提を入力する
                        </Button>
                    </CardContent>
                </Card>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
                <div className="flex min-w-0 flex-col gap-4">
                    {sim && (
                        <SectionCard title="生涯の収支と資産残高" description="棒は年ごとの収入・支出（イベント込み）、線は年末の金融資産。● はイベントのある年">
                            {chartData.length > 0 ? (
                                <div className="h-64 md:h-80">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                                            <CartesianGrid vertical={false} strokeOpacity={0.3} />
                                            <XAxis dataKey="age" tick={{ fontSize: 11 }} tickFormatter={(v: number) => `${v}歳`} interval="preserveStartEnd" minTickGap={16} />
                                            <YAxis tickFormatter={axisLabel} tick={{ fontSize: 11 }} width={52} />
                                            <Tooltip
                                                cursor={{ fill: "currentColor", fillOpacity: 0.08 }}
                                                content={({ active, payload }) => <ChartTooltip active={active} payload={payload as { payload: ChartPoint }[] | undefined} />}
                                            />
                                            <Legend wrapperStyle={{ fontSize: 12 }} />
                                            {retirementAge != null && (
                                                <ReferenceLine x={retirementAge} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 3" label={{ value: "退職", fontSize: 10, position: "insideTopRight" }} />
                                            )}
                                            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.4} />
                                            <Bar dataKey="収入" isAnimationActive={false} fill={INCOME_COLOR} fillOpacity={0.85} />
                                            <Bar dataKey="支出" isAnimationActive={false} fill={EXPENSE_COLOR} fillOpacity={0.85} />
                                            <Line dataKey="資産残高" type="monotone" isAnimationActive={false} stroke={BALANCE_COLOR} strokeWidth={2.2} dot={false} />
                                            {chartData
                                                .filter((p) => p.events.length > 0)
                                                .map((p) => (
                                                    <ReferenceDot key={p.age} x={p.age} y={0} r={3} fill={BALANCE_COLOR} stroke="none" />
                                                ))}
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                            ) : (
                                <p className="py-6 text-center text-sm text-muted-foreground">何歳まで見るかが今の年齢より前です。前提を直してください</p>
                            )}
                        </SectionCard>
                    )}

                    <div className="flex h-9 w-full rounded-lg bg-muted p-[3px] text-xs md:hidden" role="group" aria-label="表示の切り替え">
                        {MOBILE_PANELS.map((p) => (
                            <button
                                key={p.value}
                                type="button"
                                aria-pressed={panel === p.value}
                                onClick={() => setPanel(p.value)}
                                className={cn(
                                    "flex-1 rounded-md px-1 font-medium",
                                    panel === p.value ? "bg-background text-foreground shadow-sm dark:bg-input/30" : "text-foreground/60"
                                )}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>

                    {sim && <YearTable rows={sim.rows} className={cn(hidden("table"))} />}
                </div>

                <div className="flex min-w-0 flex-col gap-4">
                    <SectionCard
                        title="前提"
                        className={cn(hidden("premise"))}
                        action={
                            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setPremiseOpen(true)}>
                                編集
                            </Button>
                        }
                    >
                        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                            {(
                                [
                                    ["生年", birthYear != null ? `${birthYear}年（${currentAge}歳）` : "未設定"],
                                    ["退職年齢", retirementAge != null ? `${retirementAge}歳` : "未設定"],
                                    ["何歳まで見るか", `${plan.endAge}歳`],
                                    ["現在の金融資産", formatManYen(plan.currentAssets ?? actuals.assets ?? 0)],
                                    ["運用利回り（年）", `${plan.returnRate}%`],
                                    ["物価上昇率（年）", `${plan.inflationRate}%`],
                                ] as const
                            ).map(([label, value]) => (
                                <div key={label} className="flex min-w-0 flex-col">
                                    <dt className="text-[11px] text-muted-foreground">{label}</dt>
                                    <dd className="tabular-nums">{value}</dd>
                                </div>
                            ))}
                        </dl>
                        <p className="mt-2 text-[11px] text-muted-foreground">現在の金融資産: {assetsSource}。生年・退職年齢はリバランスの投資プロフィールと共通です</p>
                    </SectionCard>

                    {(["incomes", "expenses"] as const).map((kind) => (
                        <SectionCard
                            key={kind}
                            title={kind === "incomes" ? "収入の計画" : "支出の計画"}
                            className={cn(hidden("plans"))}
                            action={<AddButton onClick={() => setStreamEdit({ kind, target: null })} />}
                        >
                            {plan[kind].length === 0 ? (
                                <p className="text-xs text-muted-foreground">
                                    {kind === "incomes" ? "給与（手取り）・再雇用・年金などを、年額と年齢の範囲で入れます" : "生活費・住居費・教育費などを、年額と年齢の範囲で入れます"}
                                </p>
                            ) : (
                                <div className="flex flex-col">
                                    {plan[kind].map((s) => (
                                        <ListRow
                                            key={s.id}
                                            name={s.name}
                                            sub={`${s.fromAge}〜${s.toAge}歳`}
                                            amount={`${formatManYen(s.amount)}/年`}
                                            positive={kind === "incomes"}
                                            onClick={() => setStreamEdit({ kind, target: s })}
                                        />
                                    ))}
                                </div>
                            )}
                            {(kind === "incomes" ? actuals.annualIncome : actuals.annualExpense) != null && (
                                <p className="mt-2 text-[11px] text-muted-foreground">
                                    {kind === "incomes" ? "直近12か月の家計簿の収入" : "直近12か月の家計簿の支出（特別な支出を除く）"}: 年{" "}
                                    {formatManYen((kind === "incomes" ? actuals.annualIncome : actuals.annualExpense) ?? 0)}
                                    {actualMonths}
                                </p>
                            )}
                        </SectionCard>
                    ))}

                    <SectionCard title="ライフイベント" className={cn(hidden("events"))} action={<AddButton onClick={() => setEventTarget(null)} />}>
                        {sortedEvents.length === 0 ? (
                            <p className="text-xs text-muted-foreground">住宅購入・車の買い替え・退職金など、その年だけの出入りを入れます</p>
                        ) : (
                            <div className="flex flex-col">
                                {sortedEvents.map((e) => (
                                    <ListRow
                                        key={e.id}
                                        name={e.name}
                                        sub={`${e.age}歳${birthYear != null ? `（${birthYear + e.age}年）` : ""}`}
                                        amount={`${e.amount > 0 ? "+" : ""}${formatManYen(e.amount)}`}
                                        positive={e.amount > 0}
                                        onClick={() => setEventTarget(e)}
                                    />
                                ))}
                            </div>
                        )}
                    </SectionCard>
                </div>
            </div>

            <PremiseDialog open={premiseOpen} onOpenChange={setPremiseOpen} initial={premise} actualAssets={actuals.assets} onSave={savePremise} />
            <StreamDialog
                kind={streamEdit?.kind ?? "incomes"}
                target={streamEdit ? streamEdit.target : undefined}
                onClose={() => setStreamEdit(null)}
                defaultFromAge={currentAge ?? 0}
                defaultToAge={streamEdit?.kind === "incomes" && retirementAge != null ? Math.max(retirementAge - 1, currentAge ?? 0) : plan.endAge}
                actualAnnual={streamEdit?.kind === "expenses" ? actuals.annualExpense : actuals.annualIncome}
                actualLabel={streamEdit?.kind === "expenses" ? "直近12か月の家計簿の支出" : "直近12か月の家計簿の収入"}
                onSave={(stream) => saveStream(streamEdit?.kind ?? "incomes", stream)}
                onDelete={(id) => deleteStream(streamEdit?.kind ?? "incomes", id)}
            />
            <EventDialog
                target={eventTarget}
                onClose={() => setEventTarget(undefined)}
                defaultAge={currentAge ?? 0}
                birthYear={birthYear}
                onSave={saveEvent}
                onDelete={deleteEvent}
            />
        </div>
    )
}

function YearTable({ rows, className }: { rows: LifePlanRow[]; className?: string }) {
    return (
        <SectionCard title="年ごとの収支" className={className}>
            {rows.length === 0 ? (
                <p className="text-xs text-muted-foreground">試算する年がありません</p>
            ) : (
                <div className="max-h-[28rem] overflow-auto">
                    <table className="w-full min-w-[22rem] text-xs tabular-nums">
                        <thead className="sticky top-0 bg-card">
                            <tr className="text-muted-foreground">
                                <th className="py-1 text-left font-normal">年（年齢）</th>
                                <th className="py-1 text-right font-normal">収入</th>
                                <th className="py-1 text-right font-normal">支出</th>
                                <th className="py-1 text-right font-normal">収支</th>
                                <th className="py-1 text-right font-normal">年末資産</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => {
                                const net = r.income - r.expense
                                return (
                                    <tr key={r.age} className={cn("border-t", r.events.length > 0 && "bg-muted/40")}>
                                        <td className="py-1">
                                            {r.year}（{r.age}）
                                            {r.events.length > 0 && <div className="text-[10px] text-muted-foreground">{r.events.join("・")}</div>}
                                        </td>
                                        <td className="py-1 text-right">{formatManYen(r.income)}</td>
                                        <td className="py-1 text-right">{formatManYen(r.expense)}</td>
                                        <td className={cn("py-1 text-right", net < 0 && "text-destructive")}>{formatManYen(net)}</td>
                                        <td className={cn("py-1 text-right", r.balance < 0 && "text-destructive")}>{formatManYen(r.balance)}</td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </SectionCard>
    )
}
