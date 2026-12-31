"use client"

import * as React from "react"
import Link from "next/link"
import {
    DndContext,
    KeyboardSensor,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type DragEndEvent,
} from "@dnd-kit/core"
import {
    SortableContext,
    arrayMove,
    rectSortingStrategy,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { ArrowUpDown, Check, ChevronDown, ChevronRight, Eye, EyeOff, FolderPlus, GitMerge, GripVertical, Hand, Loader2, NotebookPen, Pencil, Plus, RefreshCw, Scale, Trash2, TriangleAlert } from "lucide-react"
import { toast } from "sonner"

import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { DateField } from "@/components/ui/date-field"
import { CurrencyInput } from "@/components/ui/currency-input"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatDate, formatMonthDay, formatYen } from "@/components/ledger/format"
import { BalanceAdjustDialog } from "@/components/ledger/balance-adjust-dialog"
import { PointPendingLine } from "@/components/ledger/point-pending"
import {
    createAccountAction,
    deleteAccountAction,
    getAccountDeletionImpactAction,
    getAccountMergeImpactAction,
    mergeAccountAction,
    renameAccountGroupAction,
    reorderLedgerAccountsAction,
    saveAccountGroupAction,
    saveLedgerPointOrderAction,
    setAccountHiddenAction,
    suggestOpeningBalanceAction,
    updateAccountAction,
    type LedgerActionResult,
} from "@/app/actions/ledger"
import { flattenAccountSections, groupAccounts, type AccountSection } from "@/lib/ledger-account-groups"
import type { AccountDeletionImpact, AccountMergeImpact } from "@/lib/ledger-service"
import {
    ACCOUNT_SYNC_LABELS,
    LEDGER_ACCOUNT_KIND_LABELS,
    LEDGER_ACCOUNT_KINDS,
    SHORT_NAME_MAX,
    normalizeAccountColor,
    type LedgerAccountKindValue,
} from "@/lib/ledger-input"
import {
    ACCOUNT_PURPOSES,
    ACCOUNT_PURPOSE_LABELS,
    investmentPurposeError,
    isAccountPurpose,
    suggestPurposeForKind,
} from "@/lib/account-purpose"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ACCOUNT_COLOR_PRESETS, accountDisplayName, accountDotColor } from "@/lib/ledger-filters"
import type { AssetCategoryChoice, LedgerAccountView } from "@/lib/ledger-service"
import { isExcludedFromReconcile, resolveAccountValuation, type AccountHoldings, type AccountValuation } from "@/lib/ledger-account-holdings"
import {
    canRecordBalance,
    externalSourceLabel,
    externalSourceLabels,
    isExternalBalanceStale,
    prefersBalanceRecord,
} from "@/lib/ledger-external-balance"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
    defaultImportProvider,
    FOLLOW_STATEMENT,
    isSourceChoice,
    MF_PROVIDER,
    NO_PROVIDER,
    pendingConfirmNote,
    SOURCE_CHOICE_LABELS,
    ZAIM_PROVIDER,
    type SourceChoice,
} from "@/lib/ledger-sources/mapping"
import { getCalendarDayKey } from "@/lib/valuation-day"
import {
    accountPointKey,
    mileagePointsKey,
    formatLedgerPointBalance,
    formatPointAmount,
    isPointAccount,
    pointBalanceOf,
    sortPointItems,
    hasPointExpirations,
    pointDisplayName,
    pointUnitLabel,
    DEFAULT_ZAIM_POINT_COLOR,
    type PointSettingView,
    splitPointAccounts,
    zaimPointKey,
} from "@/lib/ledger-points"
import { POINT_DEFAULT_BASE_LAG_DAYS, POINT_DEFAULT_BONUS_LAG_DAYS, POINT_DEFAULT_RATE_BP } from "@/lib/point-accrual"
import type { ZaimPoint } from "@/lib/zaim-aide"
import { REWARD_BENEFIT_MAX_LENGTH, REWARD_DEFAULT_TARGET, REWARD_START_DAY_MAX } from "@/lib/card-reward"
import { MileagePointCard } from "@/components/ledger/mileage-progress"
import { RewardProgressBar } from "@/components/ledger/reward-progress"
import { BalanceRecordDialog } from "@/components/ledger/balance-record-dialog"
import { useExternalBalances } from "@/components/ledger/use-external-balances"
import { cn } from "@/lib/utils"
import { PointExpirationsDialog } from "@/components/ledger/point-expirations-dialog"
import { PointMigrationDialog } from "@/components/ledger/point-migration-dialog"
import { PointSettingDialog } from "@/components/ledger/point-setting-dialog"
import { HelpTip } from "@/components/ui/help-tip"

const NONE = "none"

/** 種類ごとの「明細が届くか」の既定。カード・銀行は金融連携で届き、現金・PayPayなどは届かない（#814） */
const FEED_DEFAULT: Record<LedgerAccountKindValue, boolean> = {
    BANK: true,
    CARD: true,
    CASH: false,
    EMONEY: false,
    SECURITIES: true,
    POINT: false,
    OTHER: false,
}

/** 取引の反映のしかた（#903）。一覧では文字を出さずアイコンだけで示す */
function SyncIcon({ auto, small = false, className }: { auto: boolean; small?: boolean; className?: string }) {
    const label = ACCOUNT_SYNC_LABELS[auto ? "auto" : "manual"].label
    const Icon = auto ? RefreshCw : Hand
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-full",
                small ? "size-4 [&_svg]:size-2.5" : "size-5 [&_svg]:size-3",
                auto ? "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
                className
            )}
        >
            <Icon aria-hidden />
        </span>
    )
}

async function runWithToast(action: () => Promise<LedgerActionResult>, success: string, onChanged: () => void) {
    const result = await action()
    if (!result.success) {
        toast.error(result.error)
        return false
    }
    toast.success(success)
    onChanged()
    return true
}

/** Zaim・MEが金融機関から残高を取った時刻（JSTの「11/6 10:00」） */
function formatFetchedAt(iso: string): string {
    return new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

/** 家計簿の口座（Issue #815）。残高は取引から積み上げ、手で直すと差額を残高調整として残す。明細が届く口座はZaimの残高を出す（#881） */
export function AccountSettings({
    accounts,
    assetCategories,
    defaultOpeningDate,
    today,
    onChanged,
    editAccountId = null,
    onEditHandled,
    dialogOnly = false,
    onAccountGone,
    pointOrder = [],
}: {
    accounts: LedgerAccountView[]
    assetCategories: AssetCategoryChoice[]
    defaultOpeningDate: string
    today: string
    onChanged: () => void
    /** 口座の明細画面（#1018）から渡される、編集ダイアログを開く口座のID。開いたら `onEditHandled` で空に戻す */
    editAccountId?: number | null
    onEditHandled?: () => void
    /** 一覧を出さず、編集・結合・残高修正のダイアログだけを出す。口座の明細画面（#1051）から使う */
    dialogOnly?: boolean
    /** 口座の削除・結合に成功したとき。明細画面のように、その口座を前提にした画面から離れるために使う（指定時は `onChanged` の代わりに呼ぶ） */
    onAccountGone?: () => void
    /** 「ポイント」区画の保存済みの並び（項目キー。#1579）。指定が無ければ初期順 */
    pointOrder?: string[]
}) {
    const [editing, setEditing] = React.useState<LedgerAccountView | null>(null)
    const [isFormOpen, setIsFormOpen] = React.useState(false)
    const [balanceTarget, setBalanceTarget] = React.useState<LedgerAccountView | null>(null)
    // 残高の記録（#2077）
    const [recordOpen, setRecordOpen] = React.useState(false)
    const [mergeSource, setMergeSource] = React.useState<LedgerAccountView | null>(null)
    const [busyId, setBusyId] = React.useState<number | null>(null)
    const external = useExternalBalances(accounts.map((a) => `${a.id}:${a.hasStatementFeed}:${a.importProvider}:${a.importSwitchDate}:${a.balanceProvider}:${a.balance}`).join(","), !dialogOnly)
    // ETCマイレージのカードはサーバーで描くので、MEの値を保存し直した回は画面を読み直す（#2230）
    const { mileageUpdated } = external
    React.useEffect(() => {
        if (mileageUpdated) onChanged()
        // eslint-disable-next-line react-hooks/exhaustive-deps -- onChanged の作り直しで読み直しを繰り返さない
    }, [mileageUpdated])
    const now = new Date()
    // 並び替えモード。保存の往復中も新しい順で見せるため、表示中の口座のID列を一時的に持つ
    const [sorting, setSorting] = React.useState(false)
    // 「編集」メニュー（#1562）。普段は使わない「並び替える」「グループを作成する」「新しく口座を作成する」をまとめて右上に置く
    const [menuOpen, setMenuOpen] = React.useState(false)
    const [orderOverride, setOrderOverride] = React.useState<AccountSection[] | null>(null)
    // グループの作成・編集ダイアログ（#1066）。from が null なら新規、文字列なら編集するグループ名
    const [groupDialog, setGroupDialog] = React.useState<{ from: string | null } | null>(null)
    const [deleteGroupName, setDeleteGroupName] = React.useState<string | null>(null)
    // 「ポイント」区画の並び（#1579）。保存の往復中も新しい順で見せるため、項目キーの列を一時的に持つ
    const [pointOverride, setPointOverride] = React.useState<string[] | null>(null)
    // 有効期限別の内訳を開いているZaimのポイント（#1580）
    const [expiryPoint, setExpiryPoint] = React.useState<ZaimPoint | null>(null)
    // Zaim由来のポイントの編集ダイアログ（#1603）
    const [pointTarget, setPointTarget] = React.useState<{ itemKey: string; name: string; setting: PointSettingView | undefined } | null>(null)
    // Zaimのポイントを口座へ移すダイアログ（#2195）
    const [migrationOpen, setMigrationOpen] = React.useState(false)
    React.useEffect(() => {
        setOrderOverride(null)
    }, [accounts])
    React.useEffect(() => {
        setPointOverride(null)
    }, [pointOrder])
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
    )

    const openCreate = () => {
        setEditing(null)
        setIsFormOpen(true)
    }

    const toggleHidden = async (account: LedgerAccountView) => {
        setBusyId(account.id)
        try {
            await runWithToast(
                () => setAccountHiddenAction(account.id, !account.hidden),
                account.hidden ? "口座を表示しました" : "口座を非表示にしました",
                onChanged
            )
        } finally {
            setBusyId(null)
        }
    }

    const remove = async (account: LedgerAccountView, confirmName: string): Promise<boolean> => {
        setBusyId(account.id)
        try {
            return await runWithToast(() => deleteAccountAction(account.id, confirmName), "口座と取引を削除しました", onAccountGone ?? onChanged)
        } finally {
            setBusyId(null)
        }
    }

    // 口座に出すZaimの残高。残高の記録（#2077）のほうが新しい口座では使わず、記録から計算した家計簿の残高を出す
    const zaimBalanceOf = (account: LedgerAccountView) => {
        const ext = external.balances.get(account.id)
        return ext && !prefersBalanceRecord(account.latestRecord, ext) ? ext : undefined
    }
    // 口座に出す金額。証券・投資の口座で投資資産と連携していれば評価額、それ以外はZaimの残高→家計簿の残高（#1030）
    const valuationOf = (account: LedgerAccountView) => resolveAccountValuation(account, zaimBalanceOf(account)?.amount)
    const shownBalance = (account: LedgerAccountView) => valuationOf(account).shown
    // 種類が「ポイント」の口座は円の口座グループ・総合計から外し、専用の「ポイント」区画へ出す（#1533）
    const { yen: visibleBase, point: pointAccounts } = splitPointAccounts(accounts.filter((a) => !a.hidden))
    const visibleAccounts = visibleBase
    const hiddenAccounts = accounts.filter((a) => a.hidden)
    const recordableAccounts = accounts.filter((a) => !a.hidden && canRecordBalance(a))
    const total = visibleAccounts.reduce((sum, a) => sum + shownBalance(a), 0)
    // 反映時刻は同じ取り込み元ならほぼ同じなので、カードごとではなく上に取り込み元ごとに1回だけ出す（#2130）。
    // Zaimは口座ごとの時刻が取れないときAIDEの巡回時刻を出す
    const asOfText = (["Zaim", "ME"] as const)
        .flatMap((source) => {
            const list = accounts.flatMap((a) => {
                const ext = external.balances.get(a.id)
                return ext && externalSourceLabel(ext.provider) === source ? [ext] : []
            })
            const latest = list.reduce<string | null>(
                (max, ext) => (ext.lastUpdatedAt && (!max || ext.lastUpdatedAt > max) ? ext.lastUpdatedAt : max),
                null
            )
            const at = latest ?? (source === "Zaim" && list.length > 0 ? external.fetchedAt : null)
            return at ? [`${source} ${formatFetchedAt(at)} 時点`] : []
        })
        .join("・")

    const groups = groupAccounts(visibleAccounts, shownBalance)
    // 並び替えモードで扱う、グループごとの口座IDの並び。グループが無いときは全口座を未分類1つとして扱う
    const sections: AccountSection[] =
        orderOverride ??
        (groups.length > 0
            ? groups.map((g) => ({ name: g.name, ids: g.accounts.map((a) => a.id) }))
            : [{ name: null, ids: visibleAccounts.map((a) => a.id) }])
    const accountById = new Map(accounts.map((a) => [a.id, a]))

    const saveSections = async (next: AccountSection[]) => {
        setOrderOverride(next)
        // 非表示の口座・ポイント区画の口座は並び替えの対象外。所属グループの末尾へ置いて全口座のIDを揃える
        const result = await reorderLedgerAccountsAction(flattenAccountSections(next, [...hiddenAccounts, ...pointAccounts]))
        if (!result.success) {
            toast.error(result.error)
            setOrderOverride(null)
            return
        }
        onChanged()
    }

    const handleGroupDragEnd = async (event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return
        const named = sections.filter((s) => s.name !== null)
        const from = named.findIndex((s) => `g:${s.name}` === active.id)
        const to = named.findIndex((s) => `g:${s.name}` === over.id)
        if (from < 0 || to < 0) return
        // 未分類は常に最後
        await saveSections([...arrayMove(named, from, to), ...sections.filter((s) => s.name === null)])
    }

    const handleAccountDragEnd = async (sectionName: string | null, event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return
        const section = sections.find((s) => s.name === sectionName)
        if (!section) return
        const from = section.ids.indexOf(Number(active.id))
        const to = section.ids.indexOf(Number(over.id))
        if (from < 0 || to < 0) return
        await saveSections(sections.map((s) => (s === section ? { ...s, ids: arrayMove(s.ids, from, to) } : s)))
    }

    // 非表示の口座も編集できるよう、accounts 全体から探す。見つからないIDは無視する
    React.useEffect(() => {
        if (editAccountId === null) return
        const target = accounts.find((a) => a.id === editAccountId)
        if (target) {
            setEditing(target)
            setIsFormOpen(true)
        }
        onEditHandled?.()
    }, [editAccountId, accounts, onEditHandled])

    // 残高が古い口座。カード内の文言と同じ条件（投資口座は対象外）で、一覧の上の警告にも使う（#1496）
    const staleAccounts = visibleAccounts.filter((a) => {
        const ext = zaimBalanceOf(a)
        return ext && !valuationOf(a).investment && isExternalBalanceStale(ext.lastUpdatedAt, now)
    })

    // 残高が古い口座のうち、記録できるもの。「残高を記録」の案内と初期選択に使う
    const staleRecordable = staleAccounts.filter(canRecordBalance)

    // Zaimのポイント・マイルで、最終更新が古いもの。口座の警告と同じ基準
    const stalePoints = external.points.filter((p) => isExternalBalanceStale(p.lastUpdatedAt, now))
    const staleCount = staleAccounts.length + stalePoints.length
    const staleNames = [...staleAccounts.map((a) => a.name), ...stalePoints.map((p) => p.name)]
    // 開くボタンを出す取り込み元。ポイントはZaimだけ
    const staleSources = new Set([
        ...staleAccounts.map((a) => externalSourceLabel(zaimBalanceOf(a)?.provider)),
        ...(stalePoints.length > 0 ? (["Zaim"] as const) : []),
    ])
    // ETCマイレージ（残高を見るだけの参考値）は、ETC利用の口座カードではなくポイント区画に並べる（#1581）
    const mileageAccounts = accounts.filter((a) => !a.hidden && a.mileage)
    const showPointSection = pointAccounts.length > 0 || external.points.length > 0 || mileageAccounts.length > 0
    // 「ポイント」区画の項目。Zaim由来のポイントも口座のポイントも、保存済みの並びで混ぜて並べる（未保存は Zaim由来→口座の順。#1579）
    type PointItem = { key: string; zaim?: ZaimPoint; account?: LedgerAccountView; mileage?: LedgerAccountView; mileageKind?: "points" | "credit" }
    const pointItems = sortPointItems<PointItem>(
        [
            ...external.points.filter((p) => !external.pointSettings[zaimPointKey(p.name)]?.hidden).map((p) => ({ key: zaimPointKey(p.name), zaim: p })),
            // ポイント数と還元額は別のカード。ポイント数は取れた口座だけ（#2240）
            ...mileageAccounts.flatMap((a) => [
                ...(a.mileage!.points ? [{ key: mileagePointsKey(a.id), mileage: a, mileageKind: "points" as const }] : []),
                { key: accountPointKey(a.id), mileage: a, mileageKind: "credit" as const },
            ]),
            ...pointAccounts.map((a) => ({ key: accountPointKey(a.id), account: a })),
        ],
        (item) => item.key,
        pointOverride ?? pointOrder
    )

    // 非表示にしたZaim由来のポイント。区画の下に畳み、そこから編集して戻す（#1603）
    const hiddenZaimPoints = external.points.filter((p) => external.pointSettings[zaimPointKey(p.name)]?.hidden)
    const openPointSetting = (p: ZaimPoint) =>
        setPointTarget({ itemKey: zaimPointKey(p.name), name: p.name, setting: external.pointSettings[zaimPointKey(p.name)] })

    const handlePointDragEnd = async (event: DragEndEvent) => {
        const { active, over } = event
        if (!over || active.id === over.id) return
        const keys = pointItems.map((item) => item.key)
        const from = keys.indexOf(String(active.id))
        const to = keys.indexOf(String(over.id))
        if (from < 0 || to < 0) return
        const next = arrayMove(keys, from, to)
        setPointOverride(next)
        const result = await saveLedgerPointOrderAction(next)
        if (!result.success) {
            toast.error(result.error)
            setPointOverride(null)
            return
        }
        onChanged()
    }

    const renderZaimPointCard = (p: ZaimPoint, handle?: React.ReactNode) => {
        // 期限別の内訳の有無によらず、タップで開ける（#1580・#1624。内訳が無ければダイアログで理由を示す）
        // 並び替え中（handle が渡されるとき）は開かない
        const tappable = !handle
        const hasExpirations = hasPointExpirations(p)
        const setting = external.pointSettings[zaimPointKey(p.name)]
        const label = pointDisplayName(p.name, setting)
        return (
            <div
                className={cn(
                    "flex min-w-0 flex-col gap-1 rounded-lg border border-t-[3px] bg-card p-3 shadow-xs",
                    tappable && "cursor-pointer transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                )}
                style={{ borderTopColor: setting?.color ?? DEFAULT_ZAIM_POINT_COLOR }}
                {...(tappable
                    ? {
                          role: "button",
                          tabIndex: 0,
                          "aria-label": hasExpirations ? `${label}の有効期限別の内訳を表示` : `${label}の有効期限を表示`,
                          onClick: () => setExpiryPoint(p),
                          onKeyDown: (e: React.KeyboardEvent) => {
                              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                                  e.preventDefault()
                                  setExpiryPoint(p)
                              }
                          },
                      }
                    : {})}
            >
                <span className="flex min-w-0 items-center gap-1.5">
                    {handle && <span onClick={(e) => e.stopPropagation()}>{handle}</span>}
                    <span className="truncate text-sm font-medium" title={label}>
                        {label}
                    </span>
                    {tappable && <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                    {!handle && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={cn("size-6 shrink-0", !tappable && "ml-auto")}
                            aria-label={`${label}を編集`}
                            title="表示名・色・非表示を編集"
                            onClick={(e) => {
                                e.stopPropagation()
                                openPointSetting(p)
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                        >
                            <Pencil className="size-3" />
                        </Button>
                    )}
                </span>
                <span className="py-1 text-center text-lg font-semibold tabular-nums">{formatPointAmount(p)}</span>
                {p.filled && <span className="text-center text-xs text-muted-foreground">Zaimの一覧に出ていません（0ptとして表示）</span>}
                {p.saved && <span className="text-center text-xs text-muted-foreground">Zaimを読んでいないため、最後に取れた残高です</span>}
                {isExternalBalanceStale(p.lastUpdatedAt, now) && (
                    <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        Zaimの残高が古い{p.lastUpdatedAt ? `（${formatFetchedAt(p.lastUpdatedAt)}）` : ""}
                    </span>
                )}
            </div>
        )
    }

    const renderPointItem = (item: PointItem, handle?: React.ReactNode) =>
        item.zaim ? (
            renderZaimPointCard(item.zaim, handle)
        ) : item.mileage ? (
            <MileagePointCard accountId={item.mileage.id} mileage={item.mileage.mileage!} kind={item.mileageKind!} handle={handle} />
        ) : item.account ? (
            renderCard(item.account, handle)
        ) : null

    const renderCard = (account: LedgerAccountView, handle?: React.ReactNode) => {
        const ext = zaimBalanceOf(account)
        // 残高の記録（#2077）から計算した残高を出しているか。Zaimの残高を出している間は、古い記録があっても出さない
        const recordedOn = !ext && canRecordBalance(account) ? account.latestRecord?.date : undefined
        // ポイントの口座は、付与済みのポイントを足したものが家計簿の計算の残高。取得元の残高には足さない（二重に数えないため。#2195）
        const isPoint = isPointAccount(account)
        const computed = isPoint ? pointBalanceOf(account) : account.balance
        const formatBalance = (value: number) => (isPoint ? formatLedgerPointBalance(value, account.pointUnit) : formatYen(value))
        const diff = ext ? ext.amount - computed : 0
        // 取得元を読めなかった口座の、最後に取れた残高（#2194）。参考として並べるだけで、上の金額・合計には使わない
        const last = external.balances.has(account.id) ? undefined : external.saved.get(account.id)
        const valuation = valuationOf(account)
        const balance = valuation.shown
        // 証券・投資の口座は「Zaimの残高に合わせる」の対象外なので、家計簿の計算との差も出さない（#970）
        const excluded = isExcludedFromReconcile(account)
        // 残高を取りに行ったが使えなかった理由（#2193）。このときは家計簿の計算の残高を出している
        const unmatchedReason = ext || valuation.investment ? undefined : external.unmatched.get(account.id)
        const body = (
            <>
                <span className="flex min-w-0 items-center gap-1.5">
                    {handle}
                    <span className={cn("truncate text-sm font-medium", !account.hasStatementFeed && "pr-6")} title={account.name}>
                        {accountDisplayName(account)}
                    </span>
                </span>
                <span className={cn("py-1 text-center text-lg font-semibold tabular-nums", balance < 0 && "text-destructive")}>
                    {valuation.investment && <span className="mr-1 hidden text-xs font-normal text-muted-foreground sm:inline">評価額</span>}
                    {formatBalance(isPoint ? (ext?.amount ?? computed) : balance)}
                </span>
                {isPoint && <PointPendingLine accrual={account.pointAccrual} unit={account.pointUnit} />}
                {valuation.investment && <InvestmentBookLine investment={valuation.investment} />}
            </>
        )
        return (
            <div
                key={account.id}
                className={cn(
                    "relative flex min-w-0 flex-col gap-1 rounded-lg border border-t-[3px] bg-card p-3 shadow-xs",
                    account.hidden && "opacity-60"
                )}
                style={{ borderTopColor: accountDotColor(account.id, account.color) }}
            >
                {/* 明細が自動反映されない（手動の）口座だけにアイコンを出し、名前の長さによらずカード右上に固定する（#1551。#1069の逆） */}
                {!account.hasStatementFeed && <SyncIcon auto={false} className="pointer-events-none absolute right-2 top-2.5" />}
                {/* 名前と残高の領域が履歴ページへのリンク（#900）。カード全体にしないのは、下の「編集」ボタンを入れ子にしないため。並び替え中はリンクにしない */}
                {handle ? (
                    <div className="flex min-w-0 flex-col gap-1">{body}</div>
                ) : (
                    <Link
                        href={`/ledger/accounts/${account.id}`}
                        aria-label={`${account.name}の取引履歴を開く`}
                        className="flex min-w-0 flex-col gap-1 rounded-md hover:bg-accent/50"
                    >
                        {body}
                    </Link>
                )}
                {ext && !valuation.investment && isExternalBalanceStale(ext.lastUpdatedAt, now) && (
                    <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        {externalSourceLabel(ext.provider)}の残高が古い{ext.lastUpdatedAt ? `（${formatFetchedAt(ext.lastUpdatedAt)}）` : ""}
                    </span>
                )}
                {unmatchedReason && (
                    <span className="text-xs break-words text-amber-700 dark:text-amber-400">
                        {unmatchedReason}。{isPoint ? "手入力の残高" : "明細から計算した残高"}を出しています
                    </span>
                )}
                {last && !valuation.investment && (
                    <span className="text-xs text-muted-foreground">
                        {externalSourceLabel(last.provider)}の前回の残高{" "}
                        <span className="tabular-nums">{formatBalance(last.amount)}</span>（{formatFetchedAt(last.asOf)} 時点）
                        {!excluded && last.amount !== computed && (
                            <>
                                {" "}
                                差 <span className="tabular-nums">{formatBalance(last.amount - computed)}</span>
                            </>
                        )}
                    </span>
                )}
                {recordedOn && <span className="text-xs text-muted-foreground">{formatMonthDay(recordedOn)}に記録</span>}
                {ext && diff !== 0 && !excluded && (
                    <span className="text-xs text-muted-foreground">
                        家計簿の計算 <span className="tabular-nums">{formatBalance(computed)}</span>（差{" "}
                        <span className="tabular-nums">{formatBalance(diff)}</span>）
                    </span>
                )}
                {valuation.needsLink && <span className="text-xs text-amber-700 dark:text-amber-400">投資資産と連携すると評価額で数えます</span>}
                {account.reward && <RewardProgressBar reward={account.reward} />}
                {account.holdings && !valuation.investment && (
                    // 評価額で出している口座は大きい金額が中身の合計そのものなので、中身の件数も出さない（#1602）
                    <HoldingsSummary holdings={account.holdings} balance={ext ? balance : null} />
                )}
            </div>
        )
    }

    return (
        <div className="flex flex-col gap-4">
            {!dialogOnly && (
            <>
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    {external.error && <p className="text-sm text-amber-700 dark:text-amber-400">Zaimの残高を読めませんでした：{external.error}</p>}
                    {/* 残高が古い口座の有無によらず出す（読めないときは「古い」と判定できる残高も無い。#2159） */}
                    {external.mf?.warning && <p className="text-sm text-amber-700 dark:text-amber-400">{external.mf.warning}</p>}
                </div>
                {/* 画面幅によらず右上に固定する。ボタンを並べないので右へはみ出さない（#1562） */}
                <div className="ml-auto flex shrink-0 items-center">
                    {sorting ? (
                        <Button size="sm" onClick={() => setSorting(false)}>
                            <Check />
                            完了
                        </Button>
                    ) : (
                        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
                            <PopoverTrigger asChild>
                                <Button size="sm" variant="outline" aria-label="編集メニューを開く">
                                    <Pencil />
                                    編集
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="flex w-52 flex-col gap-0.5 p-1">
                                {recordableAccounts.length > 0 && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="justify-start"
                                        onClick={() => {
                                            setMenuOpen(false)
                                            setRecordOpen(true)
                                        }}
                                    >
                                        <NotebookPen />
                                        残高を記録する
                                    </Button>
                                )}
                                {(visibleBase.length > 1 || pointItems.length > 1) && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="justify-start"
                                        onClick={() => {
                                            setMenuOpen(false)
                                            setSorting(true)
                                        }}
                                    >
                                        <ArrowUpDown />
                                        並び替える
                                    </Button>
                                )}
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="justify-start"
                                    disabled={accounts.length === 0}
                                    onClick={() => {
                                        setMenuOpen(false)
                                        setGroupDialog({ from: null })
                                    }}
                                >
                                    <FolderPlus />
                                    グループを作成する
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="justify-start"
                                    onClick={() => {
                                        setMenuOpen(false)
                                        openCreate()
                                    }}
                                >
                                    <Plus />
                                    新しく口座を作成する
                                </Button>
                            </PopoverContent>
                        </Popover>
                    )}
                </div>
            </div>
            <div className="flex flex-col gap-4">
                {accounts.length === 0 && (
                    <p className="py-4 text-sm text-muted-foreground">
                        まだ口座がありません。現金・銀行・カード・PayPayなど、支払いや入金に使うものを追加してください。
                    </p>
                )}
                {staleCount > 0 && (
                    <div className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 sm:flex-row sm:items-center dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
                        <span className="flex min-w-0 flex-1 items-start gap-2">
                            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                            <span className="min-w-0">
                                残高が古い口座があります（{staleCount}口座）：{staleNames.join("、")}
                                {staleRecordable.length > 0 && (
                                    <span className="block text-xs">
                                        {externalSourceLabels(staleRecordable.map((a) => zaimBalanceOf(a)?.provider))}
                                        の更新が止まっているときは、残高を自分で記録できます
                                    </span>
                                )}
                                {staleSources.has("ME") && external.mf?.fetchedAt && (
                                    <span className="block text-xs">
                                        アプリがMEを読んだ時刻: {formatFetchedAt(external.mf.fetchedAt)}。MEに新しい残高が出ているなら、次の読み取り（毎日10:10・22:10ごろ）で反映されます
                                    </span>
                                )}
                            </span>
                        </span>
                        <span className="flex shrink-0 gap-2">
                            {staleRecordable.length > 0 && (
                                <Button size="sm" onClick={() => setRecordOpen(true)}>
                                    <NotebookPen />
                                    残高を記録
                                </Button>
                            )}
                            {staleSources.has("Zaim") && (
                                <Button asChild size="sm" variant="outline">
                                    <a href="https://zaim.net/" target="_blank" rel="noopener noreferrer">
                                        Zaimを開く
                                    </a>
                                </Button>
                            )}
                            {staleSources.has("ME") && (
                                <Button asChild size="sm" variant="outline">
                                    <a href="https://moneyforward.com/" target="_blank" rel="noopener noreferrer">
                                        MEを開く
                                    </a>
                                </Button>
                            )}
                        </span>
                    </div>
                )}
                {visibleAccounts.length > 0 && (
                    <div className="flex flex-col items-center gap-2 pt-4 text-center">
                        <span className={cn("text-4xl font-bold tabular-nums sm:text-5xl", total < 0 && "text-destructive")}>{formatYen(total)}</span>
                        {asOfText && <span className="text-xs text-muted-foreground">{asOfText}</span>}
                    </div>
                )}
                {visibleAccounts.length > 0 && sorting && (
                    <>
                        <p className="text-xs text-muted-foreground">
                            ドラッグして並び替えます <HelpTip>離すと自動で保存します。別のグループへ移すときは、グループの「編集」を使います。</HelpTip>
                        </p>
                        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleGroupDragEnd}>
                            <SortableContext items={sections.filter((s) => s.name !== null).map((s) => `g:${s.name}`)} strategy={verticalListSortingStrategy}>
                                <div className="flex flex-col gap-5">
                                    {sections.map((section) => {
                                        const title = section.name ?? "未分類"
                                        const list = (
                                            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => handleAccountDragEnd(section.name, e)}>
                                                <SortableContext items={section.ids} strategy={rectSortingStrategy}>
                                                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                                        {section.ids.map((id) => {
                                                            const a = accountById.get(id)
                                                            if (!a) return null
                                                            return (
                                                                <SortableAccount key={id} id={id} label={`${accountDisplayName(a)}を並び替え`}>
                                                                    {(handle) => renderCard(a, handle)}
                                                                </SortableAccount>
                                                            )
                                                        })}
                                                    </div>
                                                </SortableContext>
                                            </DndContext>
                                        )
                                        return section.name === null ? (
                                            <section key="__none" className="flex flex-col gap-2">
                                                <div className="flex items-baseline gap-2 border-b pb-1">
                                                    <h3 className="text-sm font-semibold">{title}</h3>
                                                    <span className="text-xs text-muted-foreground">{section.ids.length}口座</span>
                                                </div>
                                                {list}
                                            </section>
                                        ) : (
                                            <SortableGroup key={section.name} id={`g:${section.name}`} title={title} count={section.ids.length}>
                                                {list}
                                            </SortableGroup>
                                        )
                                    })}
                                </div>
                            </SortableContext>
                        </DndContext>
                    </>
                )}
                {visibleAccounts.length > 0 && !sorting && groups.length === 0 && (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{visibleAccounts.map((a) => renderCard(a))}</div>
                )}
                {visibleAccounts.length > 0 && !sorting && groups.length > 0 && (
                    <div className="flex flex-col gap-5">
                        {groups.map((group) => (
                            <section key={group.name ?? "__none"} className="flex flex-col gap-2">
                                <div className="flex items-baseline justify-between gap-2 border-b pb-1">
                                    <div className="flex min-w-0 items-baseline gap-2">
                                        <h3 className="truncate text-sm font-semibold">{group.name ?? "未分類"}</h3>
                                        <span className="shrink-0 text-xs text-muted-foreground">{group.accounts.length}口座</span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                        <span className={cn("text-sm font-semibold tabular-nums", group.total < 0 && "text-destructive", group.name && "mr-1.5")}>
                                            {formatYen(group.total)}
                                        </span>
                                        {group.name && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="size-7"
                                                aria-label={`グループ「${group.name}」を編集`}
                                                title="編集"
                                                onClick={() => setGroupDialog({ from: group.name })}
                                            >
                                                <Pencil className="size-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                    {group.accounts.map((a) => renderCard(a))}
                                </div>
                            </section>
                        ))}
                    </div>
                )}
                {showPointSection && (
                    <section className="flex flex-col gap-2" aria-label="ポイント">
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1">
                            <h3 className="text-sm font-semibold">ポイント</h3>
                            <span className="text-xs text-muted-foreground">円の合計には含めません</span>
                        </div>
                        {external.points.length > 0 && !sorting && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2">
                                <span className="text-xs text-muted-foreground">
                                    Zaimから出しているポイントが{external.points.length}件あります。口座へ移すと、Zaimを止めても残ります。
                                </span>
                                <Button type="button" size="sm" variant="outline" onClick={() => setMigrationOpen(true)}>
                                    口座へ移す
                                </Button>
                            </div>
                        )}
                        {sorting && <p className="text-xs text-muted-foreground">ドラッグして並び替えます</p>}
                        {sorting ? (
                            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handlePointDragEnd}>
                                <SortableContext items={pointItems.map((item) => item.key)} strategy={rectSortingStrategy}>
                                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                        {pointItems.map((item) => {
                                            const name = item.zaim ? pointDisplayName(item.zaim.name, external.pointSettings[zaimPointKey(item.zaim.name)]) : item.account ? accountDisplayName(item.account) : item.mileage ? (item.mileageKind === "points" ? "ETCマイレージ ポイント" : "ETCマイレージ 還元額") : ""
                                            return (
                                                <SortableAccount key={item.key} id={item.key} label={`${name}を並び替え`}>
                                                    {(handle) =>
                                                        renderPointItem(item, handle)
                                                    }
                                                </SortableAccount>
                                            )
                                        })}
                                    </div>
                                </SortableContext>
                            </DndContext>
                        ) : (
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                {pointItems.map((item) => (
                                    <React.Fragment key={item.key}>
                                        {renderPointItem(item)}
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                        {hiddenZaimPoints.length > 0 && (
                            <Collapsible className="flex flex-col gap-2">
                                <CollapsibleTrigger className="group flex w-full items-center gap-1 py-1 text-left text-xs text-muted-foreground">
                                    <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                                    非表示のポイント（{hiddenZaimPoints.length}件）
                                </CollapsibleTrigger>
                                <CollapsibleContent>
                                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                                        {hiddenZaimPoints.map((p) => (
                                            <div key={zaimPointKey(p.name)} className="opacity-60">
                                                {renderZaimPointCard(p)}
                                            </div>
                                        ))}
                                    </div>
                                </CollapsibleContent>
                            </Collapsible>
                        )}
                    </section>
                )}
                {hiddenAccounts.length > 0 && (
                    // 非表示の口座は初期状態で隠し、押すと開く（#1179）
                    <Collapsible className="flex flex-col gap-2">
                        <CollapsibleTrigger className="group flex w-full items-center gap-1 py-1 text-left text-xs text-muted-foreground">
                            <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                            非表示の口座（{hiddenAccounts.length}件・合計には含めません）
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{hiddenAccounts.map((a) => renderCard(a))}</div>
                        </CollapsibleContent>
                    </Collapsible>
                )}
            </div>
            </>
            )}

            <PointSettingDialog target={pointTarget} onClose={() => setPointTarget(null)} onSaved={external.reload} />
            <PointMigrationDialog
                open={migrationOpen}
                points={external.points}
                settings={external.pointSettings}
                accounts={accounts.filter(isPointAccount)}
                onClose={() => setMigrationOpen(false)}
                onSaved={() => {
                    external.reload()
                    onChanged()
                }}
            />
            <PointExpirationsDialog point={expiryPoint} onOpenChange={(open) => !open && setExpiryPoint(null)} />

            <AccountFormDialog
                open={isFormOpen}
                onOpenChange={setIsFormOpen}
                account={editing}
                accounts={accounts}
                assetCategories={assetCategories}
                defaultOpeningDate={defaultOpeningDate}
                onSaved={onChanged}
                busy={editing !== null && busyId === editing.id}
                onAdjustBalance={(account) => {
                    setIsFormOpen(false)
                    setBalanceTarget(account)
                }}
                onMerge={(account) => {
                    setIsFormOpen(false)
                    setMergeSource(account)
                }}
                onToggleHidden={async (account) => {
                    await toggleHidden(account)
                    setIsFormOpen(false)
                }}
                onDelete={async (account, confirmName) => {
                    const ok = await remove(account, confirmName)
                    if (ok) setIsFormOpen(false)
                }}
            />
            <AccountGroupDialog
                state={groupDialog}
                accounts={accounts}
                onClose={() => setGroupDialog(null)}
                onSaved={onChanged}
                onDelete={(name) => {
                    setGroupDialog(null)
                    setDeleteGroupName(name)
                }}
            />
            <DeleteGroupDialog
                name={deleteGroupName}
                count={deleteGroupName ? accounts.filter((a) => a.groupName === deleteGroupName).length : 0}
                onClose={() => setDeleteGroupName(null)}
                onSaved={onChanged}
            />
            <BalanceAdjustDialog
                open={balanceTarget !== null}
                accounts={balanceTarget ? [balanceTarget] : []}
                today={today}
                onClose={() => setBalanceTarget(null)}
                onSaved={onChanged}
            />
            <BalanceRecordDialog
                open={recordOpen}
                accounts={recordableAccounts}
                initialAccountId={staleRecordable[0]?.id ?? null}
                today={today}
                external={external}
                onClose={() => setRecordOpen(false)}
                onSaved={onChanged}
            />
            <MergeAccountDialog source={mergeSource} accounts={accounts} onClose={() => setMergeSource(null)} onSaved={onAccountGone ?? onChanged} />
        </div>
    )
}

/** 並び替えモードのカード（握り手だけがドラッグの起点。カード全体はスクロールに使える） */
function SortableAccount({
    id,
    label,
    children,
}: {
    id: number | string
    label: string
    children: (handle: React.ReactNode) => React.ReactNode
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
    const handle = (
        <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={label}
            className="-ml-1 flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md bg-muted text-muted-foreground active:cursor-grabbing"
        >
            <GripVertical className="size-4" />
        </button>
    )
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className={cn("min-w-0", isDragging && "relative z-10 opacity-90 shadow-lg")}
        >
            {children(handle)}
        </div>
    )
}

/** グループの並び替えモードの1行（見出しの握り手だけがドラッグの起点） */
function SortableGroup({ id, title, count, children }: { id: string; title: string; count: number; children: React.ReactNode }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
    return (
        <section
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className={cn("flex min-w-0 flex-col gap-2 rounded-lg bg-background", isDragging && "relative z-10 opacity-90 shadow-lg")}
        >
            <div className="flex items-center gap-2 border-b bg-muted/40 pb-1">
                <button
                    type="button"
                    {...attributes}
                    {...listeners}
                    aria-label={`グループ「${title}」を並び替え`}
                    className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md bg-muted text-muted-foreground active:cursor-grabbing"
                >
                    <GripVertical className="size-4" />
                </button>
                <h3 className="truncate text-sm font-semibold">{title}</h3>
                <span className="shrink-0 text-xs text-muted-foreground">{count}口座</span>
            </div>
            {children}
        </section>
    )
}

/** グループの作成（from が null）・編集（#1066）。名前と、入れる口座を選ぶ。ほかのグループの口座を選ぶとそこから移る */
function AccountGroupDialog({
    state,
    accounts,
    onClose,
    onSaved,
    onDelete,
}: {
    state: { from: string | null } | null
    accounts: LedgerAccountView[]
    onClose: () => void
    onSaved: () => void
    onDelete: (name: string) => void
}) {
    const from = state?.from ?? null
    const [name, setName] = React.useState("")
    const [selected, setSelected] = React.useState<Set<number>>(new Set())
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        if (!state) return
        setName(state.from ?? "")
        setSelected(new Set(accounts.filter((a) => state.from !== null && a.groupName === state.from).map((a) => a.id)))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state])

    const toggle = (id: number, checked: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev)
            if (checked) next.add(id)
            else next.delete(id)
            return next
        })

    const submit = async (event: React.FormEvent) => {
        event.preventDefault()
        setSaving(true)
        try {
            const ok = await runWithToast(
                () => saveAccountGroupAction(from, name, [...selected]),
                from === null ? "グループを作成しました" : "グループを更新しました",
                onSaved
            )
            if (ok) onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={state !== null} onOpenChange={(open) => !open && !saving && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{from === null ? "グループを作成" : "グループを編集"}</DialogTitle>
                    <DialogDescription>ほかのグループの口座を選ぶと、そこから移ります。</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={submit}>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-group-name">グループ名</Label>
                        <Input id="account-group-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={SHORT_NAME_MAX} required />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label id="account-group-members">入れる口座</Label>
                        <div role="group" aria-labelledby="account-group-members" className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border p-2">
                            {accounts.map((a) => (
                                <label key={a.id} className="flex min-w-0 items-center gap-2 text-sm">
                                    <Checkbox checked={selected.has(a.id)} onCheckedChange={(v) => toggle(a.id, v === true)} />
                                    <span className="min-w-0 truncate">
                                        {a.name}
                                        {a.hidden && <span className="ml-1 text-xs text-muted-foreground">（非表示）</span>}
                                        {a.groupName && a.groupName !== from && (
                                            <span className="ml-1 text-xs text-amber-700 dark:text-amber-400">（{a.groupName}から移します）</span>
                                        )}
                                    </span>
                                </label>
                            ))}
                        </div>
                    </div>
                    <DialogFooter>
                        {from !== null && (
                            <Button
                                type="button"
                                variant="outline"
                                className="text-destructive hover:text-destructive sm:mr-auto"
                                onClick={() => onDelete(from)}
                                disabled={saving}
                            >
                                <Trash2 />
                                グループを削除
                            </Button>
                        )}
                        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
                            キャンセル
                        </Button>
                        <Button type="submit" disabled={saving || name.trim() === "" || selected.size === 0}>
                            {saving && <Loader2 className="animate-spin" />}
                            {from === null ? "作成" : "保存"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

/** グループの削除（#1066）。口座は消さず、未分類へ戻す */
function DeleteGroupDialog({
    name,
    count,
    onClose,
    onSaved,
}: {
    name: string | null
    count: number
    onClose: () => void
    onSaved: () => void
}) {
    const [saving, setSaving] = React.useState(false)
    const submit = async () => {
        if (name === null) return
        setSaving(true)
        try {
            const ok = await runWithToast(() => renameAccountGroupAction(name, ""), "グループを削除しました", onSaved)
            if (ok) onClose()
        } finally {
            setSaving(false)
        }
    }
    return (
        <Dialog open={name !== null} onOpenChange={(open) => !open && !saving && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>グループ「{name}」を削除</DialogTitle>
                    <DialogDescription>
                        グループだけを削除します。中の{count}口座は消えず、未分類に戻ります。
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={saving}>
                        キャンセル
                    </Button>
                    <Button variant="destructive" onClick={submit} disabled={saving}>
                        {saving && <Loader2 className="animate-spin" />}
                        削除する
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function AccountFormDialog({
    open,
    onOpenChange,
    account,
    accounts,
    assetCategories,
    defaultOpeningDate,
    onSaved,
    busy,
    onAdjustBalance,
    onMerge,
    onToggleHidden,
    onDelete,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    account: LedgerAccountView | null
    accounts: LedgerAccountView[]
    assetCategories: AssetCategoryChoice[]
    defaultOpeningDate: string
    onSaved: () => void
    busy: boolean
    onAdjustBalance: (account: LedgerAccountView) => void
    onMerge: (account: LedgerAccountView) => void
    onToggleHidden: (account: LedgerAccountView) => void
    onDelete: (account: LedgerAccountView, confirmName: string) => Promise<void>
}) {
    const [name, setName] = React.useState("")
    const [shortName, setShortName] = React.useState("")
    const [color, setColor] = React.useState<string | null>(null)
    const [kind, setKind] = React.useState<LedgerAccountKindValue>("CASH")
    const [purpose, setPurpose] = React.useState<string>(NONE)
    const [feed, setFeed] = React.useState(false)
    // 明細の取得元（#2193）。新規作成で null の間は、種類と用途から決まる既定を出す
    const [statement, setStatement] = React.useState<SourceChoice | null>(null)
    const [switchDate, setSwitchDate] = React.useState("")
    // 残高の取得元。null は明細の取得元に合わせる
    const [balanceSource, setBalanceSource] = React.useState<SourceChoice | null>(null)
    const [openingBalance, setOpeningBalance] = React.useState("0")
    const [openingDate, setOpeningDate] = React.useState(defaultOpeningDate)
    const [assetCategoryIds, setAssetCategoryIds] = React.useState<number[]>([])
    const [rewardEnabled, setRewardEnabled] = React.useState(false)
    const [rewardStartMonth, setRewardStartMonth] = React.useState<string>(NONE)
    const [rewardStartDay, setRewardStartDay] = React.useState("1")
    const [rewardTarget, setRewardTarget] = React.useState(String(REWARD_DEFAULT_TARGET))
    const [rewardBenefit, setRewardBenefit] = React.useState("")
    const [pointSourceId, setPointSourceId] = React.useState<string>(NONE)
    const [pointStartDate, setPointStartDate] = React.useState(defaultOpeningDate)
    const [pointRatePercent, setPointRatePercent] = React.useState(String(POINT_DEFAULT_RATE_BP / 100))
    const [pointBaseLag, setPointBaseLag] = React.useState(String(POINT_DEFAULT_BASE_LAG_DAYS))
    const [pointBonusLag, setPointBonusLag] = React.useState(String(POINT_DEFAULT_BONUS_LAG_DAYS))
    const [pointUnit, setPointUnit] = React.useState<"point" | "mile">("point")
    const [mileageEnabled, setMileageEnabled] = React.useState(false)
    const [saving, setSaving] = React.useState(false)
    const [confirmPending, setConfirmPending] = React.useState(false)
    const [suggesting, setSuggesting] = React.useState(false)
    const [suggestNote, setSuggestNote] = React.useState<string | null>(null)

    React.useEffect(() => {
        if (!open) return
        setName(account?.name ?? "")
        setShortName(account?.shortName ?? "")
        setColor(account?.color ?? null)
        setKind(account?.kind ?? "CASH")
        setPurpose(account ? (account.purpose ?? NONE) : suggestPurposeForKind("CASH"))
        setFeed(account?.hasStatementFeed ?? false)
        setStatement(account ? (isSourceChoice(account.importProvider) ? account.importProvider : ZAIM_PROVIDER) : null)
        setSwitchDate(account?.importSwitchDate ?? getCalendarDayKey(new Date()))
        setBalanceSource(isSourceChoice(account?.balanceProvider) ? account.balanceProvider : null)
        setOpeningBalance(String(account?.openingBalance ?? 0))
        setOpeningDate(account?.openingDate ?? defaultOpeningDate)
        setAssetCategoryIds(account?.assetCategoryIds ?? [])
        setRewardEnabled(account?.rewardEnabled ?? false)
        setRewardStartMonth(account?.rewardStartMonth != null ? String(account.rewardStartMonth) : NONE)
        setRewardStartDay(String(account?.rewardStartDay ?? 1))
        setRewardTarget(String(account?.rewardTarget ?? REWARD_DEFAULT_TARGET))
        setRewardBenefit(account?.rewardBenefit ?? "")
        setPointSourceId(account?.pointSourceAccountId != null ? String(account.pointSourceAccountId) : NONE)
        setPointStartDate(account?.pointStartDate ?? defaultOpeningDate)
        setPointRatePercent(String((account?.pointRateBp ?? POINT_DEFAULT_RATE_BP) / 100))
        setPointBaseLag(String(account?.pointBaseLagDays ?? POINT_DEFAULT_BASE_LAG_DAYS))
        setPointBonusLag(String(account?.pointBonusLagDays ?? POINT_DEFAULT_BONUS_LAG_DAYS))
        setPointUnit(account?.pointUnit === "mile" ? "mile" : "point")
        setMileageEnabled(account?.mileageEnabled ?? false)
        setSuggestNote(null)
    }, [open, account, defaultOpeningDate])

    const suggest = async () => {
        if (assetCategoryIds.length === 0 || !openingDate) return
        setSuggesting(true)
        try {
            const suggestion = await suggestOpeningBalanceAction(assetCategoryIds, openingDate)
            if (!suggestion) {
                setSuggestNote("基準日より前の評価額の記録がありません")
                return
            }
            setOpeningBalance(String(suggestion.amount))
            const days =
                suggestion.oldestRecordedOn === suggestion.recordedOn
                    ? formatDate(suggestion.recordedOn)
                    : `${formatDate(suggestion.oldestRecordedOn)}〜${formatDate(suggestion.recordedOn)}`
            setSuggestNote(
                suggestion.categoryCount === 1
                    ? `${suggestion.categoryName} の ${days} の評価額を入れました`
                    : `${suggestion.categoryCount}件のカテゴリの ${days} の評価額の合計を入れました`
            )
        } finally {
            setSuggesting(false)
        }
    }

    // 投資として数えるのは投資資産と連携した口座だけ（#1030）。中身を外して投資のままにしたときなどに出す
    const purposeError = investmentPurposeError(isAccountPurpose(purpose) ? purpose : null, assetCategoryIds.length, account?.purpose)

    const statementSource: SourceChoice =
        statement ?? (defaultImportProvider(kind, isAccountPurpose(purpose) ? purpose : null) ?? ZAIM_PROVIDER)
    const feedShown = statementSource !== NO_PROVIDER && feed
    // 残高の指定が無ければ、明細が届く口座は明細の取得元、届かない口座は取らない（`balanceSourceAt` と同じ）
    const followedBalance: SourceChoice = !feedShown
        ? NO_PROVIDER
        : statementSource === MF_PROVIDER && switchDate > getCalendarDayKey(new Date())
          ? ZAIM_PROVIDER
          : statementSource

    const pendingToConfirm = account && account.importProvider !== NO_PROVIDER && statementSource === NO_PROVIDER ? account.pendingCount : 0

    const changeStatement = (next: SourceChoice) => {
        // 明細を取らない口座は明細が届かない。取り始めるときは届く口座にする
        if (next === NO_PROVIDER) setFeed(false)
        else if (statementSource === NO_PROVIDER) setFeed(true)
        setStatement(next)
    }

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault()
        if (purposeError) return
        // 明細を取らなくすると反映待ちが確定になる。元に戻せないので、件数を示して確認してから保存する（#2208）
        if (pendingToConfirm > 0) setConfirmPending(true)
        else void save()
    }

    const save = async () => {
        const input = {
            name,
            shortName,
            color: color ?? "",
            kind,
            purpose: isAccountPurpose(purpose) ? purpose : null,
            hasStatementFeed: feedShown,
            importProvider: statementSource,
            importSwitchDate: statementSource === MF_PROVIDER ? switchDate : null,
            balanceProvider: balanceSource,
            openingBalance,
            openingDate,
            assetCategoryIds,
            rewardEnabled: kind === "CARD" && rewardEnabled,
            rewardStartMonth: rewardStartMonth === NONE ? null : rewardStartMonth,
            rewardStartDay,
            rewardTarget,
            rewardBenefit,
            pointSourceAccountId: kind === "POINT" && pointSourceId !== NONE ? pointSourceId : null,
            pointStartDate,
            pointRatePercent,
            pointBaseLagDays: pointBaseLag,
            pointBonusLagDays: pointBonusLag,
            pointUnit,
            mileageEnabled: kind === "OTHER" && mileageEnabled,
        }
        setSaving(true)
        try {
            const ok = await runWithToast(
                () => (account ? updateAccountAction(account.id, input) : createAccountAction(input)),
                account ? "口座を更新しました" : "口座を追加しました",
                onSaved
            )
            if (ok) onOpenChange(false)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{account ? "口座を編集" : "口座を追加"}</DialogTitle>
                    <DialogDescription className="sr-only">口座名・種類・初期残高を入力します</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-name">口座名</Label>
                        <Input id="account-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={191} required />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-1.5">
                            <Label htmlFor="account-short-name">短縮名（任意）</Label>
                            <HelpTip>明細の一覧で長い口座名の代わりに出します。空なら口座名を省略します。</HelpTip>
                        </div>
                        <Input
                            id="account-short-name"
                            value={shortName}
                            onChange={(e) => setShortName(e.target.value)}
                            maxLength={SHORT_NAME_MAX}
                            placeholder="例: 三井住友"
                        />
                    </div>
                    <AccountColorField
                        accountId={account?.id ?? null}
                        color={color}
                        onChange={setColor}
                        previewName={accountDisplayName({ name: name || "口座名", shortName: shortName || null })}
                    />
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-kind">種類</Label>
                        <Select
                            value={kind}
                            onValueChange={(value) => {
                                const next = value as LedgerAccountKindValue
                                setKind(next)
                                if (!account) {
                                    setFeed(FEED_DEFAULT[next])
                                    // 投資は中身を選ぶまで選べない（#1030）。中身を選んだときに投資へ寄せる
                                    const suggested = suggestPurposeForKind(next)
                                    setPurpose(investmentPurposeError(suggested, assetCategoryIds.length) ? NONE : suggested)
                                }
                            }}
                        >
                            <SelectTrigger id="account-kind" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {LEDGER_ACCOUNT_KINDS.map((k) => (
                                    <SelectItem key={k} value={k}>
                                        {LEDGER_ACCOUNT_KIND_LABELS[k]}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-purpose">用途</Label>
                        <Select value={purpose} onValueChange={setPurpose}>
                            <SelectTrigger id="account-purpose" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NONE}>未設定（資産カテゴリの種別に従う）</SelectItem>
                                {ACCOUNT_PURPOSES.map((p) => {
                                    const blocked = investmentPurposeError(p, assetCategoryIds.length, account?.purpose) != null
                                    return (
                                        <SelectItem key={p} value={p} disabled={blocked}>
                                            {ACCOUNT_PURPOSE_LABELS[p]}
                                            {blocked && "（中身を選ぶと選べます）"}
                                        </SelectItem>
                                    )
                                })}
                            </SelectContent>
                        </Select>
                        {purposeError && <span className="text-xs text-destructive">{purposeError}</span>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-1.5">
                            <Label id="account-sync-label">反映のしかた</Label>
                            <HelpTip>自動反映の口座では、レシート・メールで登録した取引は明細が届くまで「反映待ち」になります。カード・銀行は自動反映、現金・PayPayは手動が目安です。</HelpTip>
                        </div>
                        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby="account-sync-label">
                            {([true, false] as const).map((auto) => {
                                const text = ACCOUNT_SYNC_LABELS[auto ? "auto" : "manual"]
                                const selected = feedShown === auto
                                return (
                                    <button
                                        key={String(auto)}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        disabled={auto && statementSource === NO_PROVIDER}
                                        onClick={() => setFeed(auto)}
                                        className={cn(
                                            "flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50",
                                            selected && "border-foreground ring-1 ring-foreground"
                                        )}
                                    >
                                        <span className="flex items-center gap-1.5 text-sm font-medium">
                                            <SyncIcon auto={auto} small />
                                            {text.label}
                                        </span>
                                        <span className="text-xs text-muted-foreground">{text.description}</span>
                                    </button>
                                )
                            })}
                        </div>
                    </div>
                    <AccountSourceFields
                        statement={statementSource}
                        onStatement={changeStatement}
                        switchDate={switchDate}
                        onSwitchDate={setSwitchDate}
                        balance={balanceSource}
                        followedBalance={followedBalance}
                        onBalance={setBalanceSource}
                        leavingMf={account?.importProvider === MF_PROVIDER && statementSource !== MF_PROVIDER}
                        point={kind === "POINT"}
                    />
                    {kind === "CARD" && (
                        <CardRewardFields
                            enabled={rewardEnabled}
                            startMonth={rewardStartMonth}
                            startDay={rewardStartDay}
                            target={rewardTarget}
                            benefit={rewardBenefit}
                            onEnabled={setRewardEnabled}
                            onStartMonth={setRewardStartMonth}
                            onStartDay={setRewardStartDay}
                            onTarget={setRewardTarget}
                            onBenefit={setRewardBenefit}
                        />
                    )}
                    {kind === "POINT" && (
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor="account-point-unit">単位</Label>
                            <Select value={pointUnit} onValueChange={(v) => setPointUnit(v === "mile" ? "mile" : "point")}>
                                <SelectTrigger id="account-point-unit" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="point">pt</SelectItem>
                                    <SelectItem value="mile">マイル</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    )}
                    {kind === "POINT" && (
                        <PointAccrualFields
                            sources={accounts.filter((a) => a.kind !== "POINT" && a.id !== account?.id)}
                            sourceId={pointSourceId}
                            startDate={pointStartDate}
                            ratePercent={pointRatePercent}
                            baseLag={pointBaseLag}
                            bonusLag={pointBonusLag}
                            onSourceId={setPointSourceId}
                            onStartDate={setPointStartDate}
                            onRatePercent={setPointRatePercent}
                            onBaseLag={setPointBaseLag}
                            onBonusLag={setPointBonusLag}
                        />
                    )}
                    {kind === "OTHER" && <EtcMileageFields enabled={mileageEnabled} onEnabled={setMileageEnabled} />}
                    <AssetCategoryLinkField
                        accountId={account?.id ?? null}
                        accounts={accounts}
                        categories={assetCategories}
                        selected={assetCategoryIds}
                        onChange={(next) => {
                            setAssetCategoryIds(next)
                            // 証券口座で初めて中身を選んだら、用途の初期値（投資）に寄せる（新規作成時だけ）
                            if (!account && kind === "SECURITIES" && purpose === NONE && next.length > 0) setPurpose("INVESTMENT")
                        }}
                    />
                    <FormAccordion title="初期残高の基準日" summary={openingDate ? <><span className="mr-2">{openingDate}</span>{kind === "POINT" ? formatLedgerPointBalance(Number(openingBalance) || 0, pointUnit) : formatYen(Number(openingBalance) || 0)}</> : undefined}>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor="account-opening-date">初期残高の基準日</Label>
                                <DateField id="account-opening-date" value={openingDate} onChange={setOpeningDate} />
                            </div>
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <Label htmlFor="account-opening-balance">初期残高（{kind === "POINT" ? pointUnitLabel(pointUnit) : "円"}）</Label>
                                <CurrencyInput
                                    id="account-opening-balance"
                                    allowNegative
                                    value={openingBalance}
                                    onChange={setOpeningBalance}
                                />
                            </div>
                        </div>
                        <div className="flex flex-col gap-1">
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="self-start"
                                disabled={assetCategoryIds.length === 0 || !openingDate || suggesting}
                                onClick={suggest}
                            >
                                {suggesting && <Loader2 className="animate-spin" />}
                                基準日の前日以前の評価額を入れる
                            </Button>
                            <span className="text-xs text-muted-foreground">
                                {suggestNote ?? "基準日より前の取引は数えません。カードは使った分だけマイナスで入れます"}
                            </span>
                        </div>
                    </FormAccordion>
                    {account && (
                        <FormAccordion title="口座の操作">
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" variant="outline" size="sm" onClick={() => onAdjustBalance(account)}>
                                    <Scale />
                                    残高を直す
                                </Button>
                                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onToggleHidden(account)}>
                                    {account.hidden ? <Eye /> : <EyeOff />}
                                    {account.hidden ? "表示する" : "非表示にする"}
                                </Button>
                                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onMerge(account)}>
                                    <GitMerge />
                                    別の口座へ結合
                                </Button>
                            </div>
                            <DeleteAccountSection key={account.id} account={account} busy={busy} onDelete={onDelete} />
                        </FormAccordion>
                    )}
                    <DialogFooter>
                        <Button type="submit" disabled={saving || purposeError != null}>
                            {saving && <Loader2 className="animate-spin" />}
                            {account ? "保存" : "追加"}
                        </Button>
                    </DialogFooter>
                </form>
                <AlertDialog open={confirmPending} onOpenChange={setConfirmPending}>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>明細を取らないようにしますか</AlertDialogTitle>
                            <AlertDialogDescription>{pendingConfirmNote(pendingToConfirm)}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>やめる</AlertDialogCancel>
                            <AlertDialogAction className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={() => void save()}>
                                保存
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </DialogContent>
        </Dialog>
    )
}

/** 明細と残高の取得元（#2193）。口座の保存でまとめて反映する */
function AccountSourceFields({
    statement,
    onStatement,
    switchDate,
    onSwitchDate,
    balance,
    followedBalance,
    onBalance,
    leavingMf,
    point,
}: {
    statement: SourceChoice
    onStatement: (value: SourceChoice) => void
    switchDate: string
    onSwitchDate: (value: string) => void
    /** null は指定せず、明細の取得元に合わせる */
    balance: SourceChoice | null
    followedBalance: SourceChoice
    onBalance: (value: SourceChoice | null) => void
    leavingMf: boolean
    point: boolean
}) {
    const options = [NO_PROVIDER, ZAIM_PROVIDER, MF_PROVIDER].map((value) => (
        <SelectItem key={value} value={value}>
            {SOURCE_CHOICE_LABELS[value as SourceChoice]}
        </SelectItem>
    ))
    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                    <Label htmlFor="account-statement-source">明細の取得元</Label>
                    <HelpTip>「取らない」にすると、この口座の新しい明細は取り込みません。取り込み済みの取引は残ります。</HelpTip>
                </div>
                <Select value={statement} onValueChange={(v) => onStatement(v as SourceChoice)}>
                    <SelectTrigger id="account-statement-source" className="w-full">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>{options}</SelectContent>
                </Select>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                    <Label htmlFor="account-balance-source">残高の取得元</Label>
                    <HelpTip>
                        「取らない」の口座は、手入力の残高と取引だけで残高が決まります。
                        {point && "MEのポイントを使うときは、データ取得の「口座の対応」でMEのポイント名もこの口座に対応付けます。"}
                    </HelpTip>
                </div>
                <Select value={balance ?? FOLLOW_STATEMENT} onValueChange={(v) => onBalance(v === FOLLOW_STATEMENT ? null : (v as SourceChoice))}>
                    <SelectTrigger id="account-balance-source" className="w-full">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={FOLLOW_STATEMENT}>明細に合わせる（{SOURCE_CHOICE_LABELS[followedBalance]}）</SelectItem>
                        {options}
                    </SelectContent>
                </Select>
            </div>
            {statement === MF_PROVIDER && (
                <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor="account-switch-date">MEへの切り替え日</Label>
                    <DateField id="account-switch-date" value={switchDate} onChange={onSwitchDate} />
                </div>
            )}
            {leavingMf && (
                <p className="text-xs text-amber-700 sm:col-span-2 dark:text-amber-400">
                    MEで取り込んだ取引は残ります。Zaimに戻すと、同じ期間の明細が確認待ちや二重になることがあります。
                </p>
            )}
        </div>
    )
}

/**
 * 口座の中身にあたる資産の評価額（#970）。証券口座なら銘柄ごとのカテゴリ。
 * 口座の残高（Zaimの評価額）は預り金なども含むので、差も並べる。開くと銘柄ごとの評価額が出る
 */
function HoldingsSummary({
    holdings,
    balance,
}: {
    holdings: AccountHoldings
    balance: number | null
}) {
    const diff = balance != null ? balance - holdings.total : 0
    return (
        <details className="group text-xs text-muted-foreground">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <span className="underline decoration-dotted underline-offset-4">
                    中身 {holdings.items.length}件の評価額
                </span>{" "}
                <span className="tabular-nums">{formatYen(holdings.total)}</span>
                {balance != null && diff !== 0 && (
                    <>
                        （差 <span className="tabular-nums">{formatYen(diff)}</span>）
                    </>
                )}
            </summary>
            <ul className="mt-1 flex flex-col gap-0.5">
                {holdings.items.map((item) => (
                    <li key={item.categoryId} className="flex min-w-0 justify-between gap-2">
                        <span className="truncate" title={item.name}>
                            {item.name}
                        </span>
                        <span className="shrink-0 tabular-nums">{item.recordedOn ? formatYen(item.value) : "記録なし"}</span>
                    </li>
                ))}
            </ul>
        </details>
    )
}

/**
 * 投資資産の評価額で出している口座（#1030）の、家計簿の残高。損益は出さない（#1582）。
 * スマホでは見出しを縮める
 */
function InvestmentBookLine({ investment }: { investment: NonNullable<AccountValuation["investment"]> }) {
    return (
        <span className="text-xs text-muted-foreground tabular-nums">
            家計簿<span className="hidden sm:inline">の残高</span> {formatYen(investment.ledgerBalance)}
        </span>
    )
}

/** 資産カテゴリを親→子の順に、深さ付きで並べる（親が見つからないカテゴリは最上位として扱う） */
function orderCategoryTree(categories: AssetCategoryChoice[]): { category: AssetCategoryChoice; depth: number }[] {
    const ids = new Set(categories.map((c) => c.id))
    const result: { category: AssetCategoryChoice; depth: number }[] = []
    const seen = new Set<number>()
    const walk = (parentId: number | null, depth: number) => {
        for (const c of categories) {
            const parent = c.parentId != null && ids.has(c.parentId) ? c.parentId : null
            if (parent !== parentId || seen.has(c.id)) continue
            seen.add(c.id)
            result.push({ category: c, depth })
            walk(c.id, depth + 1)
        }
    }
    walk(null, 0)
    return result
}

/**
 * 口座の中身として結び付ける資産カテゴリ（#970）。証券口座なら銘柄ごとのカテゴリを選ぶ。
 * 親カテゴリを選ぶと子もこの口座の中身になる。ほかの口座に結び付いたカテゴリを選ぶと、保存したときにこの口座へ移る
 */
function AssetCategoryLinkField({
    accountId,
    accounts,
    categories,
    selected,
    onChange,
}: {
    accountId: number | null
    accounts: LedgerAccountView[]
    categories: AssetCategoryChoice[]
    selected: number[]
    onChange: (ids: number[]) => void
}) {
    const accountNames = new Map(accounts.map((a) => [a.id, a.name]))
    const selectedSet = new Set(selected)
    const tree = orderCategoryTree(categories)
    const byId = new Map(categories.map((c) => [c.id, c]))
    // 祖先が選ばれているカテゴリは、親に含まれるので個別には選ばせない
    const coveredByAncestor = (c: AssetCategoryChoice) => {
        const seen = new Set<number>()
        let cur = c.parentId != null ? byId.get(c.parentId) : undefined
        while (cur && !seen.has(cur.id)) {
            if (selectedSet.has(cur.id)) return true
            seen.add(cur.id)
            cur = cur.parentId != null ? byId.get(cur.parentId) : undefined
        }
        return false
    }
    const toggle = (id: number, checked: boolean) =>
        onChange(checked ? [...selected.filter((x) => x !== id), id] : selected.filter((x) => x !== id))

    return (
        <FormAccordion title="中身の資産カテゴリ（任意）" summary={selected.length > 0 ? `${selected.length}件選択中` : undefined}>
            <Label id="account-asset-label" className="sr-only">
                中身の資産カテゴリ（任意）
            </Label>
            {categories.length === 0 ? (
                <span className="text-xs text-muted-foreground">資産カテゴリがありません</span>
            ) : (
                <div
                    role="group"
                    aria-labelledby="account-asset-label"
                    className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md border p-2"
                >
                    {tree.map(({ category: c, depth }) => {
                        const covered = coveredByAncestor(c)
                        const checked = selectedSet.has(c.id) || covered
                        const other = c.ledgerAccountId != null && c.ledgerAccountId !== accountId ? accountNames.get(c.ledgerAccountId) : undefined
                        const inputId = `account-asset-${c.id}`
                        return (
                            <div key={c.id} className="flex min-w-0 items-center gap-2" style={{ paddingLeft: depth * 16 }}>
                                <Checkbox
                                    id={inputId}
                                    checked={checked}
                                    disabled={covered}
                                    onCheckedChange={(value) => toggle(c.id, value === true)}
                                />
                                <label htmlFor={inputId} className={cn("min-w-0 truncate text-sm", covered && "text-muted-foreground")}>
                                    {c.name}
                                    {covered && <span className="ml-1 text-xs">（親に含む）</span>}
                                    {!covered && other && (
                                        <span className="ml-1 text-xs text-amber-700 dark:text-amber-400">
                                            （{selectedSet.has(c.id) ? `${other}から移します` : `${other}の中身`}）
                                        </span>
                                    )}
                                </label>
                            </div>
                        )
                    })}
                </div>
            )}
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                同じお金のカテゴリがあれば選んでください
                <HelpTip>
                    証券口座は銘柄ごと、銀行は預金のカテゴリを選びます。親カテゴリを選ぶと子も含みます。
                    選ばないと家計簿の残高と二重に数えます。用途の判定と初期残高の候補にも使います。
                </HelpTip>
            </div>
        </FormAccordion>
    )
}

/** 口座編集ダイアログの、普段は使わない項目を畳むアコーディオン（#1084）。初期は閉じる */
function FormAccordion({ title, summary, children }: { title: string; summary?: React.ReactNode; children: React.ReactNode }) {
    return (
        <Collapsible className="rounded-lg border">
            <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium">
                <span className="min-w-0 truncate">{title}</span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                    {summary}
                    <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-3 border-t px-3 py-3">{children}</CollapsibleContent>
        </Collapsible>
    )
}

/** 間違えて作った口座の後始末（#899）。普段は使わないので、小さな文字の入口だけを出し、開いて口座名を入れるまで消せない */
function DeleteAccountSection({
    account,
    busy,
    onDelete,
}: {
    account: LedgerAccountView
    busy: boolean
    onDelete: (account: LedgerAccountView, confirmName: string) => Promise<void>
}) {
    const [open, setOpen] = React.useState(false)
    const [impact, setImpact] = React.useState<AccountDeletionImpact | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [confirmName, setConfirmName] = React.useState("")

    const toggle = async () => {
        const next = !open
        setOpen(next)
        setConfirmName("")
        setError(null)
        if (!next) return
        const result = await getAccountDeletionImpactAction(account.id)
        if (result.success) setImpact(result.impact)
        else setError(result.error)
    }

    return (
        <div className="flex flex-col gap-2">
            <button
                type="button"
                className="self-start text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground"
                aria-expanded={open}
                onClick={toggle}
            >
                口座を削除する…
            </button>
            {open && (
                <div className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <strong className="text-destructive">この口座と取引を削除します（取り消せません）</strong>
                    {error && <span className="text-destructive">{error}</span>}
                    {impact && (
                        <ul className="flex list-disc flex-col gap-0.5 pl-5">
                            <li>口座「{impact.name}」</li>
                            <li>
                                この口座の取引 <strong>{impact.entryCount}件</strong>（品目・立て替えの記録も消えます）
                            </li>
                            {impact.transferCount > 0 && (
                                <li>
                                    うち他の口座との振替 <strong>{impact.transferCount}件</strong>（相手の口座の残高が変わります）
                                </li>
                            )}
                            <li>取り込み元の口座の対応・この口座への振替ルール</li>
                        </ul>
                    )}
                    <p className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
                        Zaimから取り込んだ明細は、削除した取引として扱い、取り込み直しても作り直しません。
                    </p>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-delete-confirm">確認のため口座名を入力</Label>
                        <Input
                            id="account-delete-confirm"
                            value={confirmName}
                            onChange={(e) => setConfirmName(e.target.value)}
                            placeholder={account.name}
                            autoComplete="off"
                        />
                    </div>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" size="sm" onClick={toggle}>
                            やめる
                        </Button>
                        <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={busy || !impact || confirmName.trim() !== account.name}
                            onClick={() => onDelete(account, confirmName)}
                        >
                            {busy && <Loader2 className="animate-spin" />}
                            口座と取引を削除する
                        </Button>
                    </div>
                </div>
            )}
        </div>
    )
}

/**
 * 口座を別の口座へ結合する（#973）。二重に作った口座などを1つにまとめる。
 * 結合先を選ぶと、移る取引・消える振替の件数と結合後の残高を出し、結合元の口座名を入れるまで結合できない
 */
export function MergeAccountDialog({
    source,
    accounts,
    onClose,
    onSaved,
}: {
    source: LedgerAccountView | null
    accounts: LedgerAccountView[]
    onClose: () => void
    onSaved: () => void
}) {
    const [targetId, setTargetId] = React.useState(NONE)
    const [impact, setImpact] = React.useState<AccountMergeImpact | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [confirmName, setConfirmName] = React.useState("")
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        setTargetId(NONE)
        setImpact(null)
        setError(null)
        setConfirmName("")
    }, [source])

    React.useEffect(() => {
        setImpact(null)
        setError(null)
        if (!source || targetId === NONE) return
        let cancelled = false
        getAccountMergeImpactAction(source.id, Number(targetId)).then((result) => {
            if (cancelled) return
            if (result.success) setImpact(result.impact)
            else setError(result.error)
        })
        return () => {
            cancelled = true
        }
    }, [source, targetId])

    const targets = source ? accounts.filter((a) => a.id !== source.id) : []

    const submit = async () => {
        if (!source || targetId === NONE) return
        setSaving(true)
        try {
            const ok = await runWithToast(
                () => mergeAccountAction(source.id, Number(targetId), confirmName),
                "口座を結合しました",
                onSaved
            )
            if (ok) onClose()
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={source !== null} onOpenChange={(open) => !open && !saving && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>「{source?.name}」を別の口座へ結合</DialogTitle>
                    <DialogDescription>
                        この口座の取引・取り込み元の口座の対応・振替ルール・結び付けた資産カテゴリを結合先へ移し、この口座を削除します。元に戻せません。
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-merge-target">結合先</Label>
                        <Select value={targetId} onValueChange={setTargetId} disabled={saving}>
                            <SelectTrigger id="account-merge-target" className="w-full">
                                <SelectValue placeholder="口座を選ぶ" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NONE}>選んでください</SelectItem>
                                {targets.map((a) => (
                                    <SelectItem key={a.id} value={String(a.id)}>
                                        {a.name}
                                        {a.hidden ? "（非表示）" : ""}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <span className="text-xs text-muted-foreground">結合先の種類・用途・反映のしかた・色などの設定はそのまま残ります</span>
                    </div>
                    {error && <span className="text-sm text-destructive">{error}</span>}
                    {impact && (
                        <ul className="flex list-disc flex-col gap-0.5 rounded-lg border p-3 pl-7 text-sm">
                            <li>
                                「{impact.targetName}」へ移す取引 <strong>{impact.movedCount}件</strong>
                            </li>
                            {impact.deletedCount > 0 && (
                                <li>
                                    2つの口座のあいだの振替 <strong>{impact.deletedCount}件</strong> は削除します（同じ口座どうしになるため）
                                </li>
                            )}
                            <li>
                                結合後の残高（家計簿の計算）{" "}
                                <strong className="tabular-nums">{formatYen(impact.mergedBalance)}</strong>（2口座の合計）
                            </li>
                            <li>
                                合計が変わらないよう、結合先の初期残高を <span className="tabular-nums">{formatYen(impact.newOpeningBalance)}</span>{" "}
                                に直します
                            </li>
                        </ul>
                    )}
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="account-merge-confirm">確認のため結合元の口座名を入力</Label>
                        <Input
                            id="account-merge-confirm"
                            value={confirmName}
                            onChange={(e) => setConfirmName(e.target.value)}
                            placeholder={source?.name}
                            autoComplete="off"
                            disabled={saving}
                        />
                    </div>
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={saving}>
                        キャンセル
                    </Button>
                    <Button
                        variant="destructive"
                        onClick={submit}
                        disabled={saving || !impact || !source || confirmName.trim() !== source.name}
                    >
                        {saving && <Loader2 className="animate-spin" />}
                        結合する
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

/** 一覧の印の色（#863）。候補から選ぶか、カラーピッカーで自由に選ぶ。null は自動の色 */
function AccountColorField({
    accountId,
    color,
    onChange,
    previewName,
}: {
    accountId: number | null
    color: string | null
    onChange: (color: string | null) => void
    previewName: string
}) {
    const shown = accountDotColor(accountId, color)
    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
                <Label>一覧での色</Label>
                <HelpTip>明細の一覧で口座名の左に出す点の色です。選ばなければ自動で決まります。</HelpTip>
            </div>
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-12" role="radiogroup" aria-label="一覧での色">
                {ACCOUNT_COLOR_PRESETS.map((preset) => (
                    <button
                        key={preset}
                        type="button"
                        role="radio"
                        aria-checked={color === preset}
                        aria-label={preset}
                        onClick={() => onChange(preset)}
                        className={cn(
                            "size-8 justify-self-center rounded-full transition-shadow sm:size-7",
                            color === preset
                                ? "ring-2 ring-foreground ring-offset-2 ring-offset-background"
                                : "ring-1 ring-black/15 dark:ring-white/20"
                        )}
                        style={{ backgroundColor: preset }}
                    />
                ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent">
                    <input
                        type="color"
                        value={shown}
                        onChange={(e) => onChange(normalizeAccountColor(e.target.value))}
                        className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
                        aria-label="ほかの色を選ぶ"
                    />
                    ほかの色
                </label>
                <Button type="button" variant="outline" size="sm" disabled={color == null} onClick={() => onChange(null)}>
                    自動に戻す
                </Button>
            </div>
            <div className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                <span className="text-muted-foreground">一覧での見え方</span>
                <span className="flex min-w-0 items-center gap-1.5">
                    <i className="size-2 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20" style={{ backgroundColor: shown }} />
                    <span className="truncate">{previewName}</span>
                </span>
            </div>
        </div>
    )
}

/** カード特典（年間の利用額でポイントが貰えるカード）の集計の設定（#1532）。カードの口座だけに出す */
function CardRewardFields({
    enabled,
    startMonth,
    startDay,
    target,
    benefit,
    onEnabled,
    onStartMonth,
    onStartDay,
    onTarget,
    onBenefit,
}: {
    enabled: boolean
    startMonth: string
    startDay: string
    target: string
    benefit: string
    onEnabled: (value: boolean) => void
    onStartMonth: (value: string) => void
    onStartDay: (value: string) => void
    onTarget: (value: string) => void
    onBenefit: (value: string) => void
}) {
    return (
        <FormAccordion title="カード特典の集計" summary={enabled && startMonth !== NONE ? <><span className="mr-2">{startMonth}月{startDay}日起点</span>目標{formatYen(Number(target) || 0)}</> : undefined}>
            <div className="flex items-center gap-2">
                <Checkbox
                    id="account-reward-enabled"
                    checked={enabled}
                    onCheckedChange={(v) => {
                        onEnabled(v === true)
                        if (v === true && startMonth === NONE) onStartMonth(String(Number(new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }).slice(5, 7))))
                    }}
                />
                <Label htmlFor="account-reward-enabled">年間の利用額を集計する</Label>
                <HelpTip>三井住友カードの「年間100万円で1万ポイント」や、ANA JCBカードの「年間100万円で5,000マイル」などに使います。</HelpTip>
            </div>
            {enabled && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-reward-start">年度の起点（カード加入月・起点日）</Label>
                        <div className="grid grid-cols-2 gap-2">
                            <Select value={startMonth} onValueChange={onStartMonth}>
                                <SelectTrigger id="account-reward-start" className="w-full">
                                    <SelectValue placeholder="選んでください" />
                                </SelectTrigger>
                                <SelectContent>
                                    {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                                        <SelectItem key={m} value={String(m)}>
                                            {m}月
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <Select value={startDay} onValueChange={onStartDay}>
                                <SelectTrigger aria-label="年度の起点日" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {Array.from({ length: REWARD_START_DAY_MAX }, (_, i) => i + 1).map((d) => (
                                        <SelectItem key={d} value={String(d)}>
                                            {d}日
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-reward-target">目標額</Label>
                        <CurrencyInput id="account-reward-target" value={target} onChange={onTarget} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                        <Label htmlFor="account-reward-benefit">達成でもらえる特典（任意）</Label>
                        <Input id="account-reward-benefit" value={benefit} maxLength={REWARD_BENEFIT_MAX_LENGTH} placeholder="例: 5,000マイル・10,000ポイント" onChange={(e) => onBenefit(e.target.value)} />
                    </div>
                </div>
            )}
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                集計の数え方
                <HelpTip>
                    起点から12か月を1年度として（ANA JCBカードは12月16日〜翌12月15日）、確定した支出を合計します。
                    電子マネーへのチャージ・年会費・つみたて投資などは自動で対象外にします（取引ごとに切り替えられます）。
                    条件はカードの種類で変わることがあります。
                </HelpTip>
            </div>
        </FormAccordion>
    )
}

/** ポイントの自動計算の設定（PayPayポイントなど。種類がポイントの口座だけに出す） */
function PointAccrualFields({
    sources,
    sourceId,
    startDate,
    ratePercent,
    baseLag,
    bonusLag,
    onSourceId,
    onStartDate,
    onRatePercent,
    onBaseLag,
    onBonusLag,
}: {
    sources: LedgerAccountView[]
    sourceId: string
    startDate: string
    ratePercent: string
    baseLag: string
    bonusLag: string
    onSourceId: (value: string) => void
    onStartDate: (value: string) => void
    onRatePercent: (value: string) => void
    onBaseLag: (value: string) => void
    onBonusLag: (value: string) => void
}) {
    const source = sources.find((a) => String(a.id) === sourceId)
    return (
        <FormAccordion title="利用額からポイントを自動計算" summary={source ? <><span className="mr-2">{source.name}の利用額</span>基本{ratePercent}%</> : undefined}>
            <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="account-point-source">ポイントが貯まる口座（PayPayなど）</Label>
                <Select value={sourceId} onValueChange={onSourceId}>
                    <SelectTrigger id="account-point-source" className="w-full">
                        <SelectValue placeholder="自動計算しない" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={NONE}>自動計算しない</SelectItem>
                        {sources.map((a) => (
                            <SelectItem key={a.id} value={String(a.id)}>
                                {a.name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            {sourceId !== NONE && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-point-start">計算を始める日</Label>
                        <DateField id="account-point-start" value={startDate} onChange={onStartDate} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-point-rate">基本の還元率（%）</Label>
                        <Input id="account-point-rate" inputMode="decimal" value={ratePercent} onChange={(e) => onRatePercent(e.target.value)} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-point-base-lag">基本分が使えるまで（支払いから何日後）</Label>
                        <Input id="account-point-base-lag" inputMode="numeric" value={baseLag} onChange={(e) => onBaseLag(e.target.value)} />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <Label htmlFor="account-point-bonus-lag">ボーナス分が付与されるまで（日後）</Label>
                        <Input id="account-point-bonus-lag" inputMode="numeric" value={bonusLag} onChange={(e) => onBonusLag(e.target.value)} />
                    </div>
                </div>
            )}
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                計算のしかた
                <HelpTip>
                    計算を始める日より前の利用分は、この口座の残高にすでに含まれている前提で数えません。取引ごとの端数は切り捨てます。
                    ボーナスは、PayPay払いの取引の編集で「ポイント還元率」を上書きします（基本を超えた分がボーナス）。PayPayは特典ポイントを支払いの翌日から30日後に付与します（既定31日後）。
                    基本分の付与日はPayPayの公式ヘルプに記載が無いので、アプリの「付与予定」を見て日数を直してください。
                    計算したポイントは取引にならず、残高に足して表示します。アプリの残高とずれたら「残高を合わせる」で直せます
                </HelpTip>
            </div>
        </FormAccordion>
    )
}

/** ETCマイレージ（ETC利用照会の口座）のポイント数・還元額の表示の設定。種類が「その他」の口座だけに出す */
function EtcMileageFields({ enabled, onEnabled }: { enabled: boolean; onEnabled: (value: boolean) => void }) {
    return (
        <FormAccordion title="ETCマイレージ" summary={enabled ? "ポイント・還元額を出す" : undefined}>
            <div className="flex items-center gap-2">
                <Checkbox id="account-mileage-enabled" checked={enabled} onCheckedChange={(v) => onEnabled(v === true)} />
                <Label htmlFor="account-mileage-enabled">ETCマイレージのポイントと還元額を出す（ETC利用照会の口座）</Label>
            </div>
            <p className="text-xs text-muted-foreground">値はMEから取り込みます。還元額は口座の詳細画面で手入力もできます</p>
        </FormAccordion>
    )
}
