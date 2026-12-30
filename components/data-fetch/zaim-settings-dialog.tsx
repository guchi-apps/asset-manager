"use client"

import * as React from "react"
import { ArrowLeft, Eye, EyeOff, FlaskConical, GripVertical, Loader2 } from "lucide-react"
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
import { Textarea } from "@/components/ui/textarea"
import { getCategories, updateValuationSettingsAction } from "@/app/actions/categories"
import { testZaimFetchAction } from "@/app/actions/zaim"
import type { ValuationSourceKey } from "@/lib/zaim-match"
import type { LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"
import { activeAlias, SOURCE_LABELS } from "@/lib/valuation-test-view"
import { FilterChips, TestResultView, type TestResults } from "./test-result-view"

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

type ListFilter = "all" | ValuationSourceKey | "unnamed" | "excluded"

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
    // 絞り込みは押した時点の資産を固定する。入力や取得元の切り替えの途中でカードが消えないように
    const [filter, setFilter] = React.useState<{ key: ListFilter; ids: Set<number> }>({ key: "all", ids: new Set() })
    const [isTesting, setIsTesting] = React.useState(false)
    const [testResult, setTestResult] = React.useState<TestResults | null>(null)

    // 開くたびに読み直す。閉じているあいだに他の画面でカテゴリが増えていることがある。
    React.useEffect(() => {
        if (!open) {
            setFilter({ key: "all", ids: new Set() })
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

    const matchesFilter = (item: ValuationCategory, key: ListFilter) => {
        if (key === "excluded") return !item.isValuationTarget
        if (!item.isValuationTarget) return false
        if (key === "all") return true
        if (key === "unnamed") return !activeAlias(item)
        return item.valuationSource === key
    }
    const countOf = (key: ListFilter) => items.filter((item) => matchesFilter(item, key)).length
    const visibleItems =
        filter.key === "all"
            ? items.filter((item) => item.isValuationTarget)
            : items.filter((item) => filter.ids.has(item.id))
    const selectFilter = (key: ListFilter) =>
        setFilter({ key, ids: new Set(items.filter((item) => matchesFilter(item, key)).map((item) => item.id)) })
    // 並び順は同名の行の割り当て順に使うため、絞り込んでいる間は並べ替えない
    const canSort = filter.key === "all"

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
    )

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return

        setItems((current) => {
            const visible = current.filter((i) => i.isValuationTarget)
            const hidden = current.filter((i) => !i.isValuationTarget)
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
            <DialogContent className="flex h-[90dvh] max-h-[90dvh] flex-col overflow-y-auto sm:max-w-[720px]">
                <DialogHeader>
                    <DialogTitle>{testResult ? "テスト読み込みの結果" : "対応付け設定"}</DialogTitle>
                    <DialogDescription>
                        {testResult
                            ? "保存はしていません。"
                            : "投資資産ごとに、評価額の取得元と、そこでの名前を設定します。"}
                    </DialogDescription>
                </DialogHeader>

                {testResult ? (
                    <TestResultView items={items} results={testResult} ledgerAccounts={ledgerAccounts} />
                ) : (
                    <>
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

                        <FilterChips
                            label="一覧の絞り込み"
                            value={filter.key}
                            onChange={selectFilter}
                            options={[
                                { key: "all", label: "すべて", count: countOf("all") },
                                { key: "ZAIM", label: "Zaim", count: countOf("ZAIM") },
                                { key: "MONEYFORWARD", label: "ME", count: countOf("MONEYFORWARD") },
                                { key: "unnamed", label: "名前未設定", count: countOf("unnamed") },
                                { key: "excluded", label: "対象外", count: countOf("excluded") },
                            ]}
                        />

                        <div className="-mr-2 min-h-40 flex-1 overflow-y-auto pr-2">
                            {isLoading ? (
                                <div className="flex h-40 items-center justify-center">
                                    <Loader2 className="size-5 animate-spin text-muted-foreground" />
                                </div>
                            ) : visibleItems.length === 0 ? (
                                <p className="py-6 text-center text-xs text-muted-foreground">該当する投資資産はありません</p>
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
                                                    canSort={canSort}
                                                    onToggle={() => toggleVisibility(item.id)}
                                                    onChange={(patch) => updateItem(item.id, patch)}
                                                />
                                            ))}
                                        </div>
                                    </SortableContext>
                                </DndContext>
                            )}
                        </div>
                    </>
                )}

                <DialogFooter className="shrink-0 border-t pt-4 sm:justify-between">
                    {testResult ? (
                        <Button type="button" variant="secondary" onClick={() => setTestResult(null)}>
                            <ArrowLeft className="mr-2 h-4 w-4" />
                            設定に戻る
                        </Button>
                    ) : (
                        <Button type="button" variant="secondary" onClick={handleTestFetch} disabled={isTesting || isLoading}>
                            {isTesting ? (
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            ) : (
                                <FlaskConical className="mr-2 h-4 w-4" />
                            )}
                            {isTesting ? "テスト中..." : "テスト読み込み"}
                        </Button>
                    )}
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

const SOURCE_STYLES: Record<ValuationSourceKey, { active: string; label: string; border: string }> = {
    ZAIM: {
        active: "bg-emerald-700 text-white",
        label: "text-emerald-700 dark:text-emerald-400",
        border: "border-emerald-700 dark:border-emerald-500",
    },
    MONEYFORWARD: {
        active: "bg-blue-700 text-white",
        label: "text-blue-700 dark:text-blue-400",
        border: "border-blue-700 dark:border-blue-500",
    },
}

function ZaimSettingItem({
    item,
    canSort,
    onToggle,
    onChange,
}: {
    item: ValuationCategory
    canSort: boolean
    onToggle: () => void
    onChange: (patch: Partial<ValuationCategory>) => void
}) {
    const source = item.valuationSource
    const isMoneyForward = source === "MONEYFORWARD"
    const style_ = SOURCE_STYLES[source]
    const otherSource: ValuationSourceKey = isMoneyForward ? "ZAIM" : "MONEYFORWARD"
    const otherAlias = (isMoneyForward ? item.valuationAlias : item.moneyForwardAlias)?.trim()
    const inputId = `valuation-alias-${item.id}`
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: item.id,
        disabled: !canSort,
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
            className={`rounded-lg border bg-card p-3 ${isDragging ? "shadow-md ring-2 ring-primary/20" : ""} ${!item.isValuationTarget ? "bg-muted/50 opacity-60" : ""}`}
        >
            <div className="flex items-center gap-2">
                {canSort && (
                    <div
                        {...attributes}
                        {...listeners}
                        className="cursor-grab p-1 text-muted-foreground hover:text-foreground active:cursor-grabbing"
                    >
                        <GripVertical className="h-4 w-4" />
                    </div>
                )}

                <div className="min-w-0 flex-1 break-words text-sm font-semibold">{item.name}</div>

                {item.isValuationTarget && (
                    <div role="group" aria-label={`${item.name}の取得元`} className="flex shrink-0 rounded-md border p-0.5">
                        {(["ZAIM", "MONEYFORWARD"] as const).map((key) => (
                            <button
                                key={key}
                                type="button"
                                aria-pressed={source === key}
                                onClick={() => onChange({ valuationSource: key })}
                                className={`rounded px-2.5 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${source === key ? SOURCE_STYLES[key].active : "text-muted-foreground"}`}
                            >
                                {SOURCE_LABELS[key]}
                            </button>
                        ))}
                    </div>
                )}

                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={item.isValuationTarget ? `${item.name}を対象外にする` : `${item.name}を対象にする`}
                    className={`h-8 w-8 shrink-0 ${item.isValuationTarget ? "text-primary" : "text-muted-foreground"}`}
                    onClick={onToggle}
                >
                    {item.isValuationTarget ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </Button>
            </div>

            {item.isValuationTarget && (
                <div className="mt-2">
                    <label htmlFor={inputId} className={`text-[11px] font-semibold ${style_.label}`}>
                        {SOURCE_LABELS[source]}での名前（この名前で取得します）
                    </label>
                    <AliasInput
                        key={source}
                        id={inputId}
                        className={style_.border}
                        placeholder="例: SBI証券/オルカン"
                        value={(isMoneyForward ? item.moneyForwardAlias : item.valuationAlias) ?? ""}
                        onChange={(value) =>
                            onChange(
                                isMoneyForward
                                    ? { moneyForwardAlias: value || null }
                                    : { valuationAlias: value || null }
                            )
                        }
                    />
                    {otherAlias && (
                        <p className="mt-1.5 break-all text-[11px] text-muted-foreground">
                            {SOURCE_LABELS[otherSource]}側の登録：{otherAlias}
                            <br />
                            取り込む値には使いません。同じ名前をほかの資産へ合算しないために使います
                        </p>
                    )}
                </div>
            )}
        </div>
    )
}

/** 長い名前も全文が読めるよう、中身の行数に合わせて高さが伸びる1行入力 */
function AliasInput({
    value,
    onChange,
    className,
    ...props
}: Omit<React.ComponentProps<"textarea">, "value" | "onChange"> & {
    value: string
    onChange: (value: string) => void
}) {
    const ref = React.useRef<HTMLTextAreaElement>(null)

    React.useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        const resize = () => {
            element.style.height = "auto"
            element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
        }
        resize()
        // 画面の回転やダイアログの幅の変化で折り返しが変わる
        let width = element.clientWidth
        const observer = new ResizeObserver(() => {
            if (element.clientWidth === width) return
            width = element.clientWidth
            resize()
        })
        observer.observe(element)
        return () => observer.disconnect()
    }, [value])

    return (
        <Textarea
            {...props}
            ref={ref}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ""))}
            onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault()
            }}
            className={`mt-0.5 min-h-9 resize-none overflow-hidden break-all border-[1.5px] px-2.5 py-1.5 ${className ?? ""}`}
        />
    )
}
