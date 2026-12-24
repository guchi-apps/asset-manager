"use client"

import * as React from "react"
import Link from "next/link"
import { Check, Clock, Link2, Loader2, Minus, X } from "lucide-react"
import { toast } from "sonner"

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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatDate, formatYen } from "@/components/ledger/format"
import { SubscriptionSplitSection } from "@/components/ledger/subscription-split"
import {
    attachToStatementAction,
    getAttachPreviewAction,
    getSubscriptionAttachPreviewAction,
    getStatementCandidatesAction,
    getPendingStatementCandidatesAction,
    getSubscriptionLinkStateAction,
    linkSubscriptionAction,
    rejectStatementCandidateAction,
    rejectSubscriptionCandidateAction,
    unlinkSubscriptionAction,
    type AttachRequest,
    type LedgerActionResult,
} from "@/app/actions/ledger"
import { AttachPreviewPanel, receiptPanelPreview, subscriptionPanelPreview } from "@/components/ledger/attach-preview"
import { BILLING_LAG_DAYS, EMAIL_DATE_TOLERANCE_DAYS, LATE_NOTICE_DAYS, NEAR_AMOUNT_RATIO, WIDE_DATE_TOLERANCE_DAYS, type MatchStrength } from "@/lib/ledger-match"
import type { LedgerSubscriptionCandidateView, LedgerSubscriptionState, LedgerSubscriptionView, SubscriptionAttachPreviewView } from "@/lib/ledger-subscription-service"
import type {
    AttachPreviewView,
    PendingStatementCandidateView,
    StatementCandidateRef,
    StatementCandidateView,
    StatementCandidatesView,
} from "@/lib/ledger-receipt-service"
import { cn } from "@/lib/utils"

const OK = "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"

const NG = "border-transparent bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"

/** 一致・不一致ではなく、理由のあるずれ（請求のあとに届いたカード明細。#1690） */
const INFO = "border-transparent bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"

/** 一致していればチェック（緑）、違えばバツ（赤）、比べられなければ横線（色なし） */
function AgreementBadge({ match, children }: { match: boolean | null; children: React.ReactNode }) {
    const Icon = match === null ? Minus : match ? Check : X
    return (
        <Badge variant="outline" className={cn(match === true && OK, match === false && NG, match === null && "text-muted-foreground")}>
            <Icon aria-hidden />
            {children}
        </Badge>
    )
}

/**
 * 一致の度合いのバッジ。日付・金額・店名の3つを、いつも一致・不一致の印つきで出す（#1682）。
 * まとめて引き落としの一部（#1522）は、付けたあとに残るカード明細の金額も出す
 */
export function StrengthBadges({ strength }: { strength: MatchStrength }) {
    return (
        <div className="flex flex-wrap gap-1">
            {strength.billingLag ? (
                <Badge
                    variant="outline"
                    className={INFO}
                    title="請求のメールは、カード会社が実際に請求する日より前に届きます。金額と店名が同じため候補にしています"
                >
                    <Clock aria-hidden />
                    請求の{strength.dayGap}日後
                </Badge>
            ) : strength.lateNotice ? (
                <Badge
                    variant="outline"
                    className={INFO}
                    title="利用料金のお知らせなどのメールは、カード明細の日付より後に届くことがあります。金額と店名が同じため候補にしています"
                >
                    <Clock aria-hidden />
                    明細の{strength.dayGap}日後に届いたメール
                </Badge>
            ) : (
                <AgreementBadge match={strength.dayGap === 0}>{strength.dayGap === 0 ? "同じ日" : `${strength.dayGap}日ずれ`}</AgreementBadge>
            )}
            <AgreementBadge match={strength.sameAmount}>
                {strength.sameAmount ? "金額が同じ" : strength.part ? "金額が違う" : "金額が近い"}
            </AgreementBadge>
            <AgreementBadge match={strength.sameStore}>
                {strength.sameStore === null ? "店名なし" : strength.sameStore ? "店名が近い" : "店名が違う"}
            </AgreementBadge>
            {strength.part && (
                <Badge variant="outline" title="同じ日の複数の支払いが、1回のカード明細にまとめて引き落とされたときの一部です">
                    まとめて引き落としの一部（残り{formatYen(strength.part.remainder)}）
                </Badge>
            )}
            {strength.approximate && !strength.sameAmount && (
                <Badge variant="outline" title="外貨を円に換算した金額などの概算のため、カード明細の金額と一致しないことがあります">
                    外貨・概算
                </Badge>
            )}
        </div>
    )
}

export function stateLabel(c: Pick<StatementCandidateView, "type" | "accountName">): string {
    if (c.type === "receipt") return "家計簿に未登録"
    return c.accountName ? `反映待ち（${c.accountName}）` : "反映待ち（口座未定）"
}

/** 付けるボタンの文言。まとめて引き落としの一部（#1522）は、カード明細へまとめずに分けるので文言を変える */
export function attachLabelOf(type: StatementCandidateRef["type"], base: string): string {
    return type === "part" ? "一部として付ける" : base
}

const keyOf = (ref: StatementCandidateRef) => `${ref.type}:${ref.id}`

/**
 * 確定済みのカード明細に付けられそうなもの（Issue #912）。未登録のレシート・メールと、反映待ちの取引を同じ並びで出す。
 * 付けるとカード明細の品目がレシートの内容になる（金額・日付・口座はカード明細のまま）。
 */
export function StatementCandidateList({
    candidates,
    busy,
    attachLabel = "付ける",
    onAttach,
    onReject,
}: {
    candidates: StatementCandidateView[]
    /** 付けるボタンの文言。「Zaimの確認」の紐付け候補では「紐付ける」（#1480） */
    attachLabel?: string
    /** 処理中の候補のキー（`type:id`）。何か処理中なら全ボタンを止める */
    busy: string | null
    onAttach: (ref: StatementCandidateRef) => void
    onReject?: (ref: StatementCandidateRef) => void
}) {
    return (
        <div className="flex flex-col gap-1.5">
            {candidates.map((c) => {
                const ref = { type: c.type, id: c.id }
                const items = c.items.join("、") + (c.itemCount > c.items.length ? ` 他${c.itemCount - c.items.length}品` : "")
                return (
                    <div key={keyOf(ref)} className="flex min-w-0 flex-col gap-1 rounded-lg border p-2.5">
                        <div className="flex items-baseline justify-between gap-2">
                            <span className="flex min-w-0 items-baseline gap-1.5">
                                {c.sources.map((s) => (
                                    <Badge key={s} variant="outline" className="shrink-0 px-1.5 py-0 text-[11px]">
                                        {s}
                                    </Badge>
                                ))}
                                <span className="min-w-0 truncate text-sm font-medium">{c.place ?? c.items[0] ?? "（店名なし）"}</span>
                            </span>
                            <span className="shrink-0 text-sm font-semibold tabular-nums">{formatYen(c.amount)}</span>
                        </div>
                        <span className="truncate text-xs text-muted-foreground">
                            <span className="mr-3">{formatDate(c.date)}</span>
                            <span className="mr-3">{stateLabel(c)}</span>
                            {items}
                        </span>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <StrengthBadges strength={c.strength} />
                            <div className="flex flex-wrap gap-1.5">
                                {onReject && (
                                    <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => onReject(ref)}>
                                        違う
                                    </Button>
                                )}
                                {c.blocker ? (
                                    <Button asChild size="sm" variant="outline">
                                        <Link href={`/receipts/${c.id}`}>詳細で直す</Link>
                                    </Button>
                                ) : (
                                    <Button type="button" size="sm" disabled={busy !== null} onClick={() => onAttach(ref)}>
                                        {busy === keyOf(ref) && <Loader2 className="animate-spin" />}
                                        {attachLabelOf(c.type, attachLabel)}
                                    </Button>
                                )}
                            </div>
                        </div>
                        {c.blocker && <span className="text-xs text-amber-700 dark:text-amber-400">付けられません: {c.blocker}</span>}
                    </div>
                )
            })}
        </div>
    )
}

/** 付ける・違うを実行し、結果を知らせる。`after` は成功・失敗に関わらず最後に呼ぶ（`attached` は付けられたとき true） */
export function useStatementCandidateActions(after: (attached: boolean) => void | Promise<void>) {
    const [busy, setBusy] = React.useState<string | null>(null)
    const run = async (key: string, action: () => Promise<LedgerActionResult>, success: string, isAttach: boolean) => {
        setBusy(key)
        try {
            const result = await action()
            if (!result.success) toast.error(result.error)
            else toast.success(success)
            await after(isAttach && result.success)
        } finally {
            setBusy(null)
        }
    }
    return {
        busy,
        attach: (entryId: number, ref: StatementCandidateRef, request?: AttachRequest) =>
            run(
                `${entryId}:${keyOf(ref)}`,
                () => attachToStatementAction(entryId, ref, request),
                ref.type === "part" ? "カード明細の一部として確定しました" : "カード明細に付けました",
                true
            ),
        reject: (entryId: number, ref: StatementCandidateRef) =>
            run(`${entryId}:${keyOf(ref)}`, () => rejectStatementCandidateAction(entryId, ref), "候補から外しました", false),
    }
}

/** `useStatementCandidateActions` の busy（`entryId:type:id`）を、1件のカード明細の一覧へ渡す形にする */
export function busyFor(busy: string | null, entryId: number): string | null {
    if (busy === null) return null
    return busy.startsWith(`${entryId}:`) ? busy.slice(String(entryId).length + 1) : "other"
}

/**
 * 反映待ちの取引から見た、付けられるカード明細（#1738）。カード明細側の候補と同じ見た目で並べ、
 * 付ける前に確認ダイアログを出す（反映待ちの日付・口座がカード明細のものになり、元に戻せないため）。
 */
function PendingStatementList({
    cards,
    busy,
    onAttach,
    onReject,
}: {
    cards: PendingStatementCandidateView[]
    /** `useStatementCandidateActions` の busy（`カード明細のid:type:id`） */
    busy: string | null
    onAttach: (statementId: number, ref: StatementCandidateRef) => void
    onReject: (statementId: number, ref: StatementCandidateRef) => void
}) {
    const [confirming, setConfirming] = React.useState<PendingStatementCandidateView | null>(null)
    const shown = confirming
    return (
        <div className="flex flex-col gap-1.5">
            {cards.map(({ statement, candidate }) => {
                const ref = { type: candidate.type, id: candidate.id }
                const key = `${statement.entryId}:${keyOf(ref)}`
                return (
                    <div key={key} className="flex min-w-0 flex-col gap-1 rounded-lg border p-2.5">
                        <div className="flex items-baseline justify-between gap-2">
                            <span className="flex min-w-0 items-baseline gap-1.5">
                                {statement.accountName && (
                                    <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[11px]">
                                        {statement.accountName}
                                    </Badge>
                                )}
                                <span className="min-w-0 truncate text-sm font-medium">{statement.place ?? statement.itemName ?? "（店名なし）"}</span>
                            </span>
                            <span className="shrink-0 text-sm font-semibold tabular-nums">{formatYen(statement.amount)}</span>
                        </div>
                        <span className="truncate text-xs text-muted-foreground">
                            <span className="mr-3">{formatDate(statement.date)}</span>
                            <span className="mr-3">カード明細（確定済み）</span>
                            {statement.itemName && statement.itemName !== statement.place ? statement.itemName : ""}
                        </span>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <StrengthBadges strength={candidate.strength} />
                            <div className="flex flex-wrap gap-1.5">
                                <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => onReject(statement.entryId, ref)}>
                                    違う
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy !== null}
                                    onClick={() => setConfirming({ statement, candidate })}
                                >
                                    {busy === key && <Loader2 className="animate-spin" />}
                                    {candidate.type === "part" ? "一部として付ける" : "カード明細に付ける"}
                                </Button>
                            </div>
                        </div>
                    </div>
                )
            })}
            <AlertDialog open={shown !== null} onOpenChange={(open) => !open && setConfirming(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{shown?.candidate.type === "part" ? "カード明細の一部として付けますか？" : "カード明細に付けますか？"}</AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            {shown ? (
                                <div className="flex flex-col gap-1 text-sm">
                                    {shown.candidate.type === "part" ? (
                                        <>
                                            <span>
                                                {formatDate(shown.candidate.date)}のこの取引（{formatYen(shown.candidate.amount)}）を、{formatDate(shown.statement.date)}の
                                                {shown.statement.accountName ?? "カード"}の明細（{formatYen(shown.statement.amount)}）の一部として確定します。
                                            </span>
                                            <span>・日付 {formatDate(shown.candidate.date)} → {formatDate(shown.statement.date)}</span>
                                            <span>・口座 → {shown.statement.accountName ?? "カード明細の口座"}</span>
                                            <span>
                                                ・カード明細の金額は {formatYen(shown.statement.amount)} → {formatYen(shown.statement.amount - shown.candidate.amount)} に減ります
                                            </span>
                                            <span>品目・定期払いの紐付けはそれぞれに残ります。元には戻せません。</span>
                                        </>
                                    ) : (
                                        <>
                                            <span>
                                                この取引（{formatDate(shown.candidate.date)}）を、{formatDate(shown.statement.date)}の{shown.statement.accountName ?? "カード"}
                                                の明細にまとめます。
                                            </span>
                                            <span>・日付 {formatDate(shown.candidate.date)} → {formatDate(shown.statement.date)}</span>
                                            <span>・口座 → {shown.statement.accountName ?? "カード明細の口座"}</span>
                                            {shown.candidate.amount !== shown.statement.amount && (
                                                <span>・金額 {formatYen(shown.candidate.amount)} → {formatYen(shown.statement.amount)}（差額は品目の行で合わせます）</span>
                                            )}
                                            <span>・品目・レシート・メールはカード明細へ移ります</span>
                                            <span>この取引（{formatDate(shown.candidate.date)}）は消え、元には戻せません。</span>
                                        </>
                                    )}
                                </div>
                            ) : (
                                <div />
                            )}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>やめる</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (!shown) return
                                setConfirming(null)
                                onAttach(shown.statement.entryId, { type: shown.candidate.type, id: shown.candidate.id })
                            }}
                        >
                            付ける
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}

/** サブスクの候補1件。レシート・メールの候補（`StatementCandidateList`）と同じ見た目で並べる（Issue #946） */
function SubscriptionCandidateCard({
    candidate,
    busy,
    onLink,
    onReject,
}: {
    candidate: LedgerSubscriptionCandidateView
    busy: boolean
    onLink: () => void
    onReject: () => void
}) {
    const { strength } = candidate
    return (
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border p-2.5">
            <div className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-baseline gap-1.5">
                    <Badge variant="outline" className="shrink-0 border-transparent bg-teal-100 px-1.5 py-0 text-[11px] text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                        定期払い
                    </Badge>
                    <span className="min-w-0 truncate text-sm font-medium">{candidate.name}</span>
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{subscriptionAmount(candidate)}</span>
            </div>
            <span className="truncate text-xs text-muted-foreground">
                <span className="mr-3">{candidate.billing}</span>
                {candidate.planName && <span className="mr-3">{candidate.planName}</span>}
                {candidate.ended ? "解約済み" : candidate.nextBillingDay ? `次回 ${formatDate(candidate.nextBillingDay)}` : ""}
            </span>
            {candidate.accountMismatch && (
                <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                    ⚠ 登録した支払い方法は「{candidate.accountMismatch.registeredName}」で、この取引の口座は「{candidate.accountMismatch.actualName}」です
                </span>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                    <Badge variant="outline" className={cn(strength.sameAmount && OK)}>
                        {strength.variableAmount ? "金額は毎回変わる" : strength.sameAmount ? "金額が同じ" : strength.nearAmount ? "金額が近い" : "金額が違う"}
                    </Badge>
                    {strength.dayGap !== null && (
                        <Badge variant="outline" className={cn(strength.dayGap === 0 && OK)}>
                            {strength.dayGap === 0 ? "支払日が同じ" : `支払日と${strength.dayGap}日ずれ`}
                        </Badge>
                    )}
                    {strength.placeMatch && (
                        <Badge variant="outline" className={OK}>
                            過去と同じお店
                        </Badge>
                    )}
                    {strength.nameMatch && (
                        <Badge variant="outline" className={OK}>
                            名前が近い
                        </Badge>
                    )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onReject}>
                        違う
                    </Button>
                    <Button type="button" size="sm" disabled={busy} onClick={onLink}>
                        紐付ける
                    </Button>
                </div>
            </div>
        </div>
    )
}

function subscriptionAmount(s: LedgerSubscriptionView): string {
    const text = s.currency === "USD" ? `$${s.amount.toLocaleString("en-US")}` : formatYen(s.amount)
    return s.variableAmount ? `約${text}` : text
}

/**
 * 取引の画面の「この支払いに紐付ける」（Issue #912・#946）。確定済みと反映待ち（#1330）の支出で出す。
 * レシート・メール（確定済みのカード明細にだけ）とサブスクの候補を同じ並びで出し、種別バッジで見分ける。
 * 反映待ちの取引ではレシート・メールの候補が無い（`view` が null）代わりに、付けられるカード明細（`cards`。#1738）とサブスクが出る。
 * - レシート・メールを付けると取引の品目が変わるので、`onAttached` で編集画面を閉じてもらう
 *   （開いたままの入力内容で保存すると、付けた品目を上書きする）
 * - サブスクは印を付けるだけで取引は変わらないので閉じない。`onSubscriptionChanged` で一覧だけ更新してもらう
 * 既定は金額が同じ・前後3日の候補。「条件を広げて探す」で前後7日・金額±10%まで出す。
 */
export function StatementReceiptPanel({
    entryId,
    onAttached,
    onSubscriptionChanged,
}: {
    entryId: number
    onAttached: () => void
    onSubscriptionChanged: () => void
}) {
    const [view, setView] = React.useState<StatementCandidatesView | null>(null)
    // 反映待ちの取引のときだけ、付けられるカード明細（#1738）。反映待ちでなければ null
    const [cards, setCards] = React.useState<PendingStatementCandidateView[] | null>(null)
    const [subs, setSubs] = React.useState<LedgerSubscriptionState | null>(null)
    const [loaded, setLoaded] = React.useState(false)
    const [wide, setWide] = React.useState(false)
    const [subBusy, setSubBusy] = React.useState(false)
    const [choice, setChoice] = React.useState("")

    const load = React.useCallback(async () => {
        const [receipts, statements, subscriptions] = await Promise.all([
            getStatementCandidatesAction(entryId, wide),
            getPendingStatementCandidatesAction(entryId, wide),
            getSubscriptionLinkStateAction(entryId, wide),
        ])
        setView(receipts)
        setCards(statements)
        setSubs(subscriptions)
        setLoaded(true)
    }, [entryId, wide])

    React.useEffect(() => {
        void load()
    }, [load])

    const { busy, attach, reject } = useStatementCandidateActions(async (attached) => {
        if (attached) onAttached()
        else await load()
    })

    const runSubscription = async (action: () => Promise<LedgerActionResult>, success: string | null, changed: boolean) => {
        setSubBusy(true)
        try {
            const result = await action()
            if (!result.success) toast.error(result.error)
            else if (success) toast.success(success)
            await load()
            if (result.success && changed) onSubscriptionChanged()
        } finally {
            setSubBusy(false)
        }
    }

    // 未登録のレシート・メールは、付ける前に変更内容を見せて項目ごとに選んでもらう（#947）。反映待ちの取引は従来どおり
    const [preview, setPreview] = React.useState<{ ref: StatementCandidateRef; view: AttachPreviewView } | null>(null)
    const [loadingPreview, setLoadingPreview] = React.useState<string | null>(null)
    const startAttach = async (ref: StatementCandidateRef) => {
        if (ref.type !== "receipt") return void attach(entryId, ref)
        setLoadingPreview(keyOf(ref))
        try {
            const result = await getAttachPreviewAction(entryId, ref.id)
            if (!result.success) toast.error(result.error)
            else setPreview({ ref, view: result.data })
        } finally {
            setLoadingPreview(null)
        }
    }

    // サブスクも、紐付ける前に変更内容を見せて項目ごとに選んでもらう（#957）
    const [subPreview, setSubPreview] = React.useState<SubscriptionAttachPreviewView | null>(null)
    const startLink = async (subscriptionId: number) => {
        setSubBusy(true)
        try {
            const result = await getSubscriptionAttachPreviewAction(entryId, subscriptionId)
            if (!result.success) toast.error(result.error)
            else setSubPreview(result.data)
        } finally {
            setSubBusy(false)
        }
    }

    if (!loaded) return null
    if (subPreview) {
        const shown = subPreview
        return (
            <AttachPreviewPanel
                preview={subscriptionPanelPreview(shown)}
                busy={subBusy}
                onBack={() => setSubPreview(null)}
                onConfirm={(select) => {
                    setSubPreview(null)
                    // 品目・店名を書き換えたら、開いている編集画面の入力内容で上書きしないよう閉じてもらう。変えなければ一覧だけ更新する
                    const changesEntry = (select.lines && shown.plan.lines.changes) || (select.place && shown.plan.place.changes) || (select.category && shown.plan.category.changes)
                    void (async () => {
                        setSubBusy(true)
                        try {
                            const result = await linkSubscriptionAction(entryId, shown.subscription.id, { select, expectedUpdatedAt: shown.entryUpdatedAt })
                            if (!result.success) toast.error(result.error)
                            else toast.success("定期払いに紐付けました")
                            await load()
                            if (result.success) {
                                if (changesEntry) onAttached()
                                else onSubscriptionChanged()
                            }
                        } finally {
                            setSubBusy(false)
                        }
                    })()
                }}
            />
        )
    }
    if (preview) {
        return (
            <AttachPreviewPanel
                preview={receiptPanelPreview(preview.view)}
                busy={busy !== null}
                onBack={() => setPreview(null)}
                onConfirm={(select) => {
                    const { ref, view: shown } = preview
                    setPreview(null)
                    void attach(entryId, ref, { select, expectedUpdatedAt: shown.entryUpdatedAt })
                }}
            />
        )
    }
    const receiptCandidates = view?.candidates ?? []
    const subCandidates = subs?.candidates ?? []
    const linked = subs?.linked ?? null
    const choices = subs?.choices.filter((c) => c.id !== linked?.id) ?? []
    const statementCards = cards ?? []
    // レシートの対象外（カード明細でない・もう付いている）で、反映待ちでもなく、サブスクも1件も無いなら出さない。
    // 反映待ちの取引は、候補が無くても「条件を広げて探す」へ届くように出す（#1738）
    if (!view && !cards && !subs) return null
    if (!view && !cards && choices.length === 0 && !linked) return null

    const count = receiptCandidates.length + statementCards.length + subCandidates.length
    const hasPending = receiptCandidates.some((c) => c.type === "pending")
    const hasPart = receiptCandidates.some((c) => c.type === "part")
    return (
        <div className="flex flex-col gap-2 rounded-xl border border-primary/40 p-3">
            <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                    <Link2 className="size-4" />
                    この支払いに紐付ける
                </span>
                {linked ? (
                    <Badge variant="outline" className={OK}>
                        紐付け済み
                    </Badge>
                ) : (
                    count > 0 && <Badge variant="secondary">候補 {count}</Badge>
                )}
            </div>
            {linked && (
                <div className="flex min-w-0 flex-col gap-1.5 rounded-lg bg-emerald-50 p-2.5 dark:bg-emerald-950/30">
                    <div className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                            <Badge variant="outline" className="shrink-0 border-transparent bg-teal-100 px-1.5 py-0 text-[11px] text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                                定期払い
                            </Badge>
                            <span className="min-w-0 truncate text-sm font-medium">{linked.name}</span>
                        </span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{subscriptionAmount(linked)}</span>
                    </div>
                    <span className="truncate text-xs text-muted-foreground">
                        <span className="mr-3">{linked.billing}</span>
                        {linked.planName && <span className="mr-3">{linked.planName}</span>}
                        {linked.ended ? "解約済み" : linked.nextBillingDay ? `次回 ${formatDate(linked.nextBillingDay)}` : ""}
                    </span>
                    {linked.accountMismatch && (
                        <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                            ⚠ 登録した支払い方法は「{linked.accountMismatch.registeredName}」で、この取引の口座は「{linked.accountMismatch.actualName}」です
                        </span>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                        <Button asChild size="sm" variant="outline">
                            <Link href="/subscriptions">定期払いを開く</Link>
                        </Button>
                        <Button type="button" size="sm" variant="ghost" disabled={subBusy} onClick={() => void runSubscription(() => unlinkSubscriptionAction(entryId), "定期払いの紐付けを外しました", true)}>
                            外す
                        </Button>
                    </div>
                </div>
            )}
            {view && (
                <p className="text-xs text-muted-foreground">
                    {receiptCandidates.length > 0
                        ? `このカード明細と同じ支払いかもしれないものです。レシート・メールを付けると品目がレシートの内容になります（金額・日付・口座はカード明細のまま）。${
                              hasPending
                                  ? "反映待ちの取引を付けると、その取引はカード明細にまとまって元には戻せません（レシート・メールは、あとから外せます）。"
                                  : "あとから外せます。"
                          }${
                              hasPart
                                  ? "「まとめて引き落としの一部」を付けると、その取引はこのカード明細の口座・日付で確定し、このカード明細の金額はその分だけ減ります（品目・定期払いの紐付けはそれぞれに残ります）。"
                                  : ""
                          }`
                        : wide
                          ? `前後${WIDE_DATE_TOLERANCE_DAYS}日・金額±${NEAR_AMOUNT_RATIO * 100}%の中にも、付けられるレシート・メールはありません。`
                          : `同じ金額・前後${EMAIL_DATE_TOLERANCE_DAYS}日の中に、付けられるレシート・メールはありません。`}
                </p>
            )}
            {cards && (
                <p className="text-xs text-muted-foreground">
                    {statementCards.length > 0
                        ? "この取引と同じ支払いかもしれないカード明細です。付けると、この取引はカード明細にまとまり、日付・口座・金額はカード明細のものになります（品目・レシート・メールはカード明細へ移ります）。元には戻せません。"
                        : wide
                          ? `前後${WIDE_DATE_TOLERANCE_DAYS}日・金額±${NEAR_AMOUNT_RATIO * 100}%の中にも、付けられるカード明細はありません。カード明細が届くと候補に出ます。`
                          : `同じ金額・前後${EMAIL_DATE_TOLERANCE_DAYS}日の中に、付けられるカード明細はありません（金額と店名が同じなら、${LATE_NOTICE_DAYS}日前から${BILLING_LAG_DAYS}日後のカード明細まで探します）。`}
                </p>
            )}
            {statementCards.length > 0 && (
                <PendingStatementList
                    cards={statementCards}
                    busy={busy}
                    onAttach={(statementId, ref) => void attach(statementId, ref)}
                    onReject={(statementId, ref) => void reject(statementId, ref)}
                />
            )}
            {receiptCandidates.length > 0 && view && (
                <StatementCandidateList
                    candidates={receiptCandidates}
                    busy={loadingPreview ?? busyFor(busy, entryId)}
                    onAttach={(ref) => void startAttach(ref)}
                    onReject={(ref) => void reject(entryId, ref)}
                />
            )}
            {subCandidates.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <p className="text-xs text-muted-foreground">定期払いは印を付けるだけで、金額・日付・品目は変わりません。あとから外せます。</p>
                    {subCandidates.map((c) => (
                        <SubscriptionCandidateCard
                            key={c.id}
                            candidate={c}
                            busy={subBusy}
                            onLink={() => void startLink(c.id)}
                            onReject={() => void runSubscription(() => rejectSubscriptionCandidateAction(entryId, c.id), "候補から外しました", false)}
                        />
                    ))}
                </div>
            )}
            {choices.length > 0 && (
                <div className="flex items-center gap-1.5">
                    <Select value={choice} onValueChange={setChoice}>
                        <SelectTrigger className="h-9 min-w-0 flex-1" aria-label="定期払いを一覧から選ぶ">
                            <SelectValue placeholder={linked ? "別の定期払いに付け替える" : "候補に無い定期払いを一覧から選ぶ"} />
                        </SelectTrigger>
                        <SelectContent>
                            {choices.map((c) => (
                                <SelectItem key={c.id} value={String(c.id)}>
                                    {c.name}
                                    {c.ended ? "（解約済み）" : ""}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button
                        type="button"
                        size="sm"
                        disabled={subBusy || choice === ""}
                        onClick={() => void startLink(Number(choice)).then(() => setChoice(""))}
                    >
                        {subBusy && <Loader2 className="animate-spin" />}
                        紐付ける
                    </Button>
                </div>
            )}
            {subs?.split && !linked && <SubscriptionSplitSection entryId={entryId} split={subs.split} onSplit={onAttached} />}
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {!wide ? (
                    <button type="button" className="text-primary underline underline-offset-4" onClick={() => setWide(true)}>
                        条件を広げて探す（前後{WIDE_DATE_TOLERANCE_DAYS}日・金額±{NEAR_AMOUNT_RATIO * 100}%）
                    </button>
                ) : (
                    <button type="button" className="text-primary underline underline-offset-4" onClick={() => setWide(false)}>
                        同じ金額だけに戻す
                    </button>
                )}
                <Link className="text-primary underline underline-offset-4" href="/receipts">
                    レシート・メールの一覧
                </Link>
            </div>
        </div>
    )
}
