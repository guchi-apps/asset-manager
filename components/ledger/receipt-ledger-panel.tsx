"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRight, Landmark, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { AccountPickerPane, EXTERNAL_POINT, LATER } from "@/components/ledger/account-picker-pane"
import { formatDate, formatYen } from "@/components/ledger/format"
import {
    getAttachPreviewAction,
    getReceiptLedgerStateAction,
    registerReceiptToLedgerAction,
    unregisterReceiptFromLedgerAction,
    type AttachRequest,
    type ReceiptLedgerState,
} from "@/app/actions/ledger"
import { AttachPreviewPanel, receiptPanelPreview } from "@/components/ledger/attach-preview"
import type { AttachPreviewView, LedgerCandidateView } from "@/lib/ledger-receipt-service"
import { PointEarningsSection, type PointEarningDraft } from "@/components/ledger/point-earnings-section"
import { parseYen } from "@/lib/ledger-input"
import { pointsFor } from "@/lib/point-accrual"
import { buildReceiptPointEarnings, receiptAutoPoint } from "@/lib/receipt-points"
import { buildReceiptSplit, type ReceiptSplitDraft } from "@/lib/receipt-payment-split"
import { HelpTip } from "@/components/ui/help-tip"

const STATUS_LABELS: Record<string, string> = {
    CONFIRMED: "確定",
    PENDING_STATEMENT: "反映待ち",
    MATCH_PENDING: "紐付け待ち",
}

type Setter<T> = React.Dispatch<React.SetStateAction<T>>

/** 「支払いを分ける」で足した1行。`accountId` は口座のid・`EXTERNAL_POINT`・未選択（空文字） */
export interface PayRowDraft {
    key: number
    accountId: string
    amount: string
}

let payRowKey = 0
export const newPayRow = (accountId = "", amount = ""): PayRowDraft => ({ key: ++payRowKey, accountId, amount })

type PaySplitState = { enabled: boolean; rows: PayRowDraft[] }

/** 家計簿への登録の途中経過。確認画面が作り直されても失わないよう、画面の外に持てるようにする（#1521） */
type ReceiptLedgerSession = {
    state: ReceiptLedgerState | null
    setState: Setter<ReceiptLedgerState | null>
    accountId: string
    setAccountId: Setter<string>
    busy: boolean
    setBusy: Setter<boolean>
    candidates: LedgerCandidateView[] | null
    setCandidates: Setter<LedgerCandidateView[] | null>
    preview: AttachPreviewView | null
    setPreview: Setter<AttachPreviewView | null>
    /** 支払いの分け方。触っていなければ null（保存済みのポイント分から組み立てる） */
    paySplit: PaySplitState | null
    setPaySplit: Setter<PaySplitState | null>
    /** 支払いを分けた登録で、付け先に選んで確認中の取引 */
    splitTarget: LedgerCandidateView | null
    setSplitTarget: Setter<LedgerCandidateView | null>
    /** 「ポイント還元」の入力（#1933）。保存するのは家計簿への登録のときだけ */
    points: PointState
    setPoints: Setter<PointState>
}

/** `auto` は自動計算の行に入れたポイント数（空は自動計算のまま）、`rows` は手入力のポイントカードの行 */
type PointState = { auto: string; rows: PointEarningDraft[] }

function useReceiptLedgerSessionState(): ReceiptLedgerSession {
    const [state, setState] = React.useState<ReceiptLedgerState | null>(null)
    const [accountId, setAccountId] = React.useState(LATER)
    const [busy, setBusy] = React.useState(false)
    const [candidates, setCandidates] = React.useState<LedgerCandidateView[] | null>(null)
    /** 付け先を選んだあと、付ける前に見せる変更内容（#947） */
    const [preview, setPreview] = React.useState<AttachPreviewView | null>(null)
    const [paySplit, setPaySplit] = React.useState<PaySplitState | null>(null)
    const [splitTarget, setSplitTarget] = React.useState<LedgerCandidateView | null>(null)
    const [points, setPoints] = React.useState<PointState>({ auto: "", rows: [] })
    return { state, setState, accountId, setAccountId, busy, setBusy, candidates, setCandidates, preview, setPreview, paySplit, setPaySplit, splitTarget, setSplitTarget, points, setPoints }
}

const ReceiptLedgerSessionContext = React.createContext<ReceiptLedgerSession | null>(null)

/**
 * 登録の途中経過（候補・変更内容の確認・選んだ口座・処理中）を、確認画面（`ReceiptEditor`）の外で持つ（#1521）。
 *
 * 確認画面は品目idを `key` にしており（#663）、登録の前の保存（`updateReceipt`）は品目行を作り直してidが変わるため、
 * 保存のたびに画面ごと作り直される。途中経過を画面の中に持つと、「同じ支払いかもしれない取引」の候補が
 * 出た直後に消えていた。レシートが変わったら持ち越さないよう、`receiptId` を `key` にして置く。
 */
export function ReceiptLedgerSessionProvider({ children }: { children: React.ReactNode }) {
    const session = useReceiptLedgerSessionState()
    return <ReceiptLedgerSessionContext.Provider value={session}>{children}</ReceiptLedgerSessionContext.Provider>
}

export interface ReceiptPaySplit extends ReceiptSplitDraft {
    enabled: boolean
    rows: PayRowDraft[]
    toggle: (enabled: boolean) => void
    setRows: (rows: PayRowDraft[]) => void
}

/**
 * 「支払いを分ける」の状態（#1692・#1694）。確認画面は保存のたびに作り直されるので、行は画面の外の途中経過に持つ。
 * 保存してあるのはアプリ外のポイントの合計だけで、口座の行は登録するまでの入力。
 */
export function useReceiptPaySplit(savedPointAmount: number | null, totalAmount: number | null): ReceiptPaySplit {
    const local = useReceiptLedgerSessionState()
    const session = React.useContext(ReceiptLedgerSessionContext) ?? local
    const { paySplit, setPaySplit, setCandidates, setPreview, setSplitTarget, accountId } = session
    const [initial] = React.useState<PaySplitState>(() =>
        savedPointAmount != null && savedPointAmount > 0
            ? { enabled: true, rows: [newPayRow(EXTERNAL_POINT, String(savedPointAmount))] }
            : { enabled: false, rows: [newPayRow()] }
    )
    const { enabled, rows } = paySplit ?? initial
    const change = (next: PaySplitState) => {
        setPaySplit(next)
        // 分け方を変えたら、前の内容で探した付け先は使わない
        setCandidates(null)
        setPreview(null)
        setSplitTarget(null)
    }
    const draft = buildReceiptSplit(
        accountId === LATER ? null : Number(accountId),
        enabled
            ? rows.map((r) => ({
                  point: r.accountId === EXTERNAL_POINT,
                  accountId: r.accountId === EXTERNAL_POINT || r.accountId === "" ? null : Number(r.accountId),
                  amount: r.amount.trim() === "" ? null : parseYen(r.amount),
              }))
            : [],
        totalAmount
    )
    return {
        ...draft,
        enabled,
        rows,
        toggle: (checked) => change({ enabled: checked, rows: checked ? rows : [newPayRow()] }),
        setRows: (next) => change({ enabled, rows: next }),
    }
}

/**
 * レシート・メールを家計簿へ登録する（Issue #818）。Zaimへは何も送らない。
 *
 * 既定は「あとで決める」。口座未定の反映待ちで登録し、カード明細が届いたら確認待ちの画面で人が確かめて口座を決める（#859）。
 * 現金・PayPayなど明細の届かない口座を選んだときだけ、その場で確定する。同じ金額・日付の取引（すでに届いたカード明細など）が
 * あれば、1件でも付けるかを選んでもらう。
 * 登録の前に、画面の編集内容を保存する（`beforeRegister`）。
 *
 * 画面では「支払い方法」を店舗名の下、「登録ボタン」を最後に置く（#1088）ため、状態は `useReceiptLedger` が持ち、
 * `ReceiptLedgerAccount`・`ReceiptLedgerRegister` の2つへ渡す。
 */
export function useReceiptLedger({
    receiptId,
    beforeRegister,
    disabledReason,
    fullPointPayment = false,
    paySplit = null,
    onRegistered,
}: {
    receiptId: number
    /** 全額をポイント・クーポンで払った（支払0円）レシート（#1693）。口座を選ばずに、0円の支出として確定で登録する */
    fullPointPayment?: boolean
    /** 家計簿への登録に成功したあと（候補選択・失敗では呼ばない） */
    onRegistered?: () => void
    beforeRegister: () => Promise<boolean>
    disabledReason: string | null
    /** 「支払いを分ける」の状態。口座の行があれば、分けた支払いとして登録する（#1694） */
    paySplit?: ReceiptPaySplit | null
}) {
    // 画面の外に途中経過があればそれを使う（#1521）。無ければこの画面の中に持つ
    const local = useReceiptLedgerSessionState()
    const session = React.useContext(ReceiptLedgerSessionContext) ?? local
    const { state, setState, accountId, setAccountId, busy, setBusy, candidates, setCandidates, preview, setPreview, splitTarget, setSplitTarget, points, setPoints } = session
    const split = paySplit?.split ?? null
    const autoPoint = state
        ? receiptAutoPoint({
              accounts: state.accounts,
              pointAccounts: state.pointAccounts,
              accountId: accountId === LATER ? null : Number(accountId),
              split,
              paid: paySplit?.paid ?? null,
          })
        : null
    /** 口座の選択ページを開いている（手入力の口座選択と同じ右スライドのページ。#1295） */
    const [picking, setPicking] = React.useState(false)
    /** 選んでいるのが足した行の口座なら、その行。null は1行目の支払い口座 */
    const [pickingRow, setPickingRow] = React.useState<number | null>(null)

    const load = React.useCallback(async () => {
        const next = await getReceiptLedgerStateAction(receiptId)
        setState(next)
        if (next?.ledgerAccountId) setAccountId(String(next.ledgerAccountId))
    }, [receiptId, setState, setAccountId])

    React.useEffect(() => {
        void load()
    }, [load])

    const chooseAccount = (value: string) => {
        if (pickingRow === null) setAccountId(value)
        else paySplit?.setRows(paySplit.rows.map((r) => (r.key === pickingRow ? { ...r, accountId: value } : r)))
        setCandidates(null)
        setSplitTarget(null)
        setPicking(false)
    }

    // 選択ページを開いたら「戻る」へ、閉じたら口座の行へフォーカスを移す。Escでも戻る
    const pickedOnce = React.useRef(false)
    React.useEffect(() => {
        if (picking) {
            pickedOnce.current = true
            const frame = window.setTimeout(() => document.getElementById("ledger-account-back")?.focus({ preventScroll: true }), 0)
            const onKey = (event: KeyboardEvent) => {
                if (event.key === "Escape") setPicking(false)
            }
            window.addEventListener("keydown", onKey)
            return () => {
                window.clearTimeout(frame)
                window.removeEventListener("keydown", onKey)
            }
        }
        if (pickedOnce.current) {
            const id = pickingRow === null ? `receipt-ledger-account-${receiptId}` : `receipt-pay-row-${pickingRow}`
            document.getElementById(id)?.focus({ preventScroll: true })
        }
    }, [picking, pickingRow, receiptId])

    /** 付け先の取引を選んだら、すぐ付けずに変更内容を見せる */
    const showPreview = async (targetEntryId: number) => {
        setBusy(true)
        try {
            if (!(await beforeRegister())) return
            const result = await getAttachPreviewAction(targetEntryId, receiptId, accountId === LATER ? null : Number(accountId))
            if (!result.success) toast.error(result.error)
            else setPreview(result.data)
        } finally {
            setBusy(false)
        }
    }

    const register = async (targetEntryId?: number, attach?: AttachRequest) => {
        setBusy(true)
        try {
            if (!(await beforeRegister())) return
            const result = await registerReceiptToLedgerAction(
                receiptId,
                accountId === LATER ? null : Number(accountId),
                targetEntryId,
                attach,
                split,
                buildReceiptPointEarnings(autoPoint?.account.id ?? null, points.auto, points.rows)
            )
            if (!result.success) {
                toast.error(result.error)
                return
            }
            if (result.data.result === "choose") {
                setCandidates(result.data.candidates)
                toast.info("同じ支払いかもしれない取引があります。付けるか選んでください")
                return
            }
            setCandidates(null)
            setPreview(null)
            setSplitTarget(null)
            toast.success(
                result.data.result === "attached"
                    ? "カード明細などの取引の内訳として家計簿に登録しました"
                    : result.data.status === "PENDING_STATEMENT"
                      ? accountId === LATER && !split
                          ? "口座未定で家計簿に登録しました（カード明細が届いたら確認します）"
                          : "反映待ちとして家計簿に登録しました（カード明細が届いたら確認します）"
                      : "家計簿に登録しました"
            )
            await load()
            onRegistered?.()
        } finally {
            setBusy(false)
        }
    }

    const unregister = async () => {
        setBusy(true)
        try {
            const result = await unregisterReceiptFromLedgerAction(receiptId)
            if (!result.success) toast.error(result.error)
            else toast.success("家計簿から外しました")
            await load()
        } finally {
            setBusy(false)
        }
    }

    return {
        receiptId,
        state,
        accountId,
        busy,
        picking,
        pickingRow,
        openPicker: (row: number | null = null) => {
            setPickingRow(row)
            setPicking(true)
        },
        split,
        rowAccountId: paySplit?.rows.find((r) => r.key === pickingRow)?.accountId ?? "",
        splitTarget,
        setSplitTarget,
        closePicker: () => setPicking(false),
        candidates,
        preview,
        disabledReason,
        fullPointPayment,
        autoPoint,
        points,
        setPoints,
        chooseAccount,
        showPreview,
        register,
        unregister,
        clearPreview: () => setPreview(null),
    }
}

export type ReceiptLedgerController = ReturnType<typeof useReceiptLedger>

/** 手入力と同じ「支払い口座」の行。押すと口座の選択ページへ切り替わる。登録済みのときは出さない（登録状況は末尾に出る） */
export function ReceiptLedgerAccount({ ctrl }: { ctrl: ReceiptLedgerController }) {
    const { state, accountId, receiptId } = ctrl
    if (!state || state.entry) return null
    const name = accountId === LATER ? "あとで決める" : state.accounts.find((a) => String(a.id) === accountId)?.name
    return (
        <button
            type="button"
            id={`receipt-ledger-account-${receiptId}`}
            onClick={() => ctrl.openPicker()}
            className="flex min-h-12 w-full items-center gap-3 px-4 py-1.5 text-left outline-none focus-visible:bg-accent sm:px-3.5">
            <Landmark className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="w-[5.5em] shrink-0 text-xs text-muted-foreground">支払い口座</span>
            <span className="min-w-0 flex-1 truncate text-sm">{name ?? "口座を選ぶ"}</span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
    )
}

/** 手入力と同じ「ポイント還元」欄（#1933）。登録済みのときは出さない（直すのは家計簿の取引の画面） */
export function ReceiptLedgerPoints({ ctrl }: { ctrl: ReceiptLedgerController }) {
    const { state, autoPoint, points, setPoints } = ctrl
    if (!state || state.entry) return null
    // 手入力の行で選べるのは自動計算でない口座。非表示の口座は選んである行のぶんだけ
    const candidates = state.pointAccounts.filter(
        (a) => a.pointSourceAccountId === null && (!a.hidden || points.rows.some((r) => r.accountId === String(a.id)))
    )
    return (
        <PointEarningsSection
            auto={autoPoint ? { account: autoPoint.account, estimate: pointsFor(autoPoint.paid, autoPoint.account.pointRateBp) } : null}
            autoValue={points.auto}
            onAutoChange={(auto) => setPoints((current) => ({ ...current, auto }))}
            rows={points.rows}
            onRowsChange={(rows) => setPoints((current) => ({ ...current, rows }))}
            candidates={candidates}
            accountName={(id) => state.pointAccounts.find((a) => a.id === id)?.name ?? "口座"}
        />
    )
}

/** 口座の選択ページ。確認画面の外（兄弟）に全画面で置き、右からスライドして入る（#1295） */
export function ReceiptLedgerAccountPicker({ ctrl }: { ctrl: ReceiptLedgerController }) {
    const { state, accountId, pickingRow, rowAccountId } = ctrl
    if (!state || state.entry) return null
    const row = pickingRow !== null
    return (
        <AccountPickerPane
            active={ctrl.picking}
            className="fixed inset-0 z-50"
            title="支払い口座"
            value={row ? rowAccountId : accountId}
            accounts={state.accounts}
            // 足した行は口座かアプリ外のポイント。「あとで決める」は残りを持つ1行目だけ（#1694）
            laterOption={row ? "none" : "later"}
            pointOption={row}
            feedHint
            onBack={ctrl.closePicker}
            onPick={ctrl.chooseAccount}
        />
    )
}

/** 支払いを分けて登録するときの案内。反映待ちの決まり方は手入力と同じ（#1694） */
function splitDescription(split: { payments: { accountId: number }[]; later: boolean }, accounts: { id: number; name: string; hasStatementFeed: boolean }[]): string {
    if (split.later) return "反映待ち（口座未定）で登録します。足した支払いは確定し、残りはカード明細が届いたら口座が決まります。"
    const feeds = split.payments.map((p) => accounts.find((a) => a.id === p.accountId)).filter((a) => a?.hasStatementFeed)
    return feeds.length === 1
        ? `反映待ちで登録します。${feeds[0]?.name}の分をカード明細と照合し、ほかの支払いはそのまま確定です。`
        : "このまま確定で登録します。各口座の残高が、それぞれの金額だけ動きます。"
}

/** 画面の最後に置く「家計簿に登録」。登録済みのときは登録状況を出す */
export function ReceiptLedgerRegister({ ctrl }: { ctrl: ReceiptLedgerController }) {
    const { state, accountId, busy, candidates, preview, disabledReason, fullPointPayment, split, splitTarget } = ctrl
    if (!state) return null
    const account = state.accounts.find((a) => String(a.id) === accountId)

    if (state.entry) {
        return (
            <div className="flex flex-col gap-2 text-sm">
                <p>
                    <span className="mr-3">家計簿に登録済み</span>
                    <span className="mr-3">{formatDate(state.entry.date)}</span>
                    <span className="mr-3">{formatYen(state.entry.amount)}</span>
                    {state.entry.status === "PENDING_STATEMENT" && state.entry.fromAccountId == null
                        ? "口座未定のカード明細待ち"
                        : (STATUS_LABELS[state.entry.status] ?? state.entry.status)}
                    {state.entry.origin === "SOURCE" ? "（Zaimのカード明細の内訳）" : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" variant="outline">
                        <Link href={`/ledger?entry=${state.entry.id}`}>家計簿を開く</Link>
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={ctrl.unregister}>
                        家計簿から外す
                    </Button>
                </div>
            </div>
        )
    }

    return (
        <div className="flex flex-col gap-3 text-sm">
            <Button size="lg" className="w-full" disabled={busy || disabledReason !== null} onClick={() => ctrl.register()}>
                {busy && <Loader2 className="animate-spin" />}
                家計簿に登録
            </Button>
            <p className="text-center text-xs text-muted-foreground">
                {fullPointPayment
                    ? "全額をポイント・クーポンで払ったレシートです。口座の残高は動かさず、0円の支出として品目とカテゴリを記録します。"
                    : split
                      ? splitDescription(split, state.accounts)
                      : !account
                      ? (
                      <>
                          明細の届かない口座（現金・PayPayなど）で払ったときだけ選んでください。{" "}
                          <HelpTip>カードで払ったものは、カード明細が届いたときに確認して口座を決めます。</HelpTip>
                      </>
                  )
                      : account.hasStatementFeed
                        ? "明細が届く口座です。「反映待ち」で登録し、明細が届いたら同じ支払いか確認します。"
                        : "明細が届かない口座（現金・PayPayなど）です。このまま確定で登録します。"}
            </p>
            {disabledReason && <p className="text-center text-xs text-amber-700 dark:text-amber-400">{disabledReason}</p>}
            {candidates && preview && (
                <AttachPreviewPanel
                    preview={receiptPanelPreview(preview)}
                    busy={busy}
                    onBack={ctrl.clearPreview}
                    onConfirm={(select) => void ctrl.register(preview.entryId, { select, expectedUpdatedAt: preview.entryUpdatedAt })}
                />
            )}
            {candidates && split && splitTarget && (
                <div className="flex flex-col gap-2 rounded-md border p-2">
                    <p className="text-xs text-muted-foreground">
                        {formatDate(splitTarget.date)} {splitTarget.accountName ?? "口座未定"}「{splitTarget.place ?? ""}」{formatYen(splitTarget.amount)} にこのレシートを付けます。品目はレシートの内容になります。
                        {splitTarget.split
                            ? "支払いの分け方は、この取引のまま変えません。"
                            : `取引の金額と支払いは、いま入力した分け方になります（${split.payments.map((p) => `${state.accounts.find((a) => a.id === p.accountId)?.name ?? "口座"} ${formatYen(p.amount)}`).join("、")}${split.later ? "、残りはこの取引の口座かあとで決める" : ""}）。`}
                    </p>
                    <div className="flex gap-2">
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => ctrl.setSplitTarget(null)}>
                            戻る
                        </Button>
                        <Button size="sm" className="flex-1" disabled={busy || disabledReason !== null} onClick={() => ctrl.register(splitTarget.id)}>
                            この取引に付ける
                        </Button>
                    </div>
                </div>
            )}
            {candidates && !preview && !(split && splitTarget) && (
                <div className="flex flex-col gap-1 rounded-md border p-2">
                    <span className="text-xs text-muted-foreground">
                        すでに家計簿にある、同じ支払いかもしれない取引です。このカード明細などに付けますか？ 同じ支払いなら選んでください。
                    </span>
                    {candidates.map((c) => (
                        <Button key={c.id} size="sm" variant="outline" className="h-auto justify-between gap-2 whitespace-normal py-1.5 text-left" disabled={busy} onClick={() => (split ? ctrl.setSplitTarget(c) : void ctrl.showPreview(c.id))}>
                            <span>
                                {formatDate(c.date)} {c.accountName ?? "口座未定"}「{c.place ?? ""}」（{STATUS_LABELS[c.status] ?? c.status}）
                            </span>
                            <span className="shrink-0 tabular-nums">{formatYen(c.amount)}</span>
                        </Button>
                    ))}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => ctrl.register(0)}>
                        別の支払いとして登録{accountId === LATER && !split ? "（カード明細を待つ）" : ""}
                    </Button>
                </div>
            )}
        </div>
    )
}
