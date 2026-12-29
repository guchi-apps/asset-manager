"use client"

import * as React from "react"
import { Copy, Eye, EyeOff, FlaskConical, GripVertical, Loader2 } from "lucide-react"
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
} from "@dnd-kit/core"
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { getCategories, updateValuationSettingsAction } from "@/app/actions/categories"
import { testZaimFetchAction, type ValuationTestResult } from "@/app/actions/zaim"
import type { ValuationSourceKey } from "@/lib/zaim-match"
import { classifyUnmatchedItems, type LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"

/**
 * 取得元（Zaim・マネーフォワード ME）と、その名称の対応付け設定（`valuationAlias`・`moneyForwardAlias`。#2129）。
 *
 * もとは「評価額一括更新」画面の「表示設定」だった（#340で移設）。一括更新の手入力は
 * 使われなくなったが、**Zaimとの対応付けはこのダイアログにしか無い**ため、未対応の項目が
 * 並ぶ「データ取得状況」へ移してある。未対応の名称を見ながらその場で貼れる。
 *
 * 並び順（`valuationOrder`）は表示の都合ではなく、**同じZaim表示名を複数のカテゴリへ
 * 設定したときの割り当て順**を決める（旧NISA・新NISAの分割保有。docs/zaim-auto-sync.md）。
 */
interface ValuationCategory {
    id: number
    name: string
    valuationOrder: number | null
    isValuationTarget: boolean | null
    valuationAlias: string | null
    valuationSource: ValuationSourceKey
    moneyForwardAlias: string | null
}

type TestResults = { zaim: ValuationTestResult; moneyForward: ValuationTestResult }

export function ZaimSettingsDialog({
    open,
    onOpenChange,
    ledgerAccounts = [],
    onSaved,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** 家計簿の口座と対応付けたZaim名。テスト読み込みの「未対応」から除く（#2102） */
    ledgerAccounts?: LedgerAccountNameRef[]
    /** 保存後に呼ぶ。呼び出し側で画面を作り直す。 */
    onSaved?: () => void
}) {
    const [items, setItems] = React.useState<ValuationCategory[]>([])
    const [isLoading, setIsLoading] = React.useState(false)
    const [isSaving, setIsSaving] = React.useState(false)
    const [showHidden, setShowHidden] = React.useState(false)
    const [isTesting, setIsTesting] = React.useState(false)
    const [testResult, setTestResult] = React.useState<TestResults | null>(null)

    // 開くたびに読み直す。閉じているあいだに他の画面でカテゴリが増えていることがある。
    React.useEffect(() => {
        if (!open) {
            setShowHidden(false)
            setTestResult(null)
            return
        }

        let cancelled = false
        setIsLoading(true)
        getCategories()
            .then((categories) => {
                if (cancelled) return
                setItems(sortByValuationOrder(categories))
            })
            .catch((error) => {
                console.error("Fetch error:", error)
                if (!cancelled) toast.error("投資資産の取得に失敗しました")
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false)
            })

        return () => {
            cancelled = true
        }
    }, [open])

    const targetCount = items.filter((item) => item.isValuationTarget).length
    const hiddenCount = items.filter((item) => !item.isValuationTarget).length
    const visibleItems = showHidden ? items : items.filter((item) => item.isValuationTarget)

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
    )

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return

        setItems((current) => {
            const visible = showHidden ? current : current.filter((i) => i.isValuationTarget)
            const hidden = showHidden ? [] : current.filter((i) => !i.isValuationTarget)
            const oldIndex = visible.findIndex((i) => i.id === active.id)
            const newIndex = visible.findIndex((i) => i.id === over.id)
            return [...arrayMove(visible, oldIndex, newIndex), ...hidden]
        })
    }

    const toggleVisibility = (id: number) => {
        setItems((current) =>
            current.map((item) =>
                item.id === id ? { ...item, isValuationTarget: !item.isValuationTarget } : item
            )
        )
    }

    const updateItem = (id: number, patch: Partial<ValuationCategory>) => {
        setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)))
    }

    // 保存前の編集中の名称・取得元で対応付けを試す。DBへは書き込まない。
    const handleTestFetch = async () => {
        setIsTesting(true)
        try {
            const result = await testZaimFetchAction(
                items.map((item) => ({
                    id: item.id,
                    valuationAlias: item.valuationAlias?.trim() || null,
                    isValuationTarget: !!item.isValuationTarget,
                    valuationSource: item.valuationSource,
                    moneyForwardAlias: item.moneyForwardAlias?.trim() || null,
                }))
            )
            if (!result.success) {
                toast.error(result.error)
                setTestResult(null)
                return
            }
            if (result.zaim.success && result.zaim.freshness.empty) {
                toast.warning("Zaimの読み取り結果がまだありません")
            }
            setTestResult({ zaim: result.zaim, moneyForward: result.moneyForward })
        } finally {
            setIsTesting(false)
        }
    }

    const handleSave = async () => {
        setIsSaving(true)
        try {
            await updateValuationSettingsAction(
                items.map((item, index) => ({
                    id: item.id,
                    valuationOrder: index,
                    isValuationTarget: !!item.isValuationTarget,
                    valuationAlias: item.valuationAlias?.trim() || null,
                    valuationSource: item.valuationSource,
                    moneyForwardAlias: item.moneyForwardAlias?.trim() || null,
                }))
            )
            toast.success("対応付け設定を保存しました")
            onOpenChange(false)
            onSaved?.()
        } catch (error) {
            console.error("Save error:", error)
            toast.error("保存に失敗しました")
        } finally {
            setIsSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[80vh] flex flex-col overflow-y-auto sm:max-w-[560px]">
                <DialogHeader>
                    <DialogTitle>対応付け設定</DialogTitle>
                    <DialogDescription>
                        投資資産ごとに、評価額の取得元と、そこでの名前を設定します。
                    </DialogDescription>
                </DialogHeader>

                <details className="shrink-0 rounded-md border px-3 py-2 text-xs text-muted-foreground">
                    <summary className="cursor-pointer font-medium text-foreground">名前の書き方</summary>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4">
                        <li>名前を設定した投資資産だけを自動で取得します</li>
                        <li>口座の残高は「口座名」、証券口座の銘柄は「口座名/銘柄名」で書きます</li>
                        <li>
                            同じ銘柄を旧NISA・新NISAなどに分けているときは、両方に同じ名前を付けると、取得元の表示順に上から割り当てます
                        </li>
                        <li>
                            ME（マネーフォワード ME）は「金融機関/銘柄名」「金融機関/預金の名前」で書きます。金融機関名だけならその合計です
                        </li>
                        <li>カードやローンの残高は、MEの有料会員のときだけ読めます。「テスト読み込み」に出ることを確かめてからMEへ切り替えてください</li>
                    </ul>
                </details>

                <div className="flex min-h-8 shrink-0 items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                        投資資産 <span className="tabular-nums">{targetCount}</span>件
                    </h3>
                    {hiddenCount > 0 && (
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 text-xs"
                            onClick={() => setShowHidden((prev) => !prev)}
                        >
                            {showHidden ? "対象外を隠す" : `すべて表示する（対象外 ${hiddenCount}件）`}
                        </Button>
                    )}
                </div>

                <div className="flex-1 overflow-y-auto pr-2 -mr-2 min-h-24">
                    {isLoading ? (
                        <div className="flex h-40 items-center justify-center">
                            <Loader2 className="size-5 animate-spin text-muted-foreground" />
                        </div>
                    ) : (
                        <DndContext
                            sensors={sensors}
                            collisionDetection={closestCenter}
                            onDragEnd={handleDragEnd}
                        >
                            <SortableContext
                                items={visibleItems.map((item) => item.id)}
                                strategy={verticalListSortingStrategy}
                            >
                                <div className="space-y-2">
                                    {visibleItems.map((item) => (
                                        <ZaimSettingItem
                                            key={item.id}
                                            item={item}
                                            onToggle={() => toggleVisibility(item.id)}
                                            onChange={(patch) => updateItem(item.id, patch)}
                                        />
                                    ))}
                                </div>
                            </SortableContext>
                        </DndContext>
                    )}
                </div>

                {testResult && (
                    <div className="rounded-md border bg-muted/40 p-3 max-h-[25vh] overflow-y-auto text-xs space-y-4">
                        <TestSection title="Zaim" result={testResult.zaim} ledgerAccounts={ledgerAccounts} />
                        {/* MEの未対応はZaimで受け持つ口座も並ぶので、家計簿の口座では分けない */}
                        <TestSection title="マネーフォワード ME" result={testResult.moneyForward} />
                    </div>
                )}

                <DialogFooter className="shrink-0 pt-4 border-t sm:justify-between">
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={handleTestFetch}
                        disabled={isTesting || isLoading}
                    >
                        {isTesting ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                            <FlaskConical className="mr-2 h-4 w-4" />
                        )}
                        {isTesting ? "テスト中..." : "テスト読み込み"}
                    </Button>
                    <div className="grid grid-cols-2 gap-2 sm:flex">
                        <Button variant="outline" onClick={() => onOpenChange(false)}>
                            キャンセル
                        </Button>
                        <Button onClick={handleSave} disabled={isSaving || isLoading}>
                            {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            保存
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

/** `valuationOrder` の昇順。同値（既定の0）はID順で安定させる。 */
function sortByValuationOrder(categories: ValuationCategory[]): ValuationCategory[] {
    return [...categories].sort((a, b) => {
        const orderA = a.valuationOrder ?? 0
        const orderB = b.valuationOrder ?? 0
        if (orderA !== orderB) return orderA - orderB
        return a.id - b.id
    })
}

/** テスト読み込みの結果（取得元1つぶん） */
function TestSection({
    title,
    result,
    ledgerAccounts = [],
}: {
    title: string
    result: ValuationTestResult
    ledgerAccounts?: LedgerAccountNameRef[]
}) {
    if (!result.success) {
        return (
            <div>
                <div className="font-semibold">{title}</div>
                <p className="text-muted-foreground">{result.error}</p>
            </div>
        )
    }
    // 家計簿の口座で管理しているものは投資資産への対応付けが要らないので、未対応に並べない（#2102）
    const { unmatched, ledger: ledgerManaged } = classifyUnmatchedItems(
        result.unmatched,
        (name) => name,
        ledgerAccounts
    )

    return (
        <div className="space-y-3">
            <div className="font-semibold">{title}</div>
            {result.warning && <p className="text-amber-600 dark:text-amber-500">{result.warning}</p>}
            <div>
                <div className="font-medium mb-1">反映される投資資産（{result.entries.length}件）</div>
                {result.entries.length === 0 ? (
                    <p className="text-muted-foreground">一致した項目がありません。</p>
                ) : (
                    <ul className="space-y-1">
                        {result.entries.map((entry) => (
                            <li key={entry.categoryId} className="flex justify-between gap-2">
                                <span className="min-w-0">
                                    <span className="font-medium">{entry.categoryName}</span>
                                    <span className="text-muted-foreground">
                                        {" ← "}
                                        {entry.sources.join(" + ")}
                                    </span>
                                </span>
                                <span className="tabular-nums whitespace-nowrap">
                                    ¥{entry.amount.toLocaleString()}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div>
                <div className="font-medium mb-1">未対応（{unmatched.length}件）</div>
                {unmatched.length === 0 ? (
                    <p className="text-muted-foreground">すべて対応付けできています。</p>
                ) : (
                    <ul className="space-y-1">
                        {unmatched.map(({ item: name }, index) => (
                            <li key={`${name}-${index}`} className="flex items-center justify-between gap-2">
                                <span className="font-mono min-w-0 break-all">{name}</span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 shrink-0"
                                    title="コピー"
                                    onClick={() => {
                                        navigator.clipboard.writeText(name)
                                        toast.success("コピーしました")
                                    }}
                                >
                                    <Copy className="h-3 w-3" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                {ledgerManaged.length > 0 && (
                    <p className="mt-2 text-muted-foreground">
                        ほかに家計簿の口座で管理中のものが{ledgerManaged.length}件あります（対応付けは不要）
                    </p>
                )}
            </div>
        </div>
    )
}

function ZaimSettingItem({
    item,
    onToggle,
    onChange,
}: {
    item: ValuationCategory
    onToggle: () => void
    onChange: (patch: Partial<ValuationCategory>) => void
}) {
    const isMoneyForward = item.valuationSource === "MONEYFORWARD"
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: item.id,
    })

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 50 : "auto",
        position: "relative" as const,
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            className={`rounded-lg border bg-card ${isDragging ? "shadow-md ring-2 ring-primary/20" : ""} ${!item.isValuationTarget ? "opacity-60 bg-muted/50" : ""}`}
        >
            <div className="flex items-center gap-3 p-3">
                <div
                    {...attributes}
                    {...listeners}
                    className="cursor-grab active:cursor-grabbing p-1 text-muted-foreground hover:text-foreground"
                >
                    <GripVertical className="h-4 w-4" />
                </div>

                <div className="flex-1 min-w-0">
                    <div className="font-medium text-sm truncate">{item.name}</div>
                </div>

                <Button
                    variant="ghost"
                    size="icon"
                    className={`h-8 w-8 shrink-0 ${item.isValuationTarget ? "text-primary" : "text-muted-foreground"}`}
                    onClick={onToggle}
                >
                    {item.isValuationTarget ? (
                        <Eye className="h-4 w-4" />
                    ) : (
                        <EyeOff className="h-4 w-4" />
                    )}
                </Button>
            </div>

            {item.isValuationTarget && (
                <div className="flex items-center gap-2 px-3 pb-3 pt-0">
                    <div role="group" aria-label={`${item.name}の取得元`} className="flex shrink-0 rounded-md border p-0.5">
                        {(["ZAIM", "MONEYFORWARD"] as const).map((source) => (
                            <button
                                key={source}
                                type="button"
                                aria-pressed={item.valuationSource === source}
                                onClick={() => onChange({ valuationSource: source })}
                                className={`rounded px-2 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${item.valuationSource === source ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                            >
                                {source === "ZAIM" ? "Zaim" : "ME"}
                            </button>
                        ))}
                    </div>
                    <Input
                        className="h-8 min-w-0 text-xs"
                        placeholder={isMoneyForward ? "MEでの名前（例: SBI証券/オルカン）" : "Zaimでの名前（例: SBI証券/オルカン）"}
                        value={(isMoneyForward ? item.moneyForwardAlias : item.valuationAlias) ?? ""}
                        onChange={(e) =>
                            onChange(
                                isMoneyForward
                                    ? { moneyForwardAlias: e.target.value || null }
                                    : { valuationAlias: e.target.value || null }
                            )
                        }
                    />
                </div>
            )}
        </div>
    )
}
