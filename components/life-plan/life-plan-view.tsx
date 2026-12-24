"use client"

import * as React from "react"
import { Download, Plus } from "lucide-react"
import { toast } from "sonner"
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

import { saveLifePlan } from "@/app/actions/life-plan"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
    CellDialog,
    PastCellDialog,
    PastConfirmDialog,
    ChildDialog,
    EventDialog,
    ExpenseDialog,
    HousingDialog,
    IncomeDialog,
    PremiseDialog,
    type CellTarget,
    type PastField,
    type PastTarget,
    type PastYearState,
    type PremiseValues,
} from "@/components/life-plan/life-plan-dialogs"
import {
    annualLoanPayment,
    describeCourses,
    firstYearBreakdown,
    formatManYen,
    lifePlanCsv,
    resolveHousingCategoryIds,
    flowComputedValue,
    simulateLifePlan,
    splitActualExpense,
    lifePlanChartPoints,
    mergePastActuals,
    confirmPastYear,
    pastFieldValue,
    setPastValue,
    unconfirmPastYear,
    type LifePlanChartPoint,
    type LifePlanActualPoint,
    type FlowOverrideKey,
    type PastEntryKey,
    type LifePlanChild,
    type LifePlanData,
    type LifePlanEvent,
    type LifePlanExpense,
    type LifePlanHousing,
    type LifePlanIncome,
    type LifePlanSimulation,
} from "@/lib/life-plan"
import type { LifePlanActuals, LifePlanPageData } from "@/lib/life-plan-service"
import { cn } from "@/lib/utils"
import { HelpTip } from "@/components/ui/help-tip"

const INCOME_COLOR = "#16a34a"
const EXPENSE_COLOR = "#f97316"
const BALANCE_COLOR = "#6366f1"
/** グラフの実績（今年度より前）の棒の濃さ */
const ACTUAL_BAR_OPACITY = 0.4
/** キャッシュフロー表に並べる過去の実績の年度数（今年度の前の2年度） */
const PAST_YEARS = 2

/** グラフの縦軸。「1億」「5,000万」 */
function axisLabel(yen: number): string {
    const man = Math.round(yen / 10_000)
    if (Math.abs(man) >= 10_000) return `${Math.round((man / 10_000) * 10) / 10}億`
    return `${man.toLocaleString("ja-JP")}万`
}

/** 表の金額（万円の数字だけ）。0は「–」 */
function manCell(yen: number): string {
    const man = Math.round(yen / 10_000)
    return man === 0 ? "–" : man.toLocaleString("ja-JP")
}

/** 「548万」「−12万」 */
function manShort(yen: number): string {
    const man = Math.round(yen / 10_000)
    return `${man < 0 ? "−" : ""}${Math.abs(man).toLocaleString("ja-JP")}万`
}

/** 「+28万」「−4万」「±0」 */
function diffMan(yen: number): string {
    const man = Math.round(yen / 10_000)
    if (man === 0) return "±0"
    return `${man > 0 ? "+" : "−"}${Math.abs(man).toLocaleString("ja-JP")}万`
}

type MobilePanel = "table" | "actual" | "input"

const MOBILE_PANELS: { value: MobilePanel; label: string }[] = [
    { value: "table", label: "年ごと" },
    { value: "actual", label: "現状" },
    { value: "input", label: "入力" },
]

type InputTab = "incomes" | "expenses" | "housing" | "children" | "events" | "premise"

const INPUT_TABS: { value: InputTab; label: string }[] = [
    { value: "incomes", label: "収入" },
    { value: "expenses", label: "生活費" },
    { value: "housing", label: "住まい" },
    { value: "children", label: "子ども" },
    { value: "events", label: "イベント" },
    { value: "premise", label: "前提" },
]

/** グラフの左端の年齢。シミュレーションの開始がこれより後でも、ここから軸を始める */
const CHART_START_AGE = 25
/** スマホでの1年あたりの幅（px）。棒が細くならない幅にして、はみ出る分は横スクロールで見る */
const CHART_MOBILE_YEAR_WIDTH = 28

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: LifePlanChartPoint }[] }) {
    const p = payload?.[0]?.payload
    if (!active || !p || p.blank) return null
    return (
        <div className="min-w-44 rounded-md border bg-background px-2.5 py-1.5 text-xs shadow-md tabular-nums">
            <div className="text-muted-foreground">
                {p.year}年度（{p.age}歳）{p.actual && <Chip tone="actual">実績</Chip>}
            </div>
            <div className="flex justify-between gap-4">
                <span>収入</span>
                <span>{p.収入 != null ? formatManYen(p.収入) : "—"}</span>
            </div>
            <div className="flex justify-between gap-4">
                <span>支出</span>
                <span>{p.支出 != null ? formatManYen(p.支出) : "—"}</span>
            </div>
            {!p.actual && (
                <div className="flex justify-between gap-4 font-medium">
                    <span>年度末資産</span>
                    <span className={cn((p.資産残高 ?? 0) < 0 && "text-destructive")}>{formatManYen(p.資産残高 ?? 0)}</span>
                </div>
            )}
            {p.events.length > 0 && <div className="mt-1 flex flex-col text-muted-foreground">{p.events.map((event, i) => <span key={i}>{event}</span>)}</div>}
        </div>
    )
}

function Kpi({ label, value, sub, warn }: { label: string; value: React.ReactNode; sub?: string; warn?: boolean }) {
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
        <Card className={cn("min-w-0 gap-2 py-4", className)}>
            <CardHeader className="flex flex-row items-start justify-between gap-2 px-4">
                <div className="flex min-w-0 flex-col gap-1">
                    <CardTitle className="flex items-center gap-1.5 text-sm">
                        {title}
                        {description && <HelpTip>{description}</HelpTip>}
                    </CardTitle>
                </div>
                {action}
            </CardHeader>
            <CardContent className="min-w-0 px-4">{children}</CardContent>
        </Card>
    )
}

function AddButton({ onClick, label }: { onClick: () => void; label: string }) {
    return (
        <Button variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={onClick} aria-label={`${label}を追加`}>
            <Plus className="size-3.5" />
            追加
        </Button>
    )
}

function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "actual" }) {
    return (
        <span
            className={cn(
                "ml-1 inline-block rounded-full px-1.5 text-[10px] font-normal",
                tone === "actual" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-muted text-muted-foreground"
            )}
        >
            {children}
        </span>
    )
}

/** 入力の一覧の表。行を押すと編集が開く */
function InputTable({ head, rows, empty }: { head: string[]; rows: { key: string; cells: React.ReactNode[]; label: string; onEdit: () => void }[]; empty: string }) {
    if (rows.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>
    return (
        <table className="w-full text-xs tabular-nums">
            <thead>
                <tr className="text-muted-foreground">
                    {head.map((h, i) => (
                        <th key={h} className={cn("py-1 font-normal", i === 0 ? "text-left" : "text-right")}>
                            {h}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((r) => (
                    <tr key={r.key} className="cursor-pointer border-t align-top hover:bg-muted/40" onClick={r.onEdit}>
                        {r.cells.map((c, i) =>
                            i === 0 ? (
                                <td key={i} className="py-1.5 pr-2 text-left">
                                    <button
                                        type="button"
                                        className="text-left text-[13px] underline-offset-2 hover:underline"
                                        aria-label={`${r.label}を編集`}
                                        onClick={(e) => {
                                            e.stopPropagation()
                                            r.onEdit()
                                        }}
                                    >
                                        {c}
                                    </button>
                                </td>
                            ) : (
                                <td key={i} className="py-1.5 pl-1 text-right">
                                    {c}
                                </td>
                            )
                        )}
                    </tr>
                ))}
            </tbody>
        </table>
    )
}

function Sub({ children }: { children: React.ReactNode }) {
    return <span className="block text-[10.5px] text-muted-foreground">{children}</span>
}

/** ライフプラン（生涯収支計画。Issue #1758・#1768） */
export function LifePlanView({ data }: { data: LifePlanPageData }) {
    const { actuals, currentYear } = data
    const [birthYear, setBirthYear] = React.useState(data.birthYear)
    const [retirementAge, setRetirementAge] = React.useState(data.retirementAge)
    const [plan, setPlan] = React.useState<LifePlanData>(data.plan)
    const [panel, setPanel] = React.useState<MobilePanel>("table")
    const [inputTab, setInputTab] = React.useState<InputTab>("incomes")
    const [premiseOpen, setPremiseOpen] = React.useState(false)
    const [incomeTarget, setIncomeTarget] = React.useState<LifePlanIncome | null | undefined>(undefined)
    const [expenseTarget, setExpenseTarget] = React.useState<LifePlanExpense | null | undefined>(undefined)
    const [housingTarget, setHousingTarget] = React.useState<LifePlanHousing | null | undefined>(undefined)
    const [childTarget, setChildTarget] = React.useState<LifePlanChild | null | undefined>(undefined)
    const [eventTarget, setEventTarget] = React.useState<LifePlanEvent | null | undefined>(undefined)
    const [cellTarget, setCellTarget] = React.useState<CellTarget | null>(null)
    const [pastTarget, setPastTarget] = React.useState<PastTarget | null>(null)
    // 資産の記録の自動集計に、手入力した過去の実績を重ねる
    // 年額を空にした（家計簿の実績を使う）最初の支出項目が「生活費」。過去の列では支出計から他の行を引いた残りを入れる（#1849）
    const livingKey = React.useMemo(() => {
        const living = plan.expenses.find((x) => x.amount == null)
        return living ? `expense:${living.id}` : undefined
    }, [plan.expenses])
    const past = React.useMemo(() => mergePastActuals(data.pastActuals, plan.pastEntries, currentYear, PAST_YEARS, data.ledgerYears, livingKey), [data.pastActuals, data.ledgerYears, plan.pastEntries, currentYear, livingKey])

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

    const housingIds = React.useMemo(() => resolveHousingCategoryIds(actuals.expenseByCategory), [actuals.expenseByCategory])
    const actualSplit = React.useMemo(() => splitActualExpense(actuals.annualExpense, actuals.expenseByCategory, housingIds), [actuals, housingIds])
    const netWorth = actuals.balance?.netWorth ?? null
    const startActual = React.useMemo(
        () => (actuals.balance ? { investment: actuals.balance.investment, cash: actuals.balance.cash, loan: actuals.balance.liabilities } : null),
        [actuals.balance]
    )

    // 金額を空にした収入項目と今年度のその他収入に使う、家計簿の収入の実績（#1830）
    const ledgerIncome = React.useMemo(
        () => ({ previousYearSalary: past.find((p) => p.year === currentYear - 1)?.salary ?? null, months: data.ledgerMonths }),
        [past, currentYear, data.ledgerMonths]
    )

    const currentAge = birthYear != null ? currentYear - birthYear : null
    const sim = React.useMemo(
        () =>
            birthYear != null
                ? simulateLifePlan({ birthYear, retirementAge, currentYear, fallbackAssets: netWorth, startActual, actualLiving: actualSplit.living, ledgerIncome, plan })
                : null,
        [birthYear, retirementAge, currentYear, netWorth, startActual, actualSplit.living, ledgerIncome, plan]
    )
    // 手入力を除いた計算値（セルの「計算値に戻す」・空欄保存で戻る値の表示用）
    const computedSim = React.useMemo(
        () =>
            birthYear != null && Object.keys(plan.cellOverrides).length > 0
                ? simulateLifePlan({ birthYear, retirementAge, currentYear, fallbackAssets: netWorth, startActual, actualLiving: actualSplit.living, ledgerIncome, plan: { ...plan, cellOverrides: {} } })
                : sim,
        [birthYear, retirementAge, currentYear, netWorth, startActual, actualSplit.living, ledgerIncome, plan, sim]
    )
    const chartData = React.useMemo(() => lifePlanChartPoints(sim?.rows ?? [], past, CHART_START_AGE), [sim, past])
    // スマホでは50年分が画面幅に収まる幅で描き、これを超える期間は横スクロールで見る
    const chartScrollWidth = `${chartData.length * CHART_MOBILE_YEAR_WIDTH}px`

    const premise: PremiseValues = React.useMemo(
        () => ({
            birthYear,
            retirementAge,
            endAge: plan.endAge,
            returnRate: plan.returnRate,
            inflationRate: plan.inflationRate,
        }),
        [birthYear, retirementAge, plan]
    )

    const savePremise = (values: PremiseValues) =>
        persist({
            birthYear: values.birthYear,
            retirementAge: values.retirementAge,
            plan: {
                ...plan,
                endAge: values.endAge,
                returnRate: values.returnRate,
                inflationRate: values.inflationRate,
            },
        })

    /** id で置き換え、無ければ末尾に足す */
    const upsert = <K extends "incomes" | "expenses" | "housing" | "children" | "events">(key: K, item: LifePlanData[K][number]) => {
        const list = plan[key] as { id: string }[]
        const next = list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]
        return persist({ plan: { ...plan, [key]: next } })
    }
    const remove = (key: "incomes" | "expenses" | "housing" | "children" | "events", id: string) =>
        persist({ plan: { ...plan, [key]: (plan[key] as { id: string }[]).filter((x) => x.id !== id) } })

    /** キャッシュフロー表の項目名から、その項目の編集を開く */
    const editLine = (key: string) => {
        const [kind, id] = key.split(":")
        if (kind === "income") setIncomeTarget(plan.incomes.find((s) => s.id === id))
        else if (kind === "expense") setExpenseTarget(plan.expenses.find((s) => s.id === id))
        else if (kind === "child") setChildTarget(plan.children.find((c) => c.id === id))
        else if (kind === "housing") {
            setPanel("input")
            setInputTab("housing")
            document.getElementById("life-plan-housing")?.scrollIntoView({ behavior: "smooth", block: "start" })
        }
    }

    /** キャッシュフロー表のセルを押して、その年だけの金額を入れる */
    const editCell = (lineKey: string, label: string, rowIndex: number) => {
        const row = sim?.rows[rowIndex]
        if (!row) return
        setCellTarget({
            lineKey,
            label,
            year: row.year,
            age: row.age,
            computed: computedSim?.rows[rowIndex] ? flowComputedValue(computedSim.rows[rowIndex], lineKey) : 0,
            manual: plan.cellOverrides[lineKey]?.[String(row.year)] ?? null,
        })
    }
    const saveCell = (target: CellTarget, amount: number | null) => {
        const years = { ...plan.cellOverrides[target.lineKey] }
        if (amount == null) delete years[String(target.year)]
        else years[String(target.year)] = amount
        const cellOverrides = { ...plan.cellOverrides, [target.lineKey]: years }
        if (Object.keys(years).length === 0) delete cellOverrides[target.lineKey]
        return persist({ plan: { ...plan, cellOverrides } })
    }

    /** 過去の実績のセルを押して、その年度のその項目だけの実績を入れる */
    const editPast = (year: number, field: PastField, label: string) => {
        const entry = plan.pastEntries[String(year)]
        const ledger = data.ledgerYears.find((p) => p.year === year)
        const point = past.find((p) => p.year === year)
        // 手入力を消したときに戻る値は、このセルを消した状態で組み直して読む
        const cleared = mergePastActuals(data.pastActuals, setPastValue(plan.pastEntries, year, field, null), currentYear, PAST_YEARS, data.ledgerYears, livingKey).find((p) => p.year === year)
        // その他支出は、家計簿の支出との差額を埋めるための行。他の行の合計から、入れると一致する額を目安に出す
        let note: string | null = null
        if (field.kind === "line" && field.key === "eventExpense" && ledger) {
            const others = Object.entries(entry?.lines ?? {}).filter(([k]) => k !== "eventExpense").reduce((sum, [, v]) => sum + v, 0)
            note = `家計簿の支出は${formatManYen(ledger.expense)}、他の行の合計は${formatManYen(others)}。その他支出に${formatManYen(Math.max(0, ledger.expense - others))}を入れると一致します`
        }
        setPastTarget({
            year,
            field,
            label,
            note,
            auto: cleared ? pastFieldValue(cleared, field) : null,
            current: point ? pastFieldValue(point, field) : null,
            manual: (field.kind === "line" ? entry?.lines?.[field.key] : entry?.[field.key]) ?? null,
        })
    }
    const savePast = (target: PastTarget, amount: number | null) =>
        persist({ plan: { ...plan, pastEntries: setPastValue(plan.pastEntries, target.year, target.field, amount) } })

    /** 実績の年度の確定・解除（#1867） */
    const [confirmTarget, setConfirmTarget] = React.useState<{ year: number; release: boolean } | null>(null)
    const confirmedPast = (year: number) => {
        const point = past.find((p) => p.year === year)
        return point ? confirmPastYear(plan.pastEntries, point, { oldest: year === past[0].year, livingKey }) : plan.pastEntries
    }
    const pastStates: Record<number, PastYearState> = Object.fromEntries(
        past.map((p) => [p.year, plan.pastEntries[String(p.year)]?.confirmed ? "confirmed" : confirmedPast(p.year) !== plan.pastEntries ? "confirmable" : "none"])
    )
    const applyConfirm = async () => {
        if (!confirmTarget) return
        const pastEntries = confirmTarget.release ? unconfirmPastYear(plan.pastEntries, confirmTarget.year) : confirmedPast(confirmTarget.year)
        if (await persist({ plan: { ...plan, pastEntries } })) setConfirmTarget(null)
    }

    const downloadCsv = () => {
        if (!sim) return
        // Excel で文字化けしないよう BOM を付ける
        const blob = new Blob(["﻿" + lifePlanCsv(sim, plan.children.map((c) => c.name))], { type: "text/csv;charset=utf-8" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `life-plan-${currentYear}.csv`
        a.click()
        URL.revokeObjectURL(url)
    }

    const panelHidden = (p: MobilePanel) => panel !== p && "max-md:hidden"
    const inputHidden = (t: InputTab) => cn(panelHidden("input"), inputTab !== t && "max-md:hidden")
    const sortedEvents = React.useMemo(() => [...plan.events].sort((a, b) => a.age - b.age), [plan.events])
    const actualMonths = actuals.months < 12 && actuals.months > 0 ? `（${actuals.months}か月分を年額に換算）` : ""
    const childDefaultName = `子${plan.children.length + 1}`
    const housingCategoryNames = actuals.expenseByCategory.filter((c) => c.id != null && housingIds.includes(c.id)).map((c) => c.name)

    return (
        <div className="flex flex-col gap-4 px-1 py-2 md:px-2 md:py-4">
            {sim && currentAge != null ? (
                <div className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4">
                    <Kpi
                        label={retirementAge != null ? `退職時（${retirementAge}歳）の資産` : "退職時の資産"}
                        value={sim.atRetirement ? formatManYen(sim.atRetirement.balance) : "—"}
                        sub={sim.atRetirement ? `${sim.atRetirement.year}年度末` : retirementAge == null ? "退職年齢が未設定です" : "試算の範囲外です"}
                        warn={(sim.atRetirement?.balance ?? 0) < 0}
                    />
                    <Kpi label="資産のピーク" value={sim.peak ? formatManYen(sim.peak.balance) : "—"} sub={sim.peak ? `${sim.peak.age}歳（${sim.peak.year}年）` : undefined} />
                    {sim.depletion ? (
                        <Kpi label="資産が尽きる年齢" value={`${sim.depletion.age}歳`} sub={`${sim.depletion.year}年に残高がマイナス`} warn />
                    ) : (
                        <Kpi label={`${plan.endAge}歳時点の資産`} value={sim.last ? formatManYen(sim.last.balance) : "—"} sub={sim.last ? "最後まで尽きません" : undefined} />
                    )}
                    <Kpi
                        label="前提"
                        value={<span className="flex flex-wrap gap-x-3"><span>利回り {plan.returnRate}%</span><span>物価 {plan.inflationRate}%</span></span>}
                        sub={`${currentAge}歳〜${plan.endAge}歳`}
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

            <div className="flex h-9 w-full rounded-lg bg-muted p-[3px] text-xs md:hidden" role="group" aria-label="表示の切り替え">
                {MOBILE_PANELS.map((p) => (
                    <button
                        key={p.value}
                        type="button"
                        aria-pressed={panel === p.value}
                        onClick={() => setPanel(p.value)}
                        className={cn("flex-1 rounded-md px-1 font-medium", panel === p.value ? "bg-background text-foreground shadow-sm dark:bg-input/30" : "text-foreground/60")}
                    >
                        {p.label}
                    </button>
                ))}
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
                {sim ? (
                    <SectionCard title="生涯の収支と資産残高" description="上の線は年度末（3月末）の資産、下の棒は年度ごとの収入と支出。薄い棒は実績、● はイベントのある年です" className={cn(panelHidden("table"))}>
                        {chartData.length > 0 ? (
                            <div>
                                <div className="flex">
                                <div className="flex w-[52px] shrink-0 flex-col" aria-hidden="true">
                                    <div className="h-40 md:h-52">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <ComposedChart data={chartData} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                                                <XAxis dataKey="age" hide />
                                                <YAxis tickFormatter={axisLabel} tick={{ fontSize: 11 }} width={52} />
                                                <Line dataKey="資産残高" isAnimationActive={false} stroke="none" dot={false} />
                                                <ReferenceLine y={0} stroke="none" />
                                            </ComposedChart>
                                        </ResponsiveContainer>
                                    </div>
                                    <div className="h-32 md:h-40">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <ComposedChart data={chartData} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                                                <XAxis dataKey="age" tick={false} axisLine={false} tickLine={false} />
                                                <YAxis tickFormatter={axisLabel} tick={{ fontSize: 11 }} width={52} />
                                                <Bar dataKey="収入" isAnimationActive={false} fill="none" />
                                                <Bar dataKey="支出" isAnimationActive={false} fill="none" />
                                                <ReferenceLine y={0} stroke="none" />
                                            </ComposedChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                                <div className="min-w-0 flex-1 overflow-x-auto md:overflow-visible">
                                <div className="flex flex-col max-md:w-[var(--chart-w)]" style={{ "--chart-w": chartScrollWidth } as React.CSSProperties}>
                                <div className="h-40 md:h-52">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <ComposedChart data={chartData} syncId="life-plan-chart" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                                            <CartesianGrid vertical={false} strokeOpacity={0.3} />
                                            <XAxis dataKey="age" hide />
                                            <YAxis hide />
                                            <Tooltip cursor={{ stroke: "currentColor", strokeOpacity: 0.3 }} content={() => null} />
                                            {retirementAge != null && (
                                                <ReferenceLine x={retirementAge} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 3" label={{ value: "退職", fontSize: 10, position: "insideTopRight" }} />
                                            )}
                                            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.4} />
                                            <Line dataKey="資産残高" type="monotone" isAnimationActive={false} stroke={BALANCE_COLOR} strokeWidth={2.2} dot={false} />
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                                <div className="h-32 md:h-40">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <ComposedChart data={chartData} syncId="life-plan-chart" margin={{ top: 4, right: 8, left: 0, bottom: 0 }} barCategoryGap="12%" barGap={1}>
                                            <CartesianGrid vertical={false} strokeOpacity={0.3} />
                                            <XAxis dataKey="age" tick={{ fontSize: 11 }} tickFormatter={(v: number) => `${v}歳`} interval="preserveStartEnd" minTickGap={16} />
                                            <YAxis hide />
                                            <Tooltip
                                                cursor={{ fill: "currentColor", fillOpacity: 0.08 }}
                                                content={({ active, payload }) => <ChartTooltip active={active} payload={payload as { payload: LifePlanChartPoint }[] | undefined} />}
                                            />
                                            {retirementAge != null && <ReferenceLine x={retirementAge} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 3" />}
                                            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.4} />
                                            <Bar dataKey="収入" isAnimationActive={false} fill={INCOME_COLOR} fillOpacity={0.85}>
                                                {chartData.map((p) => (
                                                    <Cell key={p.age} fillOpacity={p.actual ? ACTUAL_BAR_OPACITY : 0.85} />
                                                ))}
                                            </Bar>
                                            <Bar dataKey="支出" isAnimationActive={false} fill={EXPENSE_COLOR} fillOpacity={0.85}>
                                                {chartData.map((p) => (
                                                    <Cell key={p.age} fillOpacity={p.actual ? ACTUAL_BAR_OPACITY : 0.85} />
                                                ))}
                                            </Bar>
                                            {chartData
                                                .filter((p) => p.events.length > 0)
                                                .map((p) => (
                                                    <ReferenceDot key={p.age} x={p.age} y={0} r={3} fill={BALANCE_COLOR} stroke="none" />
                                                ))}
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                                </div>
                                </div>
                                </div>
                                <div className="mt-1 flex justify-center gap-4 text-xs">
                                    <span style={{ color: INCOME_COLOR }}>■ 収入</span>
                                    <span style={{ color: EXPENSE_COLOR }}>■ 支出</span>
                                    <span style={{ color: BALANCE_COLOR }}>● 資産残高</span>
                                    {chartData.some((p) => p.actual) && <span className="text-muted-foreground">薄い色＝実績</span>}
                                </div>
                            </div>
                        ) : (
                            <p className="py-6 text-center text-sm text-muted-foreground">何歳まで見るかが今の年齢より前です。前提を直してください</p>
                        )}
                    </SectionCard>
                ) : (
                    <div className="max-lg:hidden" />
                )}
                <ActualCard
                    className={cn(panelHidden("actual"))}
                    actuals={actuals}
                    actualSplit={actualSplit}
                    housingCategoryNames={housingCategoryNames}
                    sim={sim}
                    currentYear={currentYear}
                    actualMonths={actualMonths}
                />
            </div>

            {sim && <CashflowTable sim={sim} past={birthYear != null ? past : []} onEditPast={editPast} pastStates={pastStates} onConfirmPast={(year, release) => setConfirmTarget({ year, release })} childNames={plan.children.map((c) => c.name)} retirementAge={retirementAge} className={cn(panelHidden("table"))} onEditLine={editLine} onEditCell={editCell} overrides={plan.cellOverrides} onDownload={downloadCsv} />}

            <div className={cn("flex gap-1.5 overflow-x-auto pb-0.5 text-xs md:hidden", panelHidden("input"))} role="group" aria-label="入力する項目">
                {INPUT_TABS.map((t) => (
                    <button
                        key={t.value}
                        type="button"
                        aria-pressed={inputTab === t.value}
                        onClick={() => setInputTab(t.value)}
                        className={cn("shrink-0 rounded-full border px-3 py-1", inputTab === t.value ? "border-foreground bg-foreground text-background" : "bg-background")}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 lg:items-start">
                <SectionCard title="収入" description="手取りの年額。給与は昇給率で毎年増えます" className={inputHidden("incomes")} action={<AddButton label="収入" onClick={() => setIncomeTarget(null)} />}>
                    <InputTable
                        head={["項目", "年額", "期間", "昇給率"]}
                        empty="給与（手取り）・再雇用・年金などを、年額と年齢の範囲で入れます"
                        rows={plan.incomes.map((s) => ({
                            key: s.id,
                            label: s.name,
                            onEdit: () => setIncomeTarget(s),
                            cells: [s.name, s.amount == null ? "実績から" : formatManYen(s.amount), `${s.fromAge}〜${s.toAge}歳`, `${s.growthRate}%`],
                        }))}
                    />
                    {actuals.annualIncome != null && (
                        <p className="mt-2 text-[11px] text-muted-foreground">
                            直近12か月の家計簿の収入: 年 {formatManYen(actuals.annualIncome)}
                            {actualMonths}
                        </p>
                    )}
                </SectionCard>

                <SectionCard
                    title="生活費・その他の支出"
                    description="物価連動の項目は物価上昇率で毎年増えます"
                    className={inputHidden("expenses")}
                    action={<AddButton label="支出" onClick={() => setExpenseTarget(null)} />}
                >
                    <InputTable
                        head={["項目", "年額", "期間", "上昇"]}
                        empty="基本生活費・保険・車などを入れます。生活費は家計簿の実績をそのまま使えます"
                        rows={plan.expenses.map((s) => ({
                            key: s.id,
                            label: s.name,
                            onEdit: () => setExpenseTarget(s),
                            cells: [
                                <>
                                    {s.name}
                                    {s.amount == null && <Chip tone="actual">実績</Chip>}
                                </>,
                                s.amount == null ? (actualSplit.living != null ? formatManYen(actualSplit.living) : "実績なし") : formatManYen(s.amount),
                                `${s.fromAge}〜${s.toAge}歳`,
                                s.inflate ? "物価" : "なし",
                            ],
                        }))}
                    />
                </SectionCard>

                <SectionCard
                    title="住まい"
                    className={cn("scroll-mt-4", inputHidden("housing"))}
                    action={<AddButton label="住まい" onClick={() => setHousingTarget(null)} />}
                >
                    <div id="life-plan-housing" />
                    <InputTable
                        head={["期間", "内容", "年額"]}
                        empty="今の家賃と住む期間、家を買う予定があれば価格・頭金・ローンを入れます"
                        rows={plan.housing.map((h) => ({
                            key: h.id,
                            label: h.kind === "rent" ? "賃貸" : "購入",
                            onEdit: () => setHousingTarget(h),
                            cells:
                                h.kind === "rent"
                                    ? [
                                          <>
                                              {h.fromAge}〜{h.toAge}歳<Sub>賃貸</Sub>
                                          </>,
                                          `家賃 月${formatManYen(h.monthlyRent)}`,
                                          formatManYen(h.monthlyRent * 12),
                                      ]
                                    : [
                                          <>
                                              {h.fromAge}歳〜<Sub>購入</Sub>
                                          </>,
                                          <>
                                              {formatManYen(h.price)}
                                              <Sub>頭金{formatManYen(h.downPayment)}</Sub>
                                              <Sub>{h.loanYears > 0 ? `${h.loanYears}年 金利${h.loanRate}%` : "ローンなし"}</Sub>
                                              <Sub>諸費用{h.costRate}%</Sub>
                                          </>,
                                          <>
                                              {h.loanYears > 0 ? `返済${formatManYen(annualLoanPayment(h.price - h.downPayment, h.loanRate, h.loanYears))}` : "—"}
                                              {h.upkeep > 0 && <Sub>＋維持費{formatManYen(h.upkeep)}</Sub>}
                                          </>,
                                      ],
                        }))}
                    />
                    {actualSplit.housing != null && (
                        <p className="mt-2 text-[11px] text-muted-foreground">
                            直近12か月の家計簿の住居費: 年 {formatManYen(actualSplit.housing)}
                            {housingCategoryNames.length > 0 ? `（${housingCategoryNames.join("、")}）` : "（名前に「住」を含むカテゴリが見つかりません）"}
                        </p>
                    )}
                </SectionCard>

                <SectionCard
                    title="子ども"
                    description="生年と進路から、年齢ごとの生活費・教育費を自動で入れます"
                    className={inputHidden("children")}
                    action={<AddButton label="子ども" onClick={() => setChildTarget(null)} />}
                >
                    <InputTable
                        head={["名前", "生年", "進路"]}
                        empty="子ども（予定を含む）の生年と進路を入れると、0〜21歳の費用が毎年の支出に入ります"
                        rows={plan.children.map((c) => {
                            const age = currentYear - c.birthYear
                            return {
                                key: c.id,
                                label: c.name,
                                onEdit: () => setChildTarget(c),
                                cells: [
                                    <>
                                        {c.name}
                                        {Object.keys(c.overrides).length > 0 && <Chip>金額を調整</Chip>}
                                        <Sub>{age >= 0 ? `いま${age}歳` : `${c.birthYear}年生まれ予定`}</Sub>
                                    </>,
                                    `${c.birthYear}年`,
                                    describeCourses(c.courses),
                                ],
                            }
                        })}
                    />
                </SectionCard>

                <SectionCard
                    title="ライフイベント"
                    description="その年だけの出入り（住宅の購入は「住まい」へ）"
                    className={inputHidden("events")}
                    action={<AddButton label="ライフイベント" onClick={() => setEventTarget(null)} />}
                >
                    <InputTable
                        head={["項目", "年齢", "金額"]}
                        empty="車の買い替え・退職金・旅行など、その年だけの出入りを入れます"
                        rows={sortedEvents.map((e) => ({
                            key: e.id,
                            label: e.name,
                            onEdit: () => setEventTarget(e),
                            cells: [
                                e.name,
                                <>
                                    {e.age}歳{birthYear != null && <Sub>{birthYear + e.age}年</Sub>}
                                </>,
                                <span key="a" className={cn(e.amount > 0 && "text-emerald-700 dark:text-emerald-400")}>
                                    {e.amount > 0 ? "+" : ""}
                                    {formatManYen(e.amount)}
                                </span>,
                            ],
                        }))}
                    />
                </SectionCard>

                <SectionCard
                    title="前提"
                    className={inputHidden("premise")}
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
                </SectionCard>
            </div>

            <PastCellDialog target={pastTarget} onClose={() => setPastTarget(null)} onSave={savePast} />
            <PastConfirmDialog target={confirmTarget} onClose={() => setConfirmTarget(null)} onConfirm={applyConfirm} />
            <CellDialog target={cellTarget} onClose={() => setCellTarget(null)} onSave={saveCell} />

            <PremiseDialog
                open={premiseOpen}
                onOpenChange={setPremiseOpen}
                initial={premise}
                onSave={savePremise}
            />
            <IncomeDialog
                target={incomeTarget}
                onClose={() => setIncomeTarget(undefined)}
                defaultFromAge={currentAge ?? 0}
                defaultToAge={retirementAge != null ? Math.max(retirementAge - 1, currentAge ?? 0) : plan.endAge}
                actualAnnual={actuals.annualIncome}
                onSave={(s) => upsert("incomes", s)}
                onDelete={(id) => remove("incomes", id)}
            />
            <ExpenseDialog
                target={expenseTarget}
                onClose={() => setExpenseTarget(undefined)}
                defaultFromAge={currentAge ?? 0}
                defaultToAge={plan.endAge}
                actualLiving={actualSplit.living}
                onSave={(s) => upsert("expenses", s)}
                onDelete={(id) => remove("expenses", id)}
            />
            <HousingDialog
                target={housingTarget}
                onClose={() => setHousingTarget(undefined)}
                defaultFromAge={currentAge ?? 0}
                endAge={plan.endAge}
                birthYear={birthYear}
                onSave={(h) => upsert("housing", h)}
                onDelete={(id) => remove("housing", id)}
            />
            <ChildDialog
                target={childTarget}
                onClose={() => setChildTarget(undefined)}
                defaultName={childDefaultName}
                currentYear={currentYear}
                onSave={(c) => upsert("children", c)}
                onDelete={(id) => remove("children", id)}
            />
            <EventDialog
                target={eventTarget}
                onClose={() => setEventTarget(undefined)}
                defaultAge={currentAge ?? 0}
                birthYear={birthYear}
                onSave={(e) => upsert("events", e)}
                onDelete={(id) => remove("events", id)}
            />
        </div>
    )
}

/** 現状（実績）: いまの資産・負債と、家計簿の実績を計画の1年目と並べる */
function ActualCard({
    actuals,
    actualSplit,
    housingCategoryNames,
    sim,
    currentYear,
    actualMonths,
    className,
}: {
    actuals: LifePlanActuals
    actualSplit: { housing: number | null; living: number | null }
    housingCategoryNames: string[]
    sim: LifePlanSimulation | null
    currentYear: number
    actualMonths: string
    className?: string
}) {
    const b = actuals.balance
    const first = sim ? firstYearBreakdown(sim) : null
    const actualSaving = actuals.annualIncome != null && actuals.annualExpense != null ? actuals.annualIncome - actuals.annualExpense : null
    const compare: { label: string; actual: number | null; planned: number | null }[] = [
        ...(actuals.annualSalary != null
            ? [
                  { label: "給与（賞与込み）", actual: actuals.annualSalary, planned: first?.income ?? null },
                  { label: "その他収入", actual: (actuals.annualIncome ?? 0) - actuals.annualSalary, planned: first?.otherIncome ?? null },
              ]
            : [{ label: "収入", actual: actuals.annualIncome, planned: (first?.income ?? 0) + (first?.otherIncome ?? 0) }]),
        { label: "生活費・その他（子ども含む）", actual: actualSplit.living, planned: first?.living ?? null },
        { label: "住居費", actual: actualSplit.housing, planned: first?.housing ?? null },
        { label: "年間の貯蓄額", actual: actualSaving, planned: first ? first.income - first.living - first.housing : null },
    ]
    const tile = (label: string, value: number, sub: React.ReactNode, negative = false) => (
        <div className="min-w-0 rounded-md bg-muted/50 px-2.5 py-2">
            <div className="text-[11px] text-muted-foreground">{label}</div>
            <div className={cn("font-bold tabular-nums", negative && value !== 0 && "text-destructive")}>{negative && value !== 0 ? `−${formatManYen(value)}` : formatManYen(value)}</div>
            <div className="flex flex-wrap gap-x-2 text-[10.5px] text-muted-foreground">{sub}</div>
        </div>
    )
    return (
        <SectionCard
            title="現状（実績）"
            className={className}
        >
            {b ? (
                <div className="grid grid-cols-2 gap-2">
                    {tile("金融資産（投資）", b.investment, "投資資産の評価額")}
                    {tile("現金・預金", b.cash, <><span>生活資金{formatManYen(b.living)}</span><span>貯蓄{formatManYen(b.savings)}</span><span>防衛費{formatManYen(b.emergency)}</span></>)}
                    {tile("負債", b.liabilities, <><span>カード{formatManYen(b.creditCard)}</span><span>借入{formatManYen(b.debt)}</span></>, true)}
                    {tile("年間の貯蓄額（実績）", actualSaving ?? 0, actualSaving != null ? "収入−支出（家計簿）" : "家計簿の取引がありません")}
                    <div className="col-span-2 rounded-md bg-primary/10 px-2.5 py-2">
                        <div className="text-[11px] text-muted-foreground">純資産（試算の起点）</div>
                        <div className="text-lg font-bold tabular-nums">{formatManYen(b.netWorth)}</div>
                        <div className="text-[10.5px] text-muted-foreground">金融資産＋現金・預金−負債</div>
                    </div>
                </div>
            ) : (
                <p className="text-xs text-muted-foreground">資産・口座の記録がまだありません。試算は資産0円から始まります</p>
            )}
            <table className="mt-3 w-full text-xs tabular-nums">
                <thead>
                    <tr className="text-muted-foreground">
                        <th className="py-1 text-left font-normal">年額</th>
                        <th className="py-1 text-right font-normal">実績</th>
                        <th className="py-1 text-right font-normal">計画（{currentYear}年度）</th>
                        <th className="py-1 text-right font-normal">差</th>
                    </tr>
                </thead>
                <tbody>
                    {compare.map((c) => (
                        <tr key={c.label} className="border-t">
                            <td className="py-1.5">{c.label}</td>
                            <td className="py-1.5 text-right">{c.actual != null ? manShort(c.actual) : "—"}</td>
                            <td className="py-1.5 text-right">{c.planned != null ? manShort(c.planned) : "—"}</td>
                            <td className="py-1.5 text-right">{c.actual != null && c.planned != null ? diffMan(c.planned - c.actual) : "—"}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
                差は計画−実績です{" "}
                <HelpTip>
                住居費は家計簿の{housingCategoryNames.length > 0 ? `「${housingCategoryNames.join("」「")}」` : "名前に「住」を含むカテゴリ（該当なし）"}
                を数え、生活費は特別な支出・住居費を除いた通常の支出です（キャッシュフロー表の実績列の支出は、特別な支出を含みます）{actualMonths}
                </HelpTip>
            </p>
        </SectionCard>
    )
}

/** キャッシュフロー表（行＝項目・列＝年）。左端の項目名は横スクロールしても残る */
function CashflowTable({
    sim,
    past,
    childNames,
    retirementAge,
    className,
    onEditLine,
    onEditCell,
    onEditPast,
    pastStates,
    onConfirmPast,
    overrides,
    onDownload,
}: {
    sim: LifePlanSimulation
    /** 今年度より前の年度末（3月末）の実績（古い順）。灰色の列で並べる */
    past: LifePlanActualPoint[]
    childNames: string[]
    retirementAge: number | null
    className?: string
    onEditLine: (key: string) => void
    /** セルを押したとき（項目キー・項目名・行の位置） */
    onEditCell: (key: string, label: string, rowIndex: number) => void
    /** 過去の実績の列を押したとき（年度） */
    onEditPast: (year: number, field: PastField, label: string) => void
    /** 実績の年度ごとの確定の状態 */
    pastStates: Record<number, PastYearState>
    onConfirmPast: (year: number, release: boolean) => void
    /** 手入力したセル（項目キー → 年度 → 円） */
    overrides: LifePlanData["cellOverrides"]
    onDownload: () => void
}) {
    const { rows, lines } = sim
    const [openBlocks, setOpenBlocks] = React.useState<Record<string, boolean>>({ investment: true, net: true })
    // スマホでは項目名の列を狭く固定して折り返す（長い項目名に列が引き伸ばされて、年の列が見えなくなるのを防ぐ）
    const stick = "sticky left-0 z-10 border-r bg-card text-left max-md:w-24 max-md:min-w-24 max-md:max-w-24 max-md:whitespace-normal max-md:break-words"
    const pastClass = "bg-muted/50 text-muted-foreground"
    /** 過去の実績の列（灰色）。値が無い行は空欄 */
    const pastCells = (rowLabel: string, render?: (p: LifePlanActualPoint) => number | null, fieldOrFn?: PastField | ((p: LifePlanActualPoint) => PastField | undefined)) =>
        past.map((p) => {
            const v = render ? render(p) : null
            const field = typeof fieldOrFn === "function" ? fieldOrFn(p) : fieldOrFn
            const manual = field != null && (field.kind === "line" ? p.lines[field.key] != null : p.manual.includes(field.key))
            return (
                <td key={`past-${p.year}`} className={cn("p-0 text-right", pastClass, v != null && v < 0 && "text-destructive")}>
                    {field ? (
                        <button
                            type="button"
                            className={cn("w-full px-2 py-1 text-right hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", manual && "font-semibold text-orange-700 underline decoration-dotted underline-offset-2 dark:text-orange-400")}
                            aria-label={`${rowLabel} ${p.year}年度の実績を入力${manual ? "（手入力済み）" : ""}`}
                            onClick={() => onEditPast(p.year, field, rowLabel)}
                        >
                            {v == null ? "" : manCell(v)}
                        </button>
                    ) : (
                        <span className="block px-2 py-1">{v == null ? "" : manCell(v)}</span>
                    )}
                </td>
            )
        })
    const colSpan = rows.length + past.length
    const startBalance = sim.start.investment + sim.start.cash - sim.start.loan
    const prev = (i: number, key: "investment" | "cash" | "loan" | "balance"): number => {
        if (i > 0) return rows[i - 1][key]
        return key === "balance" ? startBalance : sim.start[key]
    }
    /** ブロック見出し（押すと開閉）と、その行（閉じていれば出さない） */
    const block = (id: string, label: string, body: React.ReactNode) => (
        <>
            <tr className="bg-muted/40">
                <th scope="rowgroup" className={cn(stick, "bg-muted px-2 py-1 font-semibold")}>
                    <button type="button" className="flex w-full items-center gap-1 text-left" aria-expanded={openBlocks[id] === true} onClick={() => setOpenBlocks((o) => ({ ...o, [id]: !o[id] }))}>
                        <span aria-hidden>{openBlocks[id] ? "▾" : "▸"}</span>
                        {label}
                    </button>
                </th>
                <td colSpan={colSpan} />
            </tr>
            {openBlocks[id] && body}
        </>
    )
    const flowRow = (label: string, value: (r: (typeof rows)[number], i: number) => number, opts: { past?: (p: LifePlanActualPoint) => number | null; pastKey?: PastEntryKey; /** 期初の行。手入力はいちばん古い実績列だけ */ startKey?: { key: PastEntryKey; label: string }; tone?: "plain" | "total"; fill?: string; blankFuture?: boolean; cellKey?: FlowOverrideKey } = {}) => (
        <tr className={cn(opts.tone === "total" && "font-semibold", opts.fill)}>
            <th scope="row" className={cn(stick, "px-2 py-1 font-normal", opts.tone === "total" && "font-semibold")}>
                {label}
            </th>
            {opts.startKey
                ? pastCells(opts.startKey.label, opts.past, (p) => (p.year === past[0].year ? { kind: "entry", key: opts.startKey!.key } : undefined))
                : pastCells(label, opts.past, opts.pastKey ? { kind: "entry", key: opts.pastKey } : undefined)}
            {rows.map((r, i) => {
                if (opts.blankFuture) return <td key={r.age} className={cn("px-2 py-1", colClass(r.age, i))} />
                const v = value(r, i)
                const cellKey = opts.cellKey
                const manual = cellKey != null && overrides[cellKey]?.[String(r.year)] != null
                return (
                    <td key={r.age} className={cn(cellKey ? "p-0" : "px-2 py-1", "text-right", v < 0 && "text-destructive", Math.round(v / 10_000) === 0 && "text-muted-foreground/50", colClass(r.age, i))}>
                        {cellKey ? (
                            <button
                                type="button"
                                className={cn("w-full px-2 py-1 text-right hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", manual && "font-semibold text-orange-700 underline decoration-dotted underline-offset-2 dark:text-orange-400")}
                                aria-label={`${label} ${r.year}年度の金額を入力${manual ? "（手入力済み）" : ""}`}
                                onClick={() => onEditCell(cellKey, label, i)}
                            >
                                {manCell(v)}
                            </button>
                        ) : (
                            manCell(v)
                        )}
                    </td>
                )
            })}
        </tr>
    )
    const colClass = (age: number, i: number) => cn(i === 0 && "bg-amber-50 dark:bg-amber-950/30", retirementAge === age && "border-l-2 border-l-muted-foreground/40")
    // 収入の行は、給与（先頭の収入項目）に過去の実績を並べて1行にする。収入項目が無いときは過去列だけの「給与」行を出す（#1830）
    const salaryLineKey = lines.find((l) => l.group === "income" && l.key.startsWith("income:"))?.key
    const forecastClass = "bg-sky-50 dark:bg-sky-950/40"
    const editable = (key: string) => key !== "eventIncome" && key !== "eventExpense"
    const cellEditable = editable
    const lineRow = (line: (typeof lines)[number]) => (
        <tr key={line.key}>
            <th scope="row" className={cn(stick, "px-2 py-1 font-normal")}>
                {editable(line.key) ? (
                    <button type="button" className="flex w-full items-baseline justify-between gap-2 text-left underline-offset-2 hover:underline max-md:flex-col max-md:items-start max-md:gap-0" onClick={() => onEditLine(line.key)}>
                        <span className="max-w-[9rem] truncate max-md:max-w-none max-md:whitespace-normal max-md:break-words">{line.label}</span>
                        {line.note && <span className="shrink-0 text-[10px] text-muted-foreground">{line.note}</span>}
                    </button>
                ) : (
                    line.label
                )}
            </th>
            {line.key === "eventIncome"
                ? pastCells(line.label, (p) => p.otherIncome, { kind: "entry", key: "otherIncome" })
                : line.key === salaryLineKey
                  ? pastCells(line.label, (p) => p.salary, { kind: "entry", key: "salary" })
                  : line.group === "expense"
                  ? pastCells(line.label, (p) => p.lines[line.key] ?? p.autoLines[line.key] ?? null, { kind: "line", key: line.key })
                  : pastCells(line.label)}
            {rows.map((r, i) => {
                const v = r.values[line.key] ?? 0
                const manual = overrides[line.key]?.[String(r.year)] != null
                return (
                    <td key={r.age} className={cn("p-0 text-right", Math.round(v / 10_000) === 0 && "text-muted-foreground/50", colClass(r.age, i), line.group === "income" && forecastClass)}>
                        {cellEditable(line.key) ? (
                            <button
                                type="button"
                                className={cn("w-full px-2 py-1 text-right hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", manual && "font-semibold text-orange-700 underline decoration-dotted underline-offset-2 dark:text-orange-400")}
                                aria-label={`${line.label} ${r.year}年度の金額を入力${manual ? "（手入力済み）" : ""}`}
                                onClick={() => onEditCell(line.key, line.label, i)}
                            >
                                {manCell(v)}
                            </button>
                        ) : (
                            <span className="block px-2 py-1">{manCell(v)}</span>
                        )}
                    </td>
                )
            })}
        </tr>
    )
    const totalRow = (label: string, value: (r: (typeof rows)[number]) => number, tone: "sum" | "balance" | "plain" = "sum", pastValue?: (p: LifePlanActualPoint) => number | null, pastKey?: PastEntryKey) => (
        <tr className={cn(tone === "sum" && "font-semibold", tone === "balance" && "bg-indigo-50 font-bold dark:bg-indigo-950/60")}>
            <th scope="row" className={cn(stick, "px-2 py-1", tone === "balance" && "bg-indigo-50 dark:bg-indigo-950", tone === "plain" && "font-normal")}>
                {label}
            </th>
            {/* 収入計・支出計は入力した項目の合計。手入力の値が残っている年度だけ押せて、消して合計へ戻せる（#1834） */}
            {pastCells(label, pastValue, pastKey ? (p) => (p.manual.includes(pastKey) ? { kind: "entry", key: pastKey } : undefined) : undefined)}
            {rows.map((r, i) => {
                const v = value(r)
                return (
                    <td key={r.age} className={cn("px-2 py-1 text-right", v < 0 && "text-destructive", colClass(r.age, i))}>
                        {manCell(v)}
                    </td>
                )
            })}
        </tr>
    )
    /** 収入計・支出計の直下に、家計簿の値と差額（入力した合計−家計簿）を参考として出す。未来の列は空欄 */
    const ledgerRefRow = (label: string, ledger: (p: LifePlanActualPoint) => number | null, total: (p: LifePlanActualPoint) => number | null) =>
        // どの年度にも家計簿の値が無いとき（2024・2025年度のみなど）は行ごと出さない（#1848）
        past.every((p) => ledger(p) == null) ? null : (
        <tr className="text-[11px] text-muted-foreground">
            <th scope="row" className={cn(stick, "bg-blue-50 px-2 py-0.5 font-normal dark:bg-blue-950/40")}>
                └ {label}の差額
            </th>
            {past.map((p) => {
                const l = ledger(p)
                const t = total(p)
                const diff = l != null && t != null ? Math.round(t / 10_000) - Math.round(l / 10_000) : null
                return (
                    <td key={`past-${p.year}`} className={cn("bg-blue-50 px-2 py-0.5 text-right dark:bg-blue-950/40")}>
                        {l == null ? "" : manCell(l)}
                        {diff != null && (diff === 0 ? <span className="ml-1 text-emerald-600 dark:text-emerald-400">✓一致</span> : <span className="ml-1 text-destructive">差 {diff > 0 ? "+" : "−"}{Math.abs(diff).toLocaleString()}</span>)}
                    </td>
                )
            })}
            {rows.map((r, i) => (
                <td key={r.age} className={cn("bg-blue-50 dark:bg-blue-950/40", colClass(r.age, i))} />
            ))}
        </tr>
    )
    const section = (label: string) => (
        <tr className="bg-muted/40">
            <th scope="rowgroup" className={cn(stick, "bg-muted px-2 py-1 font-semibold")}>
                {label}
            </th>
            <td colSpan={colSpan} />
        </tr>
    )
    return (
        <SectionCard
            title="キャッシュフロー表"
            description="単位は万円、年度は4月〜翌3月です。項目名を押すと項目を、数値を押すとその年度だけの金額を変えられます（手入力はオレンジ色）。灰色の「実績」の列は家計簿と資産の記録から自動で入ります（支出は特別な支出を含みます）。年度の「確定」を押すと、表示中の値を固定します。"
            className={className}
            action={
                <Button variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs max-md:hidden" onClick={onDownload}>
                    <Download className="size-3.5" />
                    CSV
                </Button>
            }
        >
            {rows.length === 0 ? (
                <p className="text-xs text-muted-foreground">試算する年がありません</p>
            ) : (
                <div className="isolate overflow-x-auto rounded-md border">
                    <table className="border-separate border-spacing-0 whitespace-nowrap text-xs tabular-nums [&_td]:border-b [&_th]:border-b">
                        <thead className="text-muted-foreground">
                            <tr>
                                <th scope="col" className={cn(stick, "bg-muted px-2 py-1 font-normal")}>
                                    年度（4月〜3月）
                                </th>
                                {past.map((p) => (
                                    <th key={`past-${p.year}`} scope="col" className={cn("px-2 py-1 text-right font-normal", pastClass)}>
                                        {p.year}年度
                                        <span className="ml-1 text-[10px]">{pastStates[p.year] === "confirmed" ? "確定済み" : "実績"}</span>
                                        {pastStates[p.year] !== "none" && (
                                            <Button
                                                variant={pastStates[p.year] === "confirmed" ? "ghost" : "outline"}
                                                size="sm"
                                                className="mt-0.5 ml-auto flex h-6 px-2 text-[11px]"
                                                aria-label={`${p.year}年度の実績の${pastStates[p.year] === "confirmed" ? "確定を解除" : "値を確定"}`}
                                                onClick={() => onConfirmPast(p.year, pastStates[p.year] === "confirmed")}
                                            >
                                                {pastStates[p.year] === "confirmed" ? "解除" : "確定"}
                                            </Button>
                                        )}
                                    </th>
                                ))}
                                {rows.map((r, i) => (
                                    <th key={r.age} scope="col" className={cn("bg-muted/30 px-2 py-1 text-right font-normal", colClass(r.age, i))}>
                                        {r.year}年度
                                    </th>
                                ))}
                            </tr>
                            <tr>
                                <th scope="row" className={cn(stick, "px-2 py-1 font-normal")}>
                                    本人
                                </th>
                                {past.map((p) => (
                                    <td key={`past-${p.year}`} className={cn("px-2 py-1 text-right", pastClass)}>
                                        {p.year - sim.rows[0].year + sim.rows[0].age}歳
                                    </td>
                                ))}
                                {rows.map((r, i) => (
                                    <td key={r.age} className={cn("px-2 py-1 text-right", colClass(r.age, i))}>
                                        {r.age}歳
                                    </td>
                                ))}
                            </tr>
                            {childNames.map((name, ci) => (
                                <tr key={`${name}-${ci}`}>
                                    <th scope="row" className={cn(stick, "px-2 py-1 font-normal")}>
                                        {name}
                                    </th>
                                    {pastCells(name)}
                                    {rows.map((r, i) => {
                                        const age = r.childAges[ci]
                                        return (
                                            <td key={r.age} className={cn("px-2 py-1 text-right", colClass(r.age, i))}>
                                                {age != null && age <= 22 ? `${age}歳` : ""}
                                            </td>
                                        )
                                    })}
                                </tr>
                            ))}
                            <tr>
                                <th scope="row" className={cn(stick, "px-2 py-1 font-normal")}>
                                    イベント
                                </th>
                                {pastCells("イベント")}
                                {rows.map((r, i) => (
                                    <td key={r.age} className={cn("px-2 py-1 text-right text-[11px] text-violet-700 dark:text-violet-300", colClass(r.age, i))}>
                                        {r.events.map((event, i) => <span key={i} className="block">{event}</span>)}
                                    </td>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {section("収入")}
                            {past.length > 0 && salaryLineKey == null && flowRow("給与", () => 0, { past: (p) => p.salary, pastKey: "salary", blankFuture: true })}
                            {lines.filter((l) => l.group === "income").map(lineRow)}
                            {totalRow("収入計", (r) => r.income, "sum", (p) => p.income, "income")}
                            {ledgerRefRow("家計簿の収入", (p) => p.ledgerIncome, (p) => p.income)}
                            {section("支出")}
                            {lines.filter((l) => l.group === "expense").map(lineRow)}
                            {totalRow("支出計", (r) => r.expense, "sum", (p) => p.expense, "expense")}
                            {ledgerRefRow("家計簿の支出", (p) => p.ledgerExpense, (p) => p.expense)}
                            {totalRow("年間収支", (r) => r.income - r.expense, "sum", (p) => (p.income != null && p.expense != null ? p.income - p.expense : null))}
                            {block(
                                "loan",
                                "借入金",
                                <>
                                    {flowRow("期初残高", (_r, i) => prev(i, "loan"), { past: (p) => p.loanStart, startKey: { key: "loanStart", label: "借入の期初残高" } })}
                                    {flowRow("借入", (r) => r.borrowed, { past: (p) => p.borrowed, pastKey: "borrowed", cellKey: "flow:borrowed" })}
                                    {flowRow("返済（元本）", (r) => r.repaid, { past: (p) => p.repaid, pastKey: "repaid", cellKey: "flow:repaid" })}
                                    {flowRow("利息", (r) => r.interest)}
                                    {flowRow("年度末残高", (r) => r.loan, { past: (p) => p.loan, pastKey: "loan", tone: "total", cellKey: "flow:loanEnd" })}
                                </>
                            )}
                            {block(
                                "investment",
                                "投資",
                                <>
                                    {flowRow("期初評価額", (_r, i) => prev(i, "investment"), { past: (p) => p.investmentStart, startKey: { key: "investmentStart", label: "投資の期初評価額" } })}
                                    {flowRow("積立（現金から。マイナスは取り崩し）", (r) => r.invested, { past: (p) => p.invested, pastKey: "invested", cellKey: "flow:invested" })}
                                    {flowRow("投資額（期初評価額＋積立）", (r) => r.investAmount, { fill: "bg-sky-50 dark:bg-sky-950/40" })}
                                    {flowRow("運用益（損益）", (r) => r.gain, { past: (p) => p.gain, pastKey: "gain", cellKey: "flow:gain" })}
                                    {flowRow("年度末評価額（投資額＋運用益）", (r) => r.investment, { past: (p) => p.investment, pastKey: "investment", tone: "total", cellKey: "flow:investmentEnd" })}
                                </>
                            )}
                            {block(
                                "cash",
                                "現金",
                                <>
                                    {flowRow("期初", (_r, i) => prev(i, "cash"), { past: (p) => p.cashStart, startKey: { key: "cashStart", label: "現金の期初残高" } })}
                                    {flowRow("年間収支", (r) => r.income - r.expense)}
                                    {flowRow("投資へ積立", (r) => -r.invested)}
                                    {flowRow("借入の元本返済", (r) => -r.repaid)}
                                    {flowRow("年度末", (r) => r.cash, { past: (p) => p.cash, pastKey: "cash", tone: "total", cellKey: "flow:cashEnd" })}
                                </>
                            )}
                            {block(
                                "net",
                                "純資産（投資＋現金−借入）",
                                <>
                                    {flowRow("期初", (_r, i) => prev(i, "balance"), { past: (p) => p.netWorthStart })}
                                    {flowRow("年度末（推定）", (r) => r.balance, { tone: "total", fill: "bg-indigo-50 dark:bg-indigo-950/60" })}
                                    {flowRow("年度末（実績）", () => 0, { past: (p) => p.netWorth, blankFuture: true })}
                                </>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </SectionCard>
    )
}
