"use client"

import * as React from "react"
import { toast } from "sonner"

import { estimateChildCost, estimateLivingCost } from "@/app/actions/life-plan-estimate"
import { AiEstimateBox, useEstimateInputs, useEstimateRequest } from "@/components/life-plan/ai-estimate-box"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
    annualLoanPayment,
    CHILD_STAGE_LABELS,
    CHILD_STAGES,
    childStageEstimate,
    formatManYen,
    LIFE_PLAN_LIMITS,
    manToYen,
    PAST_ENTRY_KEYS,
    SCHOOL_COURSE_LABELS,
    UNIVERSITY_COURSE_LABELS,
    yenToManInput,
    type ChildStage,
    type LedgerCategoryTotal,
    type LifePlanChild,
    type LifePlanEvent,
    type LifePlanExpense,
    type LifePlanHousing,
    type LifePlanIncome,
    type LifePlanPastEntry,
    type PastEntryKey,
    type SchoolCourse,
    type UniversityCourse,
} from "@/lib/life-plan"
import type { ChildEstimate } from "@/lib/life-plan-estimate"
import { cn } from "@/lib/utils"

function Field({ label, hint, children, className }: { label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <label className={cn("flex min-w-0 flex-col gap-1", className)}>
            <span className="text-xs text-muted-foreground">{label}</span>
            {children}
            {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
        </label>
    )
}

function NumberInput({
    value,
    onChange,
    suffix,
    decimal,
    placeholder,
    disabled,
    ariaLabel,
}: {
    value: string
    onChange: (value: string) => void
    suffix?: string
    decimal?: boolean
    placeholder?: string
    disabled?: boolean
    ariaLabel?: string
}) {
    return (
        <div className="flex items-center gap-1.5">
            <Input
                type="text"
                inputMode={decimal ? "decimal" : "numeric"}
                value={value}
                placeholder={placeholder}
                disabled={disabled}
                aria-label={ariaLabel}
                onChange={(e) => onChange(e.target.value.replace(decimal ? /[^\d.,-]/g : /[^\d]/g, ""))}
                className="h-9 tabular-nums"
            />
            {suffix && <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span>}
        </div>
    )
}

function ActualLink({ label, onUse }: { label: string; onUse: () => void }) {
    return (
        <>
            {label}{" "}
            <button type="button" className="text-primary underline underline-offset-2" onClick={onUse}>
                実績を使う
            </button>
        </>
    )
}

/** 2〜3択の切り替え（押した側が選ばれる） */
function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; label: string }) {
    return (
        <div className="flex h-9 rounded-md border p-0.5 text-xs" role="group" aria-label={label}>
            {options.map(([v, text]) => (
                <button
                    key={v}
                    type="button"
                    aria-pressed={value === v}
                    onClick={() => onChange(v)}
                    className={cn("flex-1 rounded px-2", value === v ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}
                >
                    {text}
                </button>
            ))}
        </div>
    )
}

/** 整数の入力。空なら null、読めなければ NaN */
function parseInteger(value: string): number | null {
    if (value.trim() === "") return null
    const n = Number(value)
    return Number.isInteger(n) ? n : Number.NaN
}

function parseRate(value: string): number | null {
    if (value.trim() === "") return null
    const n = Number(value)
    return Number.isFinite(n) ? n : Number.NaN
}

function validAgeRange(from: number | null, to: number | null): string | null {
    if (from == null || to == null || Number.isNaN(from) || Number.isNaN(to)) return "年齢は整数で入力してください"
    if (from < 0 || to > LIFE_PLAN_LIMITS.maxAge) return `年齢は0〜${LIFE_PLAN_LIMITS.maxAge}で入力してください`
    if (from > to) return "終わりの年齢は始まりの年齢以上にしてください"
    return null
}

/** 検証で止める。理由を出して false（保存しない）を返す */
function fail(message: string): false {
    toast.error(message)
    return false
}

function newId(prefix: string): string {
    return `${prefix}${Date.now().toString(36)}`
}

/** 追加・編集ダイアログの共通の枠（保存・キャンセル・削除と削除の確認） */
function EditDialog({
    open,
    onClose,
    title,
    description,
    deletable,
    deleteTitle,
    deleteDescription,
    onSave,
    onDelete,
    className,
    saveDisabled = false,
    children,
}: {
    open: boolean
    onClose: () => void
    title: string
    description: string
    deletable: boolean
    deleteTitle: string
    deleteDescription: string
    /** 保存できたら true。検証で止めたときは false */
    onSave: () => Promise<boolean>
    onDelete: () => Promise<boolean>
    className?: string
    /** AIの見積もり中など、保存を待たせたいとき（サーバーアクションは順番に実行されるため、見積もりの応答まで保存が待たされる） */
    saveDisabled?: boolean
    children: React.ReactNode
}) {
    const [saving, setSaving] = React.useState(false)
    const [confirming, setConfirming] = React.useState(false)
    const handleSave = async () => {
        setSaving(true)
        try {
            if (await onSave()) onClose()
        } finally {
            setSaving(false)
        }
    }
    return (
        <>
            <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
                <DialogContent className={cn("max-h-[92dvh] overflow-y-auto sm:max-w-md", className)}>
                    <DialogHeader>
                        <DialogTitle>{title}</DialogTitle>
                        <DialogDescription>{description}</DialogDescription>
                    </DialogHeader>
                    {children}
                    <DialogFooter className="gap-2">
                        {deletable && (
                            <Button variant="ghost" className="text-destructive sm:mr-auto" onClick={() => setConfirming(true)} disabled={saving}>
                                削除
                            </Button>
                        )}
                        <Button variant="outline" onClick={onClose} disabled={saving}>
                            キャンセル
                        </Button>
                        <Button onClick={handleSave} disabled={saving || saveDisabled}>
                            {saving ? "保存中…" : saveDisabled ? "見積もり中…" : "保存"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={confirming}
                onOpenChange={setConfirming}
                title={deleteTitle}
                description={deleteDescription}
                onConfirm={async () => {
                    if (await onDelete()) onClose()
                }}
            />
        </>
    )
}

/* ---------------- 前提 ---------------- */

export interface PremiseValues {
    birthYear: number | null
    retirementAge: number | null
    endAge: number
    currentAssets: number | null
    returnRate: number
    inflationRate: number
    housingCategoryIds: number[] | null
    annualInvestment: number | null
    debtRepayment: number
}

/** 前提（生年・退職年齢・何歳まで・試算の起点・利回り・物価上昇率・住居費とみなすカテゴリ）の編集 */
export function PremiseDialog({
    open,
    onOpenChange,
    initial,
    actualNetWorth,
    ledgerCategories,
    autoHousingIds,
    onSave,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    initial: PremiseValues
    actualNetWorth: number | null
    /** 家計簿の支出の大分類（直近12か月に使ったもの） */
    ledgerCategories: LedgerCategoryTotal[]
    /** 指定が無いときに住居費とみなす大分類 */
    autoHousingIds: number[]
    onSave: (values: PremiseValues) => Promise<boolean>
}) {
    const [birthYear, setBirthYear] = React.useState("")
    const [retirementAge, setRetirementAge] = React.useState("")
    const [endAge, setEndAge] = React.useState("")
    const [assets, setAssets] = React.useState("")
    const [returnRate, setReturnRate] = React.useState("")
    const [inflationRate, setInflationRate] = React.useState("")
    const [investment, setInvestment] = React.useState("")
    const [debtRepay, setDebtRepay] = React.useState("")
    const [housingIds, setHousingIds] = React.useState<number[] | null>(null)
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        if (!open) return
        setBirthYear(initial.birthYear != null ? String(initial.birthYear) : "")
        setRetirementAge(initial.retirementAge != null ? String(initial.retirementAge) : "")
        setEndAge(String(initial.endAge))
        setAssets(yenToManInput(initial.currentAssets))
        setReturnRate(String(initial.returnRate))
        setInflationRate(String(initial.inflationRate))
        setHousingIds(initial.housingCategoryIds)
        setInvestment(yenToManInput(initial.annualInvestment))
        setDebtRepay(initial.debtRepayment > 0 ? yenToManInput(initial.debtRepayment) : "")
    }, [open, initial])

    const selectedHousing = new Set(housingIds ?? autoHousingIds)
    const choices = ledgerCategories.filter((c): c is LedgerCategoryTotal & { id: number } => c.id != null)
    const toggleHousing = (id: number, checked: boolean) => {
        const next = new Set(selectedHousing)
        if (checked) next.add(id)
        else next.delete(id)
        // 直近12か月に支出が無く選択肢に出ていない指定済みのidも、そのまま残す
        const shown = new Set(choices.map((c) => c.id))
        setHousingIds([...choices.filter((c) => next.has(c.id)).map((c) => c.id), ...[...next].filter((v) => !shown.has(v))])
    }

    const handleSave = async () => {
        const birth = parseInteger(birthYear)
        const retire = parseInteger(retirementAge)
        const end = parseInteger(endAge)
        const ret = parseRate(returnRate)
        const infl = parseRate(inflationRate)
        const assetsYen = assets.trim() === "" ? null : manToYen(assets)
        if (birth == null) return void toast.error("生年を入力してください")
        if ([birth, retire, end].some((v) => Number.isNaN(v))) return void toast.error("生年・年齢は整数で入力してください")
        if (end == null || end < 1 || end > LIFE_PLAN_LIMITS.maxAge) return void toast.error(`何歳まで見るかは1〜${LIFE_PLAN_LIMITS.maxAge}で入力してください`)
        if (assets.trim() !== "" && assetsYen == null) return void toast.error("試算の起点は数字で入力してください")
        if (ret == null || infl == null || Number.isNaN(ret) || Number.isNaN(infl)) return void toast.error("利回り・物価上昇率は数字で入力してください")
        if ([ret, infl].some((v) => v < LIFE_PLAN_LIMITS.minRate || v > LIFE_PLAN_LIMITS.maxRate)) {
            return void toast.error(`利回り・物価上昇率は${LIFE_PLAN_LIMITS.minRate}〜${LIFE_PLAN_LIMITS.maxRate}%で入力してください`)
        }
        const investYen = investment.trim() === "" ? null : manToYen(investment)
        const debtYen = debtRepay.trim() === "" ? 0 : manToYen(debtRepay)
        if (investYen != null && investYen < 0) return void toast.error("投資の積立額は0以上で入力してください")
        if ((investment.trim() !== "" && investYen == null) || debtYen == null || debtYen < 0) return void toast.error("積立額・返済額は0以上の数字で入力してください")
        setSaving(true)
        try {
            const ok = await onSave({
                birthYear: birth,
                retirementAge: retire,
                endAge: end,
                currentAssets: assetsYen,
                returnRate: ret,
                inflationRate: infl,
                housingCategoryIds: housingIds,
                annualInvestment: investYen,
                debtRepayment: debtYen,
            })
            if (ok) onOpenChange(false)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>前提</DialogTitle>
                    <DialogDescription>生年と退職年齢は、リバランスの投資プロフィールと同じ値です。ここで直すと、そちらも変わります。</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-3">
                    <Field label="生年">
                        <NumberInput value={birthYear} onChange={setBirthYear} suffix="年" placeholder="例: 1990" />
                    </Field>
                    <Field label="退職年齢（リタイア予定）">
                        <NumberInput value={retirementAge} onChange={setRetirementAge} suffix="歳" placeholder="例: 65" />
                    </Field>
                    <Field label="何歳まで見るか">
                        <NumberInput value={endAge} onChange={setEndAge} suffix="歳" />
                    </Field>
                    <Field
                        label="試算の起点（いまの資産）"
                        hint={
                            actualNetWorth != null ? (
                                <ActualLink label={`純資産の実績: ${formatManYen(actualNetWorth)}`} onUse={() => setAssets(yenToManInput(actualNetWorth))} />
                            ) : (
                                "空欄なら純資産の実績を使います"
                            )
                        }
                    >
                        <NumberInput value={assets} onChange={setAssets} suffix="万円" decimal placeholder="空欄なら実績" />
                    </Field>
                    <Field label="運用利回り（年）">
                        <NumberInput value={returnRate} onChange={setReturnRate} suffix="%" decimal />
                    </Field>
                    <Field label="物価上昇率（年）" hint="物価連動の支出・子ども・持ち家の維持費に掛けます">
                        <NumberInput value={inflationRate} onChange={setInflationRate} suffix="%" decimal />
                    </Field>
                    <Field label="投資の積立額（年）" hint="空欄なら自動：いまの現金を残し、超えた余剰を毎年投資へ。足りなければ投資を取り崩します">
                        <NumberInput value={investment} onChange={setInvestment} suffix="万円" decimal placeholder="空欄なら自動" />
                    </Field>
                    <Field label="いまの借入の返済（年・元本）" hint="空欄なら残高を据え置きます（負債の実績から自動）">
                        <NumberInput value={debtRepay} onChange={setDebtRepay} suffix="万円" decimal placeholder="空欄なら据え置き" />
                    </Field>
                </div>
                {choices.length > 0 && (
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-xs text-muted-foreground">住居費とみなす家計簿のカテゴリ</legend>
                        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                            {choices.map((c) => (
                                <label key={c.id} className="flex items-center gap-1.5 text-sm">
                                    <Checkbox checked={selectedHousing.has(c.id)} onCheckedChange={(v) => toggleHousing(c.id, v === true)} />
                                    {c.name}
                                </label>
                            ))}
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                            {housingIds == null ? "未指定のため、名前に「住」を含むカテゴリを数えています。" : ""}住居費を除いた残りを生活費の実績にします
                            {housingIds != null && (
                                <>
                                    {" "}
                                    <button type="button" className="text-primary underline underline-offset-2" onClick={() => setHousingIds(null)}>
                                        自動に戻す
                                    </button>
                                </>
                            )}
                        </span>
                    </fieldset>
                )}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
                        キャンセル
                    </Button>
                    <Button onClick={handleSave} disabled={saving}>
                        {saving ? "保存中…" : "保存"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

/* ---------------- 収入 ---------------- */

/** 収入（名前・年額・期間・昇給率）の追加・編集 */
export function IncomeDialog({
    target,
    onClose,
    defaultFromAge,
    defaultToAge,
    actualAnnual,
    onSave,
    onDelete,
}: {
    /** 編集する行。新規なら null。ダイアログを閉じているときは undefined */
    target: LifePlanIncome | null | undefined
    onClose: () => void
    defaultFromAge: number
    defaultToAge: number
    actualAnnual: number | null
    onSave: (income: LifePlanIncome) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const [name, setName] = React.useState("")
    const [amount, setAmount] = React.useState("")
    const [fromAge, setFromAge] = React.useState("")
    const [toAge, setToAge] = React.useState("")
    const [growth, setGrowth] = React.useState("")

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? "")
        setAmount(target ? yenToManInput(target.amount) : "")
        setFromAge(String(target?.fromAge ?? defaultFromAge))
        setToAge(String(target?.toAge ?? defaultToAge))
        setGrowth(String(target?.growthRate ?? 0))
    }, [target, defaultFromAge, defaultToAge])

    const save = async () => {
        const trimmed = name.trim()
        const yen = manToYen(amount)
        const from = parseInteger(fromAge)
        const to = parseInteger(toAge)
        const rate = parseRate(growth) ?? 0
        if (!trimmed) return fail("名前を入力してください")
        if (yen == null || yen < 0) return fail("年額は0以上の数字で入力してください")
        const ageError = validAgeRange(from, to)
        if (ageError) return fail(ageError)
        if (Number.isNaN(rate) || rate < LIFE_PLAN_LIMITS.minRate || rate > LIFE_PLAN_LIMITS.maxRate) {
            return fail(`昇給率は${LIFE_PLAN_LIMITS.minRate}〜${LIFE_PLAN_LIMITS.maxRate}%で入力してください`)
        }
        return onSave({ id: target?.id ?? newId("i"), name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength), amount: yen, fromAge: from!, toAge: to!, growthRate: rate })
    }

    return (
        <EditDialog
            open={target !== undefined}
            onClose={onClose}
            title={target ? "収入を編集" : "収入を追加"}
            description="手取りの年額で入れます。給与は昇給率で毎年増えます。再雇用・年金なども行を分けて入れます"
            deletable={!!target}
            deleteTitle="収入を削除しますか？"
            deleteDescription={`「${target?.name ?? ""}」を計画から外します。`}
            onSave={save}
            onDelete={() => (target ? onDelete(target.id) : Promise.resolve(false))}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label="名前" className="col-span-2">
                    <Input value={name} maxLength={LIFE_PLAN_LIMITS.maxNameLength} onChange={(e) => setName(e.target.value)} placeholder="例: 給与（手取り）" className="h-9" />
                </Field>
                <Field
                    label="年額（始まった年。今年より前から続くなら今年の額）"
                    className="col-span-2"
                    hint={actualAnnual != null ? <ActualLink label={`直近12か月の家計簿の収入: 年 ${formatManYen(actualAnnual)}`} onUse={() => setAmount(yenToManInput(actualAnnual))} /> : undefined}
                >
                    <NumberInput value={amount} onChange={setAmount} suffix="万円/年" decimal />
                </Field>
                <Field label="何歳から">
                    <NumberInput value={fromAge} onChange={setFromAge} suffix="歳" />
                </Field>
                <Field label="何歳まで">
                    <NumberInput value={toAge} onChange={setToAge} suffix="歳" />
                </Field>
                <Field label="昇給率（年）" hint="年金・再雇用など増えないものは0">
                    <NumberInput value={growth} onChange={setGrowth} suffix="%" decimal />
                </Field>
            </div>
        </EditDialog>
    )
}

/* ---------------- 生活費・その他の支出 ---------------- */

/** 支出（名前・年額か実績・期間・物価連動）の追加・編集 */
export function ExpenseDialog({
    target,
    onClose,
    defaultFromAge,
    defaultToAge,
    actualLiving,
    onSave,
    onDelete,
}: {
    target: LifePlanExpense | null | undefined
    onClose: () => void
    defaultFromAge: number
    defaultToAge: number
    /** 家計簿の生活費の実績（年額）。無ければ null */
    actualLiving: number | null
    onSave: (expense: LifePlanExpense) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const [name, setName] = React.useState("")
    const [useActual, setUseActual] = React.useState(false)
    const [amount, setAmount] = React.useState("")
    const [fromAge, setFromAge] = React.useState("")
    const [toAge, setToAge] = React.useState("")
    const [inflate, setInflate] = React.useState(true)
    const [basis, setBasis] = React.useState("")
    const estimateInputs = useEstimateInputs(target)
    const estimation = useEstimateRequest(target)

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? "")
        setUseActual(target != null && target.amount == null)
        setAmount(target?.amount != null ? yenToManInput(target.amount) : "")
        setFromAge(String(target?.fromAge ?? defaultFromAge))
        setToAge(String(target?.toAge ?? defaultToAge))
        setInflate(target?.inflate ?? true)
        setBasis("")
    }, [target, defaultFromAge, defaultToAge])

    const estimate = () =>
        estimation.start(
            () => estimateLivingCost({ region: estimateInputs.region, note: estimateInputs.note }),
            (result) => {
                if (!result?.success) return void toast.error(result?.error ?? "AIの見積もりに失敗しました")
                setUseActual(false)
                setAmount(yenToManInput(result.estimate.amount))
                setBasis(result.estimate.basis)
                toast.success("年額の案を入れました。確かめてから保存してください")
            }
        )

    const save = async () => {
        const trimmed = name.trim()
        const yen = useActual ? null : manToYen(amount)
        const from = parseInteger(fromAge)
        const to = parseInteger(toAge)
        if (!trimmed) return fail("名前を入力してください")
        if (!useActual && (yen == null || yen < 0)) return fail("年額は0以上の数字で入力してください")
        const ageError = validAgeRange(from, to)
        if (ageError) return fail(ageError)
        return onSave({ id: target?.id ?? newId("x"), name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength), amount: yen, fromAge: from!, toAge: to!, inflate })
    }

    return (
        <EditDialog
            open={target !== undefined}
            onClose={onClose}
            title={target ? "支出を編集" : "支出を追加"}
            description="生活費・保険・車など、毎年かかるものを入れます。住まい・子どもの費用はそれぞれの欄で入れます"
            deletable={!!target}
            deleteTitle="支出を削除しますか？"
            deleteDescription={`「${target?.name ?? ""}」を計画から外します。`}
            onSave={save}
            onDelete={() => (target ? onDelete(target.id) : Promise.resolve(false))}
            saveDisabled={estimation.pending}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label="名前" className="col-span-2">
                    <Input value={name} maxLength={LIFE_PLAN_LIMITS.maxNameLength} onChange={(e) => setName(e.target.value)} placeholder="例: 基本生活費" className="h-9" />
                </Field>
                <label className="col-span-2 flex items-center justify-between gap-3 text-sm">
                    <span className="flex flex-col">
                        家計簿の生活費の実績を使う
                        <span className="text-[11px] text-muted-foreground">
                            {actualLiving != null ? `直近12か月: 年 ${formatManYen(actualLiving)}（特別な支出・住居費を除く）` : "家計簿の取引がまだありません"}
                        </span>
                    </span>
                    <Switch
                        checked={useActual}
                        onCheckedChange={(next) => {
                            estimation.cancel()
                            setUseActual(next)
                        }}
                    />
                </label>
                {!useActual && (
                    <Field label="年額（今の物価）" className="col-span-2">
                        <NumberInput value={amount} onChange={setAmount} suffix="万円/年" decimal />
                    </Field>
                )}
                <Field label="何歳から">
                    <NumberInput value={fromAge} onChange={setFromAge} suffix="歳" />
                </Field>
                <Field label="何歳まで">
                    <NumberInput value={toAge} onChange={setToAge} suffix="歳" />
                </Field>
                <label className="col-span-2 flex items-center justify-between gap-3 text-sm">
                    <span className="flex flex-col">
                        物価上昇率で毎年増やす
                        <span className="text-[11px] text-muted-foreground">保険料のように額が決まっているものは外します</span>
                    </span>
                    <Switch checked={inflate} onCheckedChange={setInflate} />
                </label>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
                <span className="text-sm">基本生活費をAIで見積もる</span>
                <span className="text-[11px] text-muted-foreground">住まい・子どもを除く生活費全体の案を、年額の欄に入れます</span>
            </div>
            <AiEstimateBox
                inputs={estimateInputs}
                notePlaceholder="例: 夫婦2人。保険と車は別の行で入れている"
                sentInfo="AIには、ここの入力、子どもの生年、家計簿の大分類ごとの年額と収入の合計を送ります（店名や個々の取引は送りません）"
                pending={estimation.pending}
                onEstimate={estimate}
            >
                {basis && <p className="text-xs">{basis}</p>}
            </AiEstimateBox>
        </EditDialog>
    )
}

/* ---------------- 住まい ---------------- */

/** 住まい（賃貸の家賃と期間／購入の価格・頭金・ローン・維持費）の追加・編集 */
export function HousingDialog({
    target,
    onClose,
    defaultFromAge,
    endAge,
    birthYear,
    onSave,
    onDelete,
}: {
    target: LifePlanHousing | null | undefined
    onClose: () => void
    defaultFromAge: number
    endAge: number
    birthYear: number | null
    onSave: (housing: LifePlanHousing) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const [kind, setKind] = React.useState<LifePlanHousing["kind"]>("rent")
    const [fromAge, setFromAge] = React.useState("")
    const [toAge, setToAge] = React.useState("")
    const [rent, setRent] = React.useState("")
    const [price, setPrice] = React.useState("")
    const [down, setDown] = React.useState("")
    const [costRate, setCostRate] = React.useState("")
    const [loanYears, setLoanYears] = React.useState("")
    const [loanRate, setLoanRate] = React.useState("")
    const [upkeep, setUpkeep] = React.useState("")

    React.useEffect(() => {
        if (target === undefined) return
        setKind(target?.kind ?? "rent")
        setFromAge(String(target?.fromAge ?? defaultFromAge))
        setToAge(String(target?.toAge ?? endAge))
        setRent(target ? yenToManInput(target.monthlyRent) : "")
        setPrice(target ? yenToManInput(target.price) : "")
        setDown(target ? yenToManInput(target.downPayment) : "")
        // 賃貸の行は購入用の項目を0で持つので、購入へ切り替えたときは新規と同じ初期値にする
        const hasLoan = target != null && target.kind === "own"
        setCostRate(String(hasLoan ? target.costRate : 7))
        setLoanYears(String(hasLoan ? target.loanYears : 35))
        setLoanRate(String(hasLoan ? target.loanRate : 1))
        setUpkeep(target ? yenToManInput(target.upkeep) : "")
    }, [target, defaultFromAge, endAge])

    const priceYen = manToYen(price) ?? 0
    const downYen = manToYen(down) ?? 0
    const years = parseInteger(loanYears) ?? 0
    const rate = parseRate(loanRate) ?? 0
    const annual = !Number.isNaN(years) && !Number.isNaN(rate) ? annualLoanPayment(Math.max(0, priceYen - downYen), rate, years) : 0
    const yearHint = (value: string) => {
        const age = parseInteger(value)
        return birthYear != null && age != null && !Number.isNaN(age) ? `${birthYear + age}年` : undefined
    }

    const save = async () => {
        const from = parseInteger(fromAge)
        const to = parseInteger(toAge)
        const ageError = validAgeRange(from, to)
        if (ageError) return fail(ageError)
        const base = { id: target?.id ?? newId("h"), kind, fromAge: from!, toAge: to!, monthlyRent: 0, price: 0, downPayment: 0, costRate: 0, loanYears: 0, loanRate: 0, upkeep: 0 }
        if (kind === "rent") {
            const rentYen = manToYen(rent)
            if (rentYen == null || rentYen <= 0) return fail("家賃は0より大きい数字で入力してください")
            return onSave({ ...base, monthlyRent: rentYen })
        }
        const p = manToYen(price)
        const d = down.trim() === "" ? 0 : manToYen(down)
        const c = parseRate(costRate) ?? 0
        const y = parseInteger(loanYears) ?? 0
        const r = parseRate(loanRate) ?? 0
        const u = upkeep.trim() === "" ? 0 : manToYen(upkeep)
        if (p == null || p <= 0) return fail("物件価格は0より大きい数字で入力してください")
        if (d == null || d < 0 || d > p) return fail("頭金は0〜物件価格の範囲で入力してください")
        if (Number.isNaN(c) || c < 0 || c > LIFE_PLAN_LIMITS.maxRate) return fail(`諸費用は0〜${LIFE_PLAN_LIMITS.maxRate}%で入力してください`)
        if (Number.isNaN(y) || y < 0 || y > LIFE_PLAN_LIMITS.maxLoanYears) return fail(`ローンの年数は0〜${LIFE_PLAN_LIMITS.maxLoanYears}年で入力してください`)
        if (Number.isNaN(r) || r < 0 || r > LIFE_PLAN_LIMITS.maxRate) return fail(`金利は0〜${LIFE_PLAN_LIMITS.maxRate}%で入力してください`)
        if (u == null || u < 0) return fail("維持費は0以上の数字で入力してください")
        return onSave({ ...base, price: p, downPayment: d, costRate: c, loanYears: y, loanRate: r, upkeep: u })
    }

    return (
        <EditDialog
            open={target !== undefined}
            onClose={onClose}
            title={target ? "住まいを編集" : "住まいを追加"}
            description="賃貸は家賃と住む期間、購入は価格・頭金・ローンから、毎年の住居費を計算します"
            deletable={!!target}
            deleteTitle="住まいを削除しますか？"
            deleteDescription="この住まいを計画から外します。"
            onSave={save}
            onDelete={() => (target ? onDelete(target.id) : Promise.resolve(false))}
        >
            <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                    <Segmented
                        label="住まいの種類"
                        value={kind}
                        onChange={setKind}
                        options={[
                            ["rent", "賃貸"],
                            ["own", "購入（持ち家）"],
                        ]}
                    />
                </div>
                <Field label={kind === "rent" ? "何歳から住むか" : "何歳で買うか"} hint={yearHint(fromAge)}>
                    <NumberInput value={fromAge} onChange={setFromAge} suffix="歳" />
                </Field>
                <Field label="何歳まで住むか" hint={kind === "own" ? "維持費はここまで" : yearHint(toAge)}>
                    <NumberInput value={toAge} onChange={setToAge} suffix="歳" />
                </Field>
                {kind === "rent" ? (
                    <Field label="家賃（管理費込み）" className="col-span-2" hint="更新料などは、ライフイベントで足せます">
                        <NumberInput value={rent} onChange={setRent} suffix="万円/月" decimal />
                    </Field>
                ) : (
                    <>
                        <Field label="物件価格">
                            <NumberInput value={price} onChange={setPrice} suffix="万円" decimal />
                        </Field>
                        <Field label="頭金">
                            <NumberInput value={down} onChange={setDown} suffix="万円" decimal />
                        </Field>
                        <Field label="ローンの年数" hint="0ならローンを組まない">
                            <NumberInput value={loanYears} onChange={setLoanYears} suffix="年" />
                        </Field>
                        <Field label="金利（年）" hint="全期間固定として計算">
                            <NumberInput value={loanRate} onChange={setLoanRate} suffix="%" decimal />
                        </Field>
                        <Field label="諸費用" hint="物件価格に対する割合。購入の年に払う">
                            <NumberInput value={costRate} onChange={setCostRate} suffix="%" decimal />
                        </Field>
                        <Field label="維持費（固定資産税・修繕）" hint="物価上昇率で増えます">
                            <NumberInput value={upkeep} onChange={setUpkeep} suffix="万円/年" decimal />
                        </Field>
                        <p className="col-span-2 rounded-md bg-muted/50 px-3 py-2 text-xs tabular-nums">
                            {years > 0 && priceYen > downYen
                                ? `借入 ${formatManYen(priceYen - downYen)}・返済 月 ${(Math.round(annual / 12 / 100) / 100).toLocaleString("ja-JP")}万円（年 ${formatManYen(annual)}）× ${years}年`
                                : "ローンを組まない場合、頭金を除いた残りも購入の年に払います"}
                        </p>
                    </>
                )}
            </div>
        </EditDialog>
    )
}

/* ---------------- 子ども ---------------- */

const DEFAULT_COURSES: LifePlanChild["courses"] = { preschool: "public", elementary: "public", juniorHigh: "public", high: "public", university: "national" }

/** 子ども（名前・生年・段階ごとの進路と年額）の追加・編集 */
export function ChildDialog({
    target,
    onClose,
    defaultName,
    currentYear,
    onSave,
    onDelete,
}: {
    target: LifePlanChild | null | undefined
    onClose: () => void
    defaultName: string
    currentYear: number
    onSave: (child: LifePlanChild) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const [name, setName] = React.useState("")
    const [birthYear, setBirthYear] = React.useState("")
    const [courses, setCourses] = React.useState<LifePlanChild["courses"]>(DEFAULT_COURSES)
    const [overrides, setOverrides] = React.useState<Partial<Record<ChildStage, string>>>({})
    const [estimated, setEstimated] = React.useState<ChildEstimate | null>(null)
    const estimateInputs = useEstimateInputs(target)
    const estimation = useEstimateRequest(target)

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? defaultName)
        setBirthYear(String(target?.birthYear ?? currentYear + 1))
        setCourses(target?.courses ?? DEFAULT_COURSES)
        const o: Partial<Record<ChildStage, string>> = {}
        for (const stage of CHILD_STAGES) {
            const v = target?.overrides[stage]
            if (v != null) o[stage] = yenToManInput(v)
        }
        setOverrides(o)
        setEstimated(null)
    }, [target, defaultName, currentYear])

    const estimate = () => {
        const birth = parseInteger(birthYear)
        if (birth == null || Number.isNaN(birth) || birth < 1900 || birth > currentYear + 60) return void toast.error("生年は西暦の整数で入力してください")
        void estimation.start(
            () => estimateChildCost({ childId: target?.id ?? null, birthYear: birth, courses, region: estimateInputs.region, note: estimateInputs.note }),
            (result) => {
                if (!result?.success) return void toast.error(result?.error ?? "AIの見積もりに失敗しました")
                const next: Partial<Record<ChildStage, string>> = {}
                for (const stage of CHILD_STAGES) {
                    const yen = result.estimate.amounts[stage]
                    if (yen != null) next[stage] = yenToManInput(yen)
                }
                setOverrides((o) => ({ ...o, ...next }))
                setEstimated(result.estimate)
                toast.success("年額の案を入れました。確かめてから保存してください")
            }
        )
    }

    const setCourse = (stage: ChildStage, value: string) => {
        // 変える前の進路で頼んだ見積もりは使わない
        estimation.cancel()
        setEstimated(null)
        setCourses((c) => ({ ...c, [stage]: value }))
        // 進路を変えたら、その段階の上書きは目安に戻す（古い進路の額が残らないように）
        setOverrides((o) => ({ ...o, [stage]: undefined }))
    }

    const save = async () => {
        const trimmed = name.trim()
        const birth = parseInteger(birthYear)
        if (!trimmed) return fail("名前を入力してください")
        if (birth == null || Number.isNaN(birth) || birth < 1900 || birth > currentYear + 60) return fail("生年は西暦の整数で入力してください")
        const saved: Partial<Record<ChildStage, number>> = {}
        for (const stage of CHILD_STAGES) {
            const text = overrides[stage]?.trim()
            if (!text) continue
            const yen = manToYen(text)
            if (yen == null || yen < 0) return fail(`${CHILD_STAGE_LABELS[stage]}の年額は0以上の数字で入力してください`)
            saved[stage] = yen
        }
        return onSave({ id: target?.id ?? newId("c"), name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength), birthYear: birth, courses, overrides: saved })
    }

    return (
        <EditDialog
            open={target !== undefined}
            onClose={onClose}
            title={target ? `子ども（${target.name}）を編集` : "子どもを追加"}
            description="年額は今の物価での目安（生活費＋教育費）で、物価上昇率で毎年増えます。合わなければ段階ごとに書き換えられます"
            deletable={!!target}
            deleteTitle="子どもを削除しますか？"
            deleteDescription={`「${target?.name ?? ""}」の生活費・教育費を計画から外します。`}
            onSave={save}
            onDelete={() => (target ? onDelete(target.id) : Promise.resolve(false))}
            className="sm:max-w-lg"
            saveDisabled={estimation.pending}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label="名前">
                    <Input value={name} maxLength={LIFE_PLAN_LIMITS.maxNameLength} onChange={(e) => setName(e.target.value)} placeholder="例: 子1" className="h-9" />
                </Field>
                <Field label="生年（予定でも可）">
                    <NumberInput
                        value={birthYear}
                        onChange={(v) => {
                            estimation.cancel()
                            setBirthYear(v)
                        }}
                        suffix="年"
                    />
                </Field>
            </div>
            <table className="w-full text-xs">
                <thead>
                    <tr className="text-muted-foreground">
                        <th className="py-1 text-left font-normal">時期</th>
                        <th className="py-1 text-left font-normal">進路</th>
                        <th className="py-1 text-right font-normal">年額（万円）</th>
                    </tr>
                </thead>
                <tbody>
                    {CHILD_STAGES.map((stage) => {
                        const estimate = childStageEstimate(stage, courses)
                        return (
                            <tr key={stage} className="border-t align-middle">
                                <td className="py-1.5 pr-1">{CHILD_STAGE_LABELS[stage]}</td>
                                <td className="py-1.5 pr-1">
                                    {stage === "infant" ? (
                                        <span className="text-muted-foreground">—</span>
                                    ) : stage === "university" ? (
                                        <CourseSelect
                                            label={CHILD_STAGE_LABELS[stage]}
                                            value={courses.university}
                                            options={UNIVERSITY_COURSE_LABELS}
                                            onChange={(v) => setCourse(stage, v)}
                                        />
                                    ) : (
                                        <CourseSelect label={CHILD_STAGE_LABELS[stage]} value={courses[stage]} options={SCHOOL_COURSE_LABELS} onChange={(v) => setCourse(stage, v)} />
                                    )}
                                </td>
                                <td className="w-24 py-1.5">
                                    <Input
                                        type="text"
                                        inputMode="decimal"
                                        aria-label={`${CHILD_STAGE_LABELS[stage]}の年額`}
                                        value={overrides[stage] ?? ""}
                                        placeholder={yenToManInput(estimate)}
                                        onChange={(e) => setOverrides((o) => ({ ...o, [stage]: e.target.value.replace(/[^\d.,]/g, "") }))}
                                        className={cn("h-8 text-right tabular-nums", overrides[stage] && "border-primary")}
                                    />
                                </td>
                            </tr>
                        )
                    })}
                </tbody>
            </table>
            <p className="text-[11px] text-muted-foreground">
                空欄は目安（灰色の値）を使います。大学の初年度は入学費用を自動で足します。
                {Object.values(overrides).some((v) => v) && (
                    <>
                        {" "}
                        <button type="button" className="text-primary underline underline-offset-2" onClick={() => setOverrides({})}>
                            すべて目安に戻す
                        </button>
                    </>
                )}
            </p>
            <AiEstimateBox
                inputs={estimateInputs}
                notePlaceholder="例: 習い事は2つ。大学は自宅外から通う予定"
                sentInfo="AIには、ここの入力、進路、子どもの生年、家計簿の大分類ごとの年額と収入の合計を送ります（名前・店名・個々の取引は送りません）"
                pending={estimation.pending}
                onEstimate={estimate}
            >
                {estimated && (
                    <div className="flex flex-col gap-1 text-xs">
                        {estimated.basis && <p>{estimated.basis}</p>}
                        <ul className="flex flex-col gap-0.5 text-muted-foreground">
                            {CHILD_STAGES.filter((stage) => estimated.reasons[stage]).map((stage) => (
                                <li key={stage}>
                                    {CHILD_STAGE_LABELS[stage]}: {estimated.reasons[stage]}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </AiEstimateBox>
        </EditDialog>
    )
}

function CourseSelect<T extends SchoolCourse | UniversityCourse>({
    label,
    value,
    options,
    onChange,
}: {
    label: string
    value: T
    options: Record<T, string>
    onChange: (value: T) => void
}) {
    return (
        <Select value={value} onValueChange={(v) => onChange(v as T)}>
            <SelectTrigger size="sm" className="h-8 w-full min-w-0 text-xs" aria-label={`${label}の進路`}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {(Object.keys(options) as T[]).map((key) => (
                    <SelectItem key={key} value={key}>
                        {options[key]}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

/* ---------------- ライフイベント ---------------- */

/** ライフイベント（何歳で・何に・いくら）の追加・編集 */
export function EventDialog({
    target,
    onClose,
    defaultAge,
    birthYear,
    onSave,
    onDelete,
}: {
    target: LifePlanEvent | null | undefined
    onClose: () => void
    defaultAge: number
    birthYear: number | null
    onSave: (event: LifePlanEvent) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const [name, setName] = React.useState("")
    const [age, setAge] = React.useState("")
    const [direction, setDirection] = React.useState<"out" | "in">("out")
    const [amount, setAmount] = React.useState("")

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? "")
        setAge(String(target?.age ?? defaultAge))
        setDirection(target && target.amount > 0 ? "in" : "out")
        setAmount(target ? yenToManInput(Math.abs(target.amount)) : "")
    }, [target, defaultAge])

    const ageNumber = parseInteger(age)
    const yearHint = birthYear != null && ageNumber != null && !Number.isNaN(ageNumber) ? `${birthYear + ageNumber}年` : undefined

    const save = async () => {
        const trimmed = name.trim()
        const yen = manToYen(amount)
        if (!trimmed) return fail("名前を入力してください")
        if (ageNumber == null || Number.isNaN(ageNumber) || ageNumber < 0 || ageNumber > LIFE_PLAN_LIMITS.maxAge) {
            return fail(`年齢は0〜${LIFE_PLAN_LIMITS.maxAge}の整数で入力してください`)
        }
        if (yen == null || yen <= 0) return fail("金額は0より大きい数字で入力してください")
        return onSave({ id: target?.id ?? newId("e"), name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength), age: ageNumber, amount: direction === "in" ? yen : -yen })
    }

    return (
        <EditDialog
            open={target !== undefined}
            onClose={onClose}
            title={target ? "ライフイベントを編集" : "ライフイベントを追加"}
            description="車の買い替え・退職金・旅行など、その年だけの出入りを入れます（住宅の購入は「住まい」で入れます）"
            deletable={!!target}
            deleteTitle="ライフイベントを削除しますか？"
            deleteDescription={`「${target?.name ?? ""}」を計画から外します。`}
            onSave={save}
            onDelete={() => (target ? onDelete(target.id) : Promise.resolve(false))}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label="名前" className="col-span-2">
                    <Input value={name} maxLength={LIFE_PLAN_LIMITS.maxNameLength} onChange={(e) => setName(e.target.value)} placeholder="例: 車の買い替え" className="h-9" />
                </Field>
                <Field label="何歳で" hint={yearHint}>
                    <NumberInput value={age} onChange={setAge} suffix="歳" />
                </Field>
                <Field label="出入り">
                    <Segmented
                        label="出入り"
                        value={direction}
                        onChange={setDirection}
                        options={[
                            ["out", "支出"],
                            ["in", "収入"],
                        ]}
                    />
                </Field>
                <Field label="金額" className="col-span-2">
                    <NumberInput value={amount} onChange={setAmount} suffix="万円" decimal />
                </Field>
            </div>
        </EditDialog>
    )
}

/* ---------------- キャッシュフロー表のセル ---------------- */

export interface CellTarget {
    /** `LifePlanLine.key` */
    lineKey: string
    label: string
    year: number
    age: number
    /** 計算値（手入力が無いとしたときの値。円） */
    computed: number
    /** 手入力した値（円）。無ければ null */
    manual: number | null
}

/** キャッシュフロー表のセルを押して、その年だけの金額（万円）を入れる。空で保存すると計算値に戻す */
export function CellDialog({ target, onClose, onSave }: { target: CellTarget | null; onClose: () => void; onSave: (target: CellTarget, amount: number | null) => Promise<boolean> }) {
    const [value, setValue] = React.useState("")
    const [saving, setSaving] = React.useState(false)
    React.useEffect(() => {
        if (target) setValue(yenToManInput(target.manual ?? target.computed))
    }, [target])
    const save = async (amount: number | null) => {
        if (!target) return
        setSaving(true)
        try {
            if (await onSave(target, amount)) onClose()
        } finally {
            setSaving(false)
        }
    }
    const submit = () => {
        if (value.trim() === "") return void save(null)
        const yen = manToYen(value)
        if (yen == null || yen < 0) return void fail("金額は0以上の数字（万円）で入力してください")
        void save(yen)
    }
    return (
        <Dialog open={target != null} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>
                        {target?.label} ／ {target?.year}年（{target?.age}歳）
                    </DialogTitle>
                    <DialogDescription>この年だけの金額を入れます。空にして保存すると計算値{target ? `（${formatManYen(target.computed)}）` : ""}に戻ります</DialogDescription>
                </DialogHeader>
                <Field label="金額" hint={target?.lineKey === "housing" ? "住宅ローンの元本返済・借入残高は計算どおりで、置き換わるのは住居費の支出額だけです" : "昇給・物価連動は掛けず、入れた額のまま使います"}>
                    <NumberInput value={value} onChange={setValue} suffix="万円" decimal ariaLabel="金額（万円）" />
                </Field>
                <DialogFooter className="gap-2">
                    {target?.manual != null && (
                        <Button variant="ghost" className="sm:mr-auto" onClick={() => void save(null)} disabled={saving}>
                            計算値に戻す
                        </Button>
                    )}
                    <Button variant="outline" onClick={onClose} disabled={saving}>
                        キャンセル
                    </Button>
                    <Button onClick={submit} disabled={saving}>
                        {saving ? "保存中…" : "保存"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

/* ---------------- 過去の実績 ---------------- */

export interface PastTarget {
    year: number
    /** 資産の記録から集計した年末の値（円）。記録が無い年は null */
    auto: { investment: number | null; cash: number | null; loan: number | null } | null
    /** 家計簿から自動集計した年度の収入（給与＋賞与・一時収入）・支出（円）。取引が無い年度は null */
    ledger: { salary: number; otherIncome: number; expense: number } | null
    /** 手入力済みの値 */
    entry: LifePlanPastEntry
}

const PAST_FIELDS: readonly { key: PastEntryKey; label: string; hint?: string }[] = [
    { key: "salary", label: "給与（給与＋賞与）", hint: "家計簿の収入のうち「給与」「賞与」" },
    { key: "otherIncome", label: "一時収入", hint: "給与・賞与以外の収入" },
    { key: "income", label: "収入計（直接入れる）", hint: "入れると給与＋一時収入の合計より優先します" },
    { key: "expense", label: "支出（年間）", hint: "家計簿の支出（特別な支出を含む）" },
    { key: "investment", label: "投資の年度末評価額" },
    { key: "cash", label: "現金の年度末残高" },
    { key: "loan", label: "借入の年度末残高", hint: "プラスの金額で入れます" },
]

/** 過去の年の実績（万円）を入れる。空欄の項目は資産の記録の自動集計を使い、記録が無ければ空欄のまま */
export function PastActualDialog({ target, onClose, onSave }: { target: PastTarget | null; onClose: () => void; onSave: (year: number, entry: LifePlanPastEntry) => Promise<boolean> }) {
    const [values, setValues] = React.useState<Record<PastEntryKey, string>>({ salary: "", otherIncome: "", income: "", expense: "", investment: "", cash: "", loan: "" })
    const [saving, setSaving] = React.useState(false)
    React.useEffect(() => {
        if (!target) return
        setValues({
            salary: yenToManInput(target.entry.salary ?? null),
            otherIncome: yenToManInput(target.entry.otherIncome ?? null),
            income: yenToManInput(target.entry.income ?? null),
            expense: yenToManInput(target.entry.expense ?? null),
            investment: yenToManInput(target.entry.investment ?? null),
            cash: yenToManInput(target.entry.cash ?? null),
            loan: yenToManInput(target.entry.loan ?? null),
        })
    }, [target])
    const save = async (entry: LifePlanPastEntry) => {
        if (!target) return
        setSaving(true)
        try {
            if (await onSave(target.year, entry)) onClose()
        } finally {
            setSaving(false)
        }
    }
    const submit = () => {
        const entry: LifePlanPastEntry = {}
        for (const key of PAST_ENTRY_KEYS) {
            if (values[key].trim() === "") continue
            const yen = manToYen(values[key])
            if (yen == null || yen < 0) return void fail("金額は0以上の数字（万円）で入力してください")
            entry[key] = yen
        }
        void save(entry)
    }
    const autoText = (key: PastEntryKey): string | undefined => {
        const v = key === "investment" || key === "cash" || key === "loan" ? target?.auto?.[key] : key === "salary" || key === "otherIncome" || key === "expense" ? target?.ledger?.[key] : null
        return v == null ? undefined : `自動集計: ${formatManYen(v)}`
    }
    return (
        <Dialog open={target != null} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>{target?.year}年度（{target?.year}年4月〜{target ? target.year + 1 : ""}年3月）の実績を入力</DialogTitle>
                    <DialogDescription>単位は万円です。入れた項目は資産の記録・家計簿の自動集計より優先します。空欄の項目は自動集計のままです</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-1 gap-3">
                    {PAST_FIELDS.map((f) => (
                        <Field key={f.key} label={f.label} hint={[autoText(f.key), f.hint].filter(Boolean).join("／") || undefined}>
                            <NumberInput value={values[f.key]} onChange={(v) => setValues((o) => ({ ...o, [f.key]: v }))} suffix="万円" decimal ariaLabel={`${f.label}（万円）`} />
                        </Field>
                    ))}
                </div>
                <DialogFooter className="gap-2">
                    {target && Object.keys(target.entry).length > 0 && (
                        <Button variant="ghost" className="sm:mr-auto" onClick={() => void save({})} disabled={saving}>
                            手入力を消す
                        </Button>
                    )}
                    <Button variant="outline" onClick={onClose} disabled={saving}>
                        キャンセル
                    </Button>
                    <Button onClick={submit} disabled={saving}>
                        {saving ? "保存中…" : "保存"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
