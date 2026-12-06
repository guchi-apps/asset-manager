"use client"

import * as React from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { formatManYen, LIFE_PLAN_LIMITS, manToYen, yenToManInput, type LifePlanEvent, type LifePlanStream } from "@/lib/life-plan"
import { cn } from "@/lib/utils"

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1">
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
}: {
    value: string
    onChange: (value: string) => void
    suffix?: string
    decimal?: boolean
    placeholder?: string
}) {
    return (
        <div className="flex items-center gap-1.5">
            <Input
                type="text"
                inputMode={decimal ? "decimal" : "numeric"}
                value={value}
                placeholder={placeholder}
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

export interface PremiseValues {
    birthYear: number | null
    retirementAge: number | null
    endAge: number
    currentAssets: number | null
    returnRate: number
    inflationRate: number
}

/** 前提（生年・退職年齢・何歳まで・現在の資産・利回り・物価上昇率）の編集 */
export function PremiseDialog({
    open,
    onOpenChange,
    initial,
    actualAssets,
    onSave,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    initial: PremiseValues
    actualAssets: number | null
    onSave: (values: PremiseValues) => Promise<boolean>
}) {
    const [birthYear, setBirthYear] = React.useState("")
    const [retirementAge, setRetirementAge] = React.useState("")
    const [endAge, setEndAge] = React.useState("")
    const [assets, setAssets] = React.useState("")
    const [returnRate, setReturnRate] = React.useState("")
    const [inflationRate, setInflationRate] = React.useState("")
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        if (!open) return
        setBirthYear(initial.birthYear != null ? String(initial.birthYear) : "")
        setRetirementAge(initial.retirementAge != null ? String(initial.retirementAge) : "")
        setEndAge(String(initial.endAge))
        setAssets(yenToManInput(initial.currentAssets))
        setReturnRate(String(initial.returnRate))
        setInflationRate(String(initial.inflationRate))
    }, [open, initial])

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
        if (assets.trim() !== "" && assetsYen == null) return void toast.error("現在の金融資産は数字で入力してください")
        if (ret == null || infl == null || Number.isNaN(ret) || Number.isNaN(infl)) return void toast.error("利回り・物価上昇率は数字で入力してください")
        if ([ret, infl].some((v) => v < LIFE_PLAN_LIMITS.minRate || v > LIFE_PLAN_LIMITS.maxRate)) {
            return void toast.error(`利回り・物価上昇率は${LIFE_PLAN_LIMITS.minRate}〜${LIFE_PLAN_LIMITS.maxRate}%で入力してください`)
        }
        setSaving(true)
        try {
            const ok = await onSave({ birthYear: birth, retirementAge: retire, endAge: end, currentAssets: assetsYen, returnRate: ret, inflationRate: infl })
            if (ok) onOpenChange(false)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-lg">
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
                        label="現在の金融資産"
                        hint={
                            actualAssets != null ? (
                                <ActualLink label={`投資資産・口座の残高: ${formatManYen(actualAssets)}`} onUse={() => setAssets(yenToManInput(actualAssets))} />
                            ) : (
                                "空欄なら投資資産・口座の残高を使います"
                            )
                        }
                    >
                        <NumberInput value={assets} onChange={setAssets} suffix="万円" decimal placeholder="空欄なら実績" />
                    </Field>
                    <Field label="運用利回り（年）">
                        <NumberInput value={returnRate} onChange={setReturnRate} suffix="%" decimal />
                    </Field>
                    <Field label="物価上昇率（年）" hint="支出の計画にだけ掛けます">
                        <NumberInput value={inflationRate} onChange={setInflationRate} suffix="%" decimal />
                    </Field>
                </div>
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

export type StreamKind = "incomes" | "expenses"

/** 収入・支出の計画（名前・年額・何歳から何歳まで）の追加・編集 */
export function StreamDialog({
    kind,
    target,
    onClose,
    defaultFromAge,
    defaultToAge,
    actualAnnual,
    actualLabel,
    onSave,
    onDelete,
}: {
    kind: StreamKind
    /** 編集する行。新規なら null。ダイアログを閉じているときは undefined */
    target: LifePlanStream | null | undefined
    onClose: () => void
    defaultFromAge: number
    defaultToAge: number
    actualAnnual: number | null
    actualLabel: string
    onSave: (stream: LifePlanStream) => Promise<boolean>
    onDelete: (id: string) => Promise<boolean>
}) {
    const open = target !== undefined
    const [name, setName] = React.useState("")
    const [amount, setAmount] = React.useState("")
    const [fromAge, setFromAge] = React.useState("")
    const [toAge, setToAge] = React.useState("")
    const [saving, setSaving] = React.useState(false)
    const [confirming, setConfirming] = React.useState(false)
    const label = kind === "incomes" ? "収入" : "支出"

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? "")
        setAmount(target ? yenToManInput(target.amount) : "")
        setFromAge(String(target?.fromAge ?? defaultFromAge))
        setToAge(String(target?.toAge ?? defaultToAge))
    }, [target, defaultFromAge, defaultToAge])

    const handleSave = async () => {
        const trimmed = name.trim()
        const yen = manToYen(amount)
        const from = parseInteger(fromAge)
        const to = parseInteger(toAge)
        if (!trimmed) return void toast.error("名前を入力してください")
        if (yen == null || yen < 0) return void toast.error("年額は0以上の数字で入力してください")
        if (from == null || to == null || Number.isNaN(from) || Number.isNaN(to)) return void toast.error("年齢は整数で入力してください")
        if (from > to) return void toast.error("終わりの年齢は始まりの年齢以上にしてください")
        setSaving(true)
        try {
            const ok = await onSave({
                id: target?.id ?? `${kind === "incomes" ? "i" : "x"}${Date.now().toString(36)}`,
                name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength),
                amount: yen,
                fromAge: from,
                toAge: to,
            })
            if (ok) onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{target ? `${label}の計画を編集` : `${label}の計画を追加`}</DialogTitle>
                        <DialogDescription>
                            {kind === "incomes" ? "給与は手取りで入れます。年金・再雇用なども行を分けて入れます" : "物価上昇率を毎年掛けて試算します"}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="grid grid-cols-2 gap-3">
                        <div className="col-span-2">
                            <Field label="名前">
                                <Input
                                    value={name}
                                    maxLength={LIFE_PLAN_LIMITS.maxNameLength}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder={kind === "incomes" ? "例: 給与（手取り）" : "例: 生活費"}
                                    className="h-9"
                                />
                            </Field>
                        </div>
                        <div className="col-span-2">
                            <Field
                                label="年額"
                                hint={actualAnnual != null ? <ActualLink label={`${actualLabel}: 年 ${formatManYen(actualAnnual)}`} onUse={() => setAmount(yenToManInput(actualAnnual))} /> : undefined}
                            >
                                <NumberInput value={amount} onChange={setAmount} suffix="万円/年" decimal />
                            </Field>
                        </div>
                        <Field label="何歳から">
                            <NumberInput value={fromAge} onChange={setFromAge} suffix="歳" />
                        </Field>
                        <Field label="何歳まで">
                            <NumberInput value={toAge} onChange={setToAge} suffix="歳" />
                        </Field>
                    </div>
                    <DialogFooter className="gap-2">
                        {target && (
                            <Button variant="ghost" className="text-destructive sm:mr-auto" onClick={() => setConfirming(true)} disabled={saving}>
                                削除
                            </Button>
                        )}
                        <Button variant="outline" onClick={onClose} disabled={saving}>
                            キャンセル
                        </Button>
                        <Button onClick={handleSave} disabled={saving}>
                            {saving ? "保存中…" : "保存"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={confirming}
                onOpenChange={setConfirming}
                title={`${label}の計画を削除しますか？`}
                description={`「${target?.name ?? ""}」を計画から外します。`}
                onConfirm={async () => {
                    if (target && (await onDelete(target.id))) onClose()
                }}
            />
        </>
    )
}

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
    const open = target !== undefined
    const [name, setName] = React.useState("")
    const [age, setAge] = React.useState("")
    const [direction, setDirection] = React.useState<"out" | "in">("out")
    const [amount, setAmount] = React.useState("")
    const [saving, setSaving] = React.useState(false)
    const [confirming, setConfirming] = React.useState(false)

    React.useEffect(() => {
        if (target === undefined) return
        setName(target?.name ?? "")
        setAge(String(target?.age ?? defaultAge))
        setDirection(target && target.amount > 0 ? "in" : "out")
        setAmount(target ? yenToManInput(Math.abs(target.amount)) : "")
    }, [target, defaultAge])

    const ageNumber = parseInteger(age)
    const yearHint = birthYear != null && ageNumber != null && !Number.isNaN(ageNumber) ? `${birthYear + ageNumber}年` : undefined

    const handleSave = async () => {
        const trimmed = name.trim()
        const yen = manToYen(amount)
        if (!trimmed) return void toast.error("名前を入力してください")
        if (ageNumber == null || Number.isNaN(ageNumber) || ageNumber < 0 || ageNumber > LIFE_PLAN_LIMITS.maxAge) {
            return void toast.error(`年齢は0〜${LIFE_PLAN_LIMITS.maxAge}の整数で入力してください`)
        }
        if (yen == null || yen <= 0) return void toast.error("金額は0より大きい数字で入力してください")
        setSaving(true)
        try {
            const ok = await onSave({
                id: target?.id ?? `e${Date.now().toString(36)}`,
                name: trimmed.slice(0, LIFE_PLAN_LIMITS.maxNameLength),
                age: ageNumber,
                amount: direction === "in" ? yen : -yen,
            })
            if (ok) onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{target ? "ライフイベントを編集" : "ライフイベントを追加"}</DialogTitle>
                        <DialogDescription>住宅購入・車の買い替え・退職金など、その年だけの出入りを入れます</DialogDescription>
                    </DialogHeader>
                    <div className="grid grid-cols-2 gap-3">
                        <div className="col-span-2">
                            <Field label="名前">
                                <Input
                                    value={name}
                                    maxLength={LIFE_PLAN_LIMITS.maxNameLength}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder="例: 住宅購入（頭金）"
                                    className="h-9"
                                />
                            </Field>
                        </div>
                        <Field label="何歳で" hint={yearHint}>
                            <NumberInput value={age} onChange={setAge} suffix="歳" />
                        </Field>
                        <Field label="出入り">
                            <div className="flex h-9 rounded-md border p-0.5 text-xs" role="group" aria-label="出入り">
                                {(
                                    [
                                        ["out", "支出"],
                                        ["in", "収入"],
                                    ] as const
                                ).map(([value, text]) => (
                                    <button
                                        key={value}
                                        type="button"
                                        aria-pressed={direction === value}
                                        onClick={() => setDirection(value)}
                                        className={cn("flex-1 rounded px-2", direction === value ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}
                                    >
                                        {text}
                                    </button>
                                ))}
                            </div>
                        </Field>
                        <div className="col-span-2">
                            <Field label="金額">
                                <NumberInput value={amount} onChange={setAmount} suffix="万円" decimal />
                            </Field>
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        {target && (
                            <Button variant="ghost" className="text-destructive sm:mr-auto" onClick={() => setConfirming(true)} disabled={saving}>
                                削除
                            </Button>
                        )}
                        <Button variant="outline" onClick={onClose} disabled={saving}>
                            キャンセル
                        </Button>
                        <Button onClick={handleSave} disabled={saving}>
                            {saving ? "保存中…" : "保存"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={confirming}
                onOpenChange={setConfirming}
                title="ライフイベントを削除しますか？"
                description={`「${target?.name ?? ""}」を計画から外します。`}
                onConfirm={async () => {
                    if (target && (await onDelete(target.id))) onClose()
                }}
            />
        </>
    )
}
