"use client"

import * as React from "react"
import { ArrowUpDown, ChevronDown, GripVertical, Loader2 } from "lucide-react"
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
import { Textarea } from "@/components/ui/textarea"
import { formatYen } from "@/components/ledger/format"
import { getCategories, updateValuationSettingsAction } from "@/app/actions/categories"
import { getValuationSourcesAction, type ValuationSourceResult } from "@/app/actions/zaim"
import { buildZaimAliasTargets, resolveEntriesForSource, type ValuationSourceKey } from "@/lib/zaim-match"
import { classifyUnmatchedItems, type LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"
import {
    activeAlias,
    buildTestRows,
    hasAliasName,
    isOptionUsedBy,
    listSourceOptions,
    SOURCE_LABELS,
    toggleSourceOption,
    type SourceOption,
    type TestViewSourceResult,
} from "@/lib/valuation-test-view"
import { describeZaimFreshness } from "@/lib/zaim-freshness"
import { CountBadge, OptionButton } from "./list-ui"

/**
 * 投資資産の取得元（Zaim・マネーフォワード ME）と、そこでの名前の設定（`valuationAlias`・`moneyForwardAlias`。
 * #2129・#2171）。開いた時点で取得内容を読み、編集中の名前で反映される金額をその場で出す。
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

type Sources = Record<ValuationSourceKey, ValuationSourceResult>

const SOURCE_STYLES: Record<ValuationSourceKey, { active: string; tag: string }> = {
    ZAIM: {
        active: "bg-emerald-700 text-white",
        tag: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
    },
    MONEYFORWARD: {
        active: "bg-blue-700 text-white",
        tag: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
    },
}

const aliasKeyOf = (source: ValuationSourceKey) => (source === "MONEYFORWARD" ? "moneyForwardAlias" : "valuationAlias")

export function ValuationSettings({ onDone }: { onDone: () => void }) {
    const original = React.useRef<ValuationCategory[]>([])
    const [items, setItems] = React.useState<ValuationCategory[] | null>(null)
    const [sources, setSources] = React.useState<Sources | null>(null)
    const [ledgerAccounts, setLedgerAccounts] = React.useState<LedgerAccountNameRef[]>([])
    const [sourceError, setSourceError] = React.useState<string | null>(null)
    const [isSaving, setIsSaving] = React.useState(false)
    // 絞り込みは押した時点の資産を固定する。入力や取得元の切り替えの途中で行が消えないように
    const [filter, setFilter] = React.useState<{ key: ListFilter; ids: Set<number> }>({ key: "all", ids: new Set() })
    const [openId, setOpenId] = React.useState<number | null>(null)
    const [sorting, setSorting] = React.useState(false)

    React.useEffect(() => {
        let cancelled = false
        getCategories()
            .then((categories) => {
                if (cancelled) return
                original.current = sortByValuationOrder(categories)
                setItems(original.current)
            })
            .catch((error) => {
                console.error("Fetch error:", error)
                if (!cancelled) toast.error("投資資産の取得に失敗しました")
            })
        getValuationSourcesAction()
            .then((result) => {
                if (cancelled) return
                if (!result.success) {
                    setSourceError(result.error)
                    return
                }
                setSources({ ZAIM: result.zaim, MONEYFORWARD: result.moneyForward })
                setLedgerAccounts(result.ledgerAccounts)
            })
            .catch((error) => {
                console.error("Fetch error:", error)
                if (!cancelled) setSourceError("取得元から受け取れませんでした")
            })
        return () => {
            cancelled = true
        }
    }, [])

    // 編集中の名前・取得元で、どの資産へいくら反映されるかを出す（DBへは書き込まない）
    const rows = React.useMemo(() => {
        if (!items || !sources) return null
        const targets = buildZaimAliasTargets(
            items.map((item) => ({ ...item, isValuationTarget: !!item.isValuationTarget })),
            items
        )
        const resolve = (source: ValuationSourceKey): TestViewSourceResult => {
            const result = sources[source]
            if (!result.success) return result
            return { success: true, freshness: result.freshness, ...resolveEntriesForSource(targets, result.snapshot, source) }
        }
        const built = buildTestRows(items, { ZAIM: resolve("ZAIM"), MONEYFORWARD: resolve("MONEYFORWARD") })
        return {
            reflected: new Map(built.reflected.map((row) => [row.id, row.entry.amount])),
            reasons: new Map(built.notReflected.map((row) => [row.id, row.reason])),
        }
    }, [items, sources])

    const options = React.useMemo(() => {
        const list = (source: ValuationSourceKey) => {
            const result = sources?.[source]
            return result?.success ? listSourceOptions(result.snapshot) : []
        }
        return { ZAIM: list("ZAIM"), MONEYFORWARD: list("MONEYFORWARD") }
    }, [sources])

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
    )

    if (!items) {
        return (
            <div className="flex h-40 items-center justify-center">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
            </div>
        )
    }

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
    const selectFilter = (key: ListFilter) => {
        // 並び順は同名の行の割り当て順に使うため、絞り込んでいる間は並べ替えない
        setSorting(false)
        setOpenId(null)
        setFilter({ key, ids: new Set(items.filter((item) => matchesFilter(item, key)).map((item) => item.id)) })
    }

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return

        setItems((current) => {
            if (!current) return current
            const visible = current.filter((i) => i.isValuationTarget)
            const hidden = current.filter((i) => !i.isValuationTarget)
            const oldIndex = visible.findIndex((i) => i.id === active.id)
            const newIndex = visible.findIndex((i) => i.id === over.id)
            return [...arrayMove(visible, oldIndex, newIndex), ...hidden]
        })
    }

    const updateItem = (id: number, patch: Partial<ValuationCategory>) => {
        setItems((current) => current?.map((item) => (item.id === id ? { ...item, ...patch } : item)) ?? null)
    }

    const handleSave = async () => {
        setIsSaving(true)
        try {
            const orderChanged = items.some((item, index) => item.id !== original.current[index]?.id)
            const result = await updateValuationSettingsAction(
                items.map((item, index) => ({
                    item, index,
                })).filter(({ item, index }) => orderChanged || item !== original.current[index]).map(({ item, index }) => ({
                    id: item.id,
                    valuationOrder: orderChanged ? index : item.valuationOrder ?? 0,
                    isValuationTarget: !!item.isValuationTarget,
                    valuationAlias: item.valuationAlias?.trim() || null,
                    valuationSource: item.valuationSource,
                    moneyForwardAlias: item.moneyForwardAlias?.trim() || null,
                }))
            )
            if (!result.success) {
                toast.error(("error" in result && result.error) || "保存に失敗しました")
                return
            }
            toast.success("投資資産の取得元を保存しました")
            onDone()
        } catch (error) {
            console.error("Save error:", error)
            toast.error("保存に失敗しました")
        } finally {
            setIsSaving(false)
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div role="group" aria-label="一覧の絞り込み" className="flex flex-wrap items-center gap-1.5">
                {(
                    [
                        ["all", "すべて"],
                        ["ZAIM", "Zaim"],
                        ["MONEYFORWARD", "ME"],
                        ["unnamed", "名前未設定"],
                        ["excluded", "対象外"],
                    ] as const
                ).map(([key, label]) => (
                    <button
                        key={key}
                        type="button"
                        aria-pressed={filter.key === key}
                        onClick={() => selectFilter(key)}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${filter.key === key ? "border-foreground bg-foreground text-background" : ""}`}
                    >
                        {label} <span className="tabular-nums">{countOf(key)}</span>
                    </button>
                ))}
                {filter.key === "all" && (
                    <Button
                        variant={sorting ? "secondary" : "ghost"}
                        size="sm"
                        className="ml-auto h-8"
                        aria-pressed={sorting}
                        onClick={() => {
                            setSorting(!sorting)
                            setOpenId(null)
                        }}
                    >
                        <ArrowUpDown />
                        並べ替え
                    </Button>
                )}
            </div>

            <div className="px-1 text-xs text-muted-foreground">
                {sourceError && <p className="text-amber-700 dark:text-amber-400">{sourceError}</p>}
                {!sources && !sourceError && <p>取得内容を読み込んでいます...</p>}
                {sources &&
                    (["ZAIM", "MONEYFORWARD"] as const).map((source) => {
                        const result = sources[source]
                        if (!result.success) {
                            return <p key={source} className="text-amber-700 dark:text-amber-400">{result.error}</p>
                        }
                        const freshness = describeZaimFreshness(result.freshness, SOURCE_LABELS[source])
                        return (
                            <React.Fragment key={source}>
                                <p className={freshness.warn ? "text-amber-700 dark:text-amber-400" : undefined}>{freshness.label}</p>
                                {result.warning && <p className="text-amber-700 dark:text-amber-400">{result.warning}</p>}
                            </React.Fragment>
                        )
                    })}
            </div>

            <details className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">名前の書き方</summary>
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    <li>名前を設定した投資資産だけを自動で取得します</li>
                    <li>口座の残高は「口座名」、証券口座の銘柄は「口座名/銘柄名」で書きます</li>
                    <li>同じ銘柄が旧NISA・新NISAなどで複数行あるときは、「1行目」「2行目」の候補を選ぶと「口座名/銘柄名#1」の形で1行ずつ指定できます（番号は取得元の表示順です）</li>
                    <li>同じ取得元の複数の資産に番号なしの同じ名前を付けると、上から順に割り当てます（順は「並べ替え」で変えます）</li>
                    <li>ME（マネーフォワード ME）は「金融機関/銘柄名」「金融機関/預金の名前」で書きます。金融機関名だけならその合計です</li>
                    <li>カードやローンの残高は、MEの有料会員のときだけ読めます</li>
                </ul>
            </details>

            {visibleItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">該当する投資資産はありません</p>
            ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext items={visibleItems.map((item) => item.id)} strategy={verticalListSortingStrategy}>
                        <div className="flex flex-col divide-y rounded-xl border bg-card">
                            {visibleItems.map((item) => (
                                <ValuationRow
                                    key={item.id}
                                    item={item}
                                    items={items}
                                    sorting={sorting}
                                    open={openId === item.id}
                                    onToggleOpen={() => setOpenId(openId === item.id ? null : item.id)}
                                    amount={rows?.reflected.get(item.id)}
                                    reason={rows?.reasons.get(item.id)}
                                    options={options[item.valuationSource]}
                                    ledgerAccounts={item.valuationSource === "ZAIM" ? ledgerAccounts : []}
                                    onChange={(patch) => updateItem(item.id, patch)}
                                />
                            ))}
                        </div>
                    </SortableContext>
                </DndContext>
            )}

            {/* スマホは下部タブの上に固定する */}
            <div className="sticky bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom,0px))] z-10 -mx-1 flex justify-end gap-2 border-t bg-background px-1 py-2 md:bottom-0">
                <Button variant="outline" onClick={onDone}>
                    キャンセル
                </Button>
                <Button onClick={handleSave} disabled={isSaving}>
                    {isSaving && <Loader2 className="size-4 animate-spin" />}
                    保存
                </Button>
            </div>
        </div>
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

/** 投資資産1件。閉じた行に反映される金額か理由、開くと取得できている項目を並べる */
function ValuationRow({
    item,
    items,
    sorting,
    open,
    onToggleOpen,
    amount,
    reason,
    options,
    ledgerAccounts,
    onChange,
}: {
    item: ValuationCategory
    items: ValuationCategory[]
    sorting: boolean
    open: boolean
    onToggleOpen: () => void
    amount: number | undefined
    reason: string | undefined
    options: SourceOption[]
    ledgerAccounts: LedgerAccountNameRef[]
    onChange: (patch: Partial<ValuationCategory>) => void
}) {
    const source = item.valuationSource
    const aliasKey = aliasKeyOf(source)
    const alias = item[aliasKey]
    const otherSource: ValuationSourceKey = source === "MONEYFORWARD" ? "ZAIM" : "MONEYFORWARD"
    const otherAlias = item[aliasKeyOf(otherSource)]?.trim()
    const inputId = `valuation-alias-${item.id}`
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: item.id,
        disabled: !sorting,
    })
    const managed = new Set(classifyUnmatchedItems(options, (o) => o.title, ledgerAccounts).ledger.map((l) => l.item.title))
    // 登録している項目を先頭に、家計簿の口座で管理しているものを後ろに
    const sorted = [...options].sort(
        (a, b) =>
            Number(hasAliasName(alias, b.name)) - Number(hasAliasName(alias, a.name)) ||
            Number(managed.has(a.title)) - Number(managed.has(b.title))
    )
    const press = (option: (typeof options)[number]) => {
        const next = toggleSourceOption(alias, option, options)
        if ("error" in next) toast.error(next.error)
        else onChange({ [aliasKey]: next.alias })
    }

    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 20 : undefined, position: "relative" }}
            className={`min-w-0 ${isDragging ? "bg-card shadow-md" : ""}`}
        >
            <div className="flex items-center">
                {sorting && (
                    <button type="button" aria-label={`${item.name}を並べ替える`} {...attributes} {...listeners} className="cursor-grab touch-none p-3 text-muted-foreground">
                        <GripVertical className="size-4" />
                    </button>
                )}
                <button
                    type="button"
                    aria-expanded={open}
                    disabled={sorting}
                    onClick={onToggleOpen}
                    className="flex min-h-13 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${SOURCE_STYLES[source].tag}`}>
                        {SOURCE_LABELS[source]}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{item.name}</span>
                        <span className={`block text-[11px] ${reason ? "text-amber-700 dark:text-amber-400" : "truncate text-muted-foreground"}`}>
                            {!item.isValuationTarget ? "自動取得の対象外" : (reason ?? activeAlias(item))}
                        </span>
                    </span>
                    {item.isValuationTarget &&
                        (amount !== undefined ? (
                            <span className="shrink-0 text-sm font-semibold tabular-nums">{formatYen(amount)}</span>
                        ) : reason ? (
                            <CountBadge>反映されない</CountBadge>
                        ) : null)}
                    {!sorting && <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />}
                </button>
            </div>

            {open && !sorting && (
                <div className="flex flex-col gap-2 border-t bg-muted/30 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                        {item.isValuationTarget ? (
                            <div role="group" aria-label={`${item.name}の取得元`} className="flex rounded-md border bg-card p-0.5">
                                {(["ZAIM", "MONEYFORWARD"] as const).map((key) => (
                                    <button
                                        key={key}
                                        type="button"
                                        aria-pressed={source === key}
                                        onClick={() => onChange({ valuationSource: key })}
                                        className={`rounded px-5 py-1.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${source === key ? SOURCE_STYLES[key].active : "text-muted-foreground"}`}
                                    >
                                        {SOURCE_LABELS[key]}
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <span />
                        )}
                        <Button variant="ghost" size="sm" onClick={() => onChange({ isValuationTarget: !item.isValuationTarget })}>
                            {item.isValuationTarget ? "対象外にする" : "対象に戻す"}
                        </Button>
                    </div>

                    {item.isValuationTarget && (
                        <>
                            <p className="text-xs text-muted-foreground">取得できている項目（押して登録。複数選ぶと合計）</p>
                            {sorted.length === 0 ? (
                                <p className="text-xs text-muted-foreground">取得できている項目がありません。</p>
                            ) : (
                                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                    {sorted.map((option) => {
                                        const selected = hasAliasName(alias, option.name)
                                        const next = selected ? null : toggleSourceOption(alias, option, options)
                                        const blocked = next && "error" in next ? next.error : null
                                        const usedElsewhere = items.some((other) => other.id !== item.id && isOptionUsedBy(other[aliasKey], option))
                                        const notes = [
                                            blocked,
                                            option.row !== undefined ? `${option.row}行目（${option.rows}行中）` : null,
                                            option.row === undefined && option.rows > 1 ? `全行の合計（${option.rows}行）` : null,
                                            usedElsewhere ? "他の資産で使用中" : null,
                                            managed.has(option.title) ? "家計簿の口座で管理中" : null,
                                            option.profit !== undefined ? `評価損益 ${option.profit > 0 ? "+" : ""}${formatYen(option.profit)}` : null,
                                        ].filter(Boolean)
                                        return (
                                            <OptionButton
                                                key={option.name}
                                                title={option.title}
                                                selected={selected}
                                                disabled={blocked !== null}
                                                note={notes.length > 0 ? notes.join("・") : null}
                                                amount={formatYen(option.amount)}
                                                onClick={() => press(option)}
                                            />
                                        )
                                    })}
                                </div>
                            )}
                            <div>
                                <label htmlFor={inputId} className="text-[11px] font-semibold text-muted-foreground">
                                    {SOURCE_LABELS[source]}での名前（直接入力もできます）
                                </label>
                                <AliasInput
                                    key={source}
                                    id={inputId}
                                    placeholder="例: ○○証券/全世界株式"
                                    value={alias ?? ""}
                                    onChange={(value) => onChange({ [aliasKey]: value || null })}
                                />
                                {otherAlias && (
                                    <p className="mt-1.5 break-all text-[11px] text-muted-foreground">
                                        {SOURCE_LABELS[otherSource]}側の登録：{otherAlias}
                                        <br />
                                        取り込む値には使いません。同じ名前をほかの資産へ合算しないために使います
                                    </p>
                                )}
                            </div>
                        </>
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
