import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { readRejectedIds } from "@/lib/ledger-match"
import { readEditedFields } from "@/lib/ledger-sources/sync-plan"
import { updatedAtMatches } from "@/lib/ledger-attach-preview"
import {
    planSubscriptionAttach,
    resolveSubscriptionSelection,
    type SubscriptionAttachPlan,
    type SubscriptionAttachSelection,
} from "@/lib/ledger-subscription-attach"
import {
    pickAutoLinkSubscription,
    pickImportCandidates,
    pickSubscriptionCandidates,
    type SubscriptionLinkSource,
    type SubscriptionLinkStrength,
} from "@/lib/ledger-subscription-link"
import { estimateVariableAmount } from "@/lib/subscription-estimate"
import { loadSubscriptionPaymentSamples, type SubscriptionPaymentSample } from "@/lib/subscription-estimate-service"
import { WIDE_DATE_TOLERANCE_DAYS } from "@/lib/ledger-match"
import { AMOUNT_GAP_LINE_NAME } from "@/lib/ledger-attach-preview"
import { lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { planSubscriptionSplit, splitBlockReason, validateSplitParts, type SplitPart } from "@/lib/ledger-subscription-split"
import { checkPaymentAccount, registeredAccountAt, type PaymentAccountMismatch, type PaymentMethodAccountEntry } from "@/lib/subscription-payment-account-check"
import { buildPaymentsView, pickPaymentPlace, PAYMENT_PREVIEW_LIMIT, type SubscriptionPaymentsView } from "@/lib/subscription-payments"
import {
    addDays,
    formatBillingDay,
    getCurrentPrice,
    getNextOccurrence,
    toDayKey,
    todayDayKey,
    type Currency,
    type DayKey,
} from "@/lib/subscription-billing"

/**
 * 家計簿の取引とサブスクの紐付け（Issue #946）。画面（`app/actions/ledger.ts`）から使う。
 * 紐付けは `LedgerEntry.subscriptionId` に印を付けるだけで、取引の金額・日付・品目は変えない。
 */

export interface LedgerSubscriptionView {
    id: number
    name: string
    planName: string | null
    /** 1回あたりの金額。金額が毎回変わる契約は見込み額（Issue #1667） */
    amount: number
    variableAmount: boolean
    currency: Currency
    /** 「毎月3日」のような支払い周期 */
    billing: string
    /** 次回の支払い予定日。解約済みなどで無ければ null */
    nextBillingDay: DayKey | null
    /** 解約済みか（終了日が今日より前） */
    ended: boolean
    /** 登録した支払い方法の口座と、この取引の出金元が違うときの警告（Issue #1567）。違わない・判定できないときは null */
    accountMismatch: PaymentAccountMismatch | null
}

export interface LedgerSubscriptionCandidateView extends LedgerSubscriptionView {
    strength: SubscriptionLinkStrength
}

export interface LedgerSubscriptionState {
    entryId: number
    /** 紐付け済みのサブスク。消えた・見つからないときは null */
    linked: LedgerSubscriptionView | null
    candidates: LedgerSubscriptionCandidateView[]
    /** 「一覧から選ぶ」の選択肢（解約済みを含む全部。名前順） */
    choices: Array<{ id: number; name: string; ended: boolean }>
    /**
     * 「定期払いに分けて紐付ける」（Issue #2003）の情報。対象はカード明細フィード口座の確定済みの支出だけで、
     * 対象外なら null。分けられない理由があれば `blockedReason` に入る
     */
    split: {
        /** 明細の金額 */
        total: number
        blockedReason: string | null
        /** 選べる定期払いと、取引の日の料金（金額が毎回変わる契約・円以外は null。画面の既定の金額） */
        options: Array<{ id: number; name: string; ended: boolean; amount: number | null }>
    } | null
}

/** 支払い履歴・まとめて取り込む対象は確定済みの支出だけ（反映待ちは金額・日付がまだ決まっていないので数えない） */
const LINKABLE_WHERE = { kind: "EXPENSE", status: "CONFIRMED" } as const

/**
 * 取引の画面から1件ずつ紐付けられる対象。確定済みに加えて、反映待ち（口座を「あとで決める」など）の支出も含む（Issue #1330）。
 * 反映待ちに付けた紐付けは、カード明細と照合されて1件にまとまるときに残る取引へ引き継ぐ（`lib/ledger-receipt-service.ts`）。
 */
const ENTRY_LINKABLE_WHERE = { kind: "EXPENSE", status: { in: ["CONFIRMED", "PENDING_STATEMENT"] } } satisfies Prisma.LedgerEntryWhereInput

const subscriptionSelect = {
    id: true,
    name: true,
    startDate: true,
    endDate: true,
    variableAmount: true,
    prices: { orderBy: { effectiveFrom: "asc" }, select: { amount: true, currency: true, billingCycle: true, billingInterval: true, billingDay: true, billingMonth: true, effectiveFrom: true, planName: true } },
} as const

type SubscriptionRow = {
    id: number
    name: string
    startDate: Date
    endDate: Date | null
    variableAmount: boolean
    prices: Array<{
        amount: number
        currency: Currency
        billingCycle: "MONTHLY" | "YEARLY"
        billingInterval: number
        billingDay: number
        billingMonth: number | null
        effectiveFrom: Date
        planName: string | null
    }>
}

type LedgerSubscriptionSource = SubscriptionLinkSource & { payments: SubscriptionPaymentSample[] }

/** 金額が毎回変わる契約には、見込み額と候補の照合に使う過去の支払いを添える */
async function toSources(userId: string, rows: SubscriptionRow[]): Promise<LedgerSubscriptionSource[]> {
    const samples = await loadSubscriptionPaymentSamples(userId, rows.filter((r) => r.variableAmount).map((r) => r.id))
    return rows.map((row) => toSource(row, samples.get(row.id) ?? []))
}

function toSource(row: SubscriptionRow, payments: SubscriptionPaymentSample[]): LedgerSubscriptionSource {
    return {
        variableAmount: row.variableAmount,
        pastPlaces: [...new Set(payments.flatMap((p) => p.places))],
        payments,
        id: row.id,
        name: row.name,
        startDate: toDayKey(row.startDate),
        endDate: row.endDate ? toDayKey(row.endDate) : null,
        prices: row.prices.map((p) => ({ ...p, effectiveFrom: toDayKey(p.effectiveFrom) })),
    }
}

function toView(
    source: LedgerSubscriptionSource,
    referenceDay: DayKey,
    today: DayKey,
    accountMismatch: PaymentAccountMismatch | null = null
): LedgerSubscriptionView | null {
    if (source.prices.length === 0) return null
    const price = getCurrentPrice(source.prices, referenceDay)
    const next = getNextOccurrence({ startDate: source.startDate, endDate: source.endDate, prices: source.prices }, today)
    return {
        id: source.id,
        name: source.name,
        planName: price.planName,
        amount: source.variableAmount ? estimateVariableAmount(price.amount, price.currency, source.payments, today).amount : price.amount,
        variableAmount: source.variableAmount === true,
        currency: price.currency,
        billing: formatBillingDay(price),
        nextBillingDay: next?.day ?? null,
        ended: source.endDate !== null && source.endDate < today,
        accountMismatch,
    }
}

/**
 * 定期払いごとの「支払い方法の変更履歴」を口座つきで取る（Issue #1567）。口座を持たない支払い方法（口座なし・未設定）は `account` が null。
 * 口座名は表示のたびに `LedgerAccount` から引く（口座名を変えても追従する）。
 */
async function loadPaymentMethodAccounts(userId: string, subscriptionIds: number[]): Promise<Map<number, PaymentMethodAccountEntry[]>> {
    const result = new Map<number, PaymentMethodAccountEntry[]>()
    if (subscriptionIds.length === 0) return result
    const histories = await prisma.subscriptionPaymentMethodHistory.findMany({
        where: { subscriptionId: { in: subscriptionIds }, subscription: { userId } },
        select: { subscriptionId: true, effectiveFrom: true, paymentMethod: { select: { ledgerAccountId: true } } },
    })
    const accountIds = [...new Set(histories.map((h) => h.paymentMethod.ledgerAccountId).filter((id): id is number => id !== null))]
    const accounts = accountIds.length > 0 ? await prisma.ledgerAccount.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true, name: true, shortName: true } }) : []
    const names = new Map(accounts.map((a) => [a.id, a.shortName?.trim() || a.name]))
    for (const h of histories) {
        const id = h.paymentMethod.ledgerAccountId
        const account = id !== null ? { id, name: names.get(id) ?? `口座id ${id}` } : null
        const list = result.get(h.subscriptionId) ?? []
        list.push({ effectiveFrom: toDayKey(h.effectiveFrom), account })
        result.set(h.subscriptionId, list)
    }
    return result
}

/** 取引の画面の「この支払いに紐付ける」に出すサブスク側の情報。対象外の取引（確定済み・反映待ちの支出でない）なら null */
export async function loadSubscriptionLinkState(userId: string, entryId: number, wide: boolean): Promise<LedgerSubscriptionState | null> {
    const entry = await prisma.ledgerEntry.findFirst({
        where: { id: entryId, userId, ...ENTRY_LINKABLE_WHERE },
        select: { id: true, date: true, amount: true, kind: true, status: true, place: true, counterparty: true, subscriptionId: true, rejectedSubscriptionIds: true, fromAccount: { select: { id: true, name: true, shortName: true, hasStatementFeed: true } }, lines: { select: { name: true } } },
    })
    if (!entry) return null
    const rows = (await prisma.subscription.findMany({ where: { userId }, select: subscriptionSelect, orderBy: { name: "asc" } })) as unknown as SubscriptionRow[]
    const sources = await toSources(userId, rows)
    const today = todayDayKey()

    const methodAccounts = await loadPaymentMethodAccounts(userId, sources.map((s) => s.id))
    const actualAccount = entry.fromAccount ? { id: entry.fromAccount.id, name: entry.fromAccount.shortName?.trim() || entry.fromAccount.name } : null
    const mismatchOf = (subscriptionId: number) => checkPaymentAccount(registeredAccountAt(methodAccounts.get(subscriptionId) ?? [], entry.date), actualAccount)

    const linkedSource = entry.subscriptionId != null ? sources.find((s) => s.id === entry.subscriptionId) : undefined
    const linked = linkedSource ? toView(linkedSource, entry.date, today, mismatchOf(linkedSource.id)) : null

    // 紐付け済みなら候補は出さない（外すと、また候補が出る）
    const candidates: LedgerSubscriptionCandidateView[] = []
    if (!linked) {
        const names = [entry.place, entry.counterparty, ...entry.lines.map((l) => l.name)].filter((n): n is string => !!n)
        const picked = pickSubscriptionCandidates({ date: entry.date, amount: entry.amount, names }, sources, readRejectedIds(entry.rejectedSubscriptionIds), wide)
        for (const c of picked) {
            const source = sources.find((s) => s.id === c.id)
            const view = source ? toView(source, entry.date, today, mismatchOf(source.id)) : null
            if (view) candidates.push({ ...view, strength: c.strength })
        }
    }
    return {
        entryId: entry.id,
        linked,
        candidates,
        choices: sources.map((s) => ({ id: s.id, name: s.name, ended: s.endDate !== null && s.endDate < today })),
        split: await loadSplitInfo(userId, entry, sources, today),
    }
}

/** 分割の対象か（カード明細フィード口座の確定済みの支出） */
const SPLITTABLE_WHERE = { kind: "EXPENSE", status: "CONFIRMED", fromAccount: { is: { hasStatementFeed: true } } } satisfies Prisma.LedgerEntryWhereInput

async function loadSplitFacts(db: Pick<typeof prisma, "ledgerPayment" | "ledgerAdvance" | "receiptImport" | "ledgerPointEarning" | "ledgerEntry">, userId: string, entry: { id: number; subscriptionId: number | null; spreadMonths: number | null; receiptSplitRestore: unknown }) {
    const [payments, advances, receipts, pointEarnings, refunds] = await Promise.all([
        db.ledgerPayment.count({ where: { userId, entryId: entry.id } }),
        db.ledgerAdvance.count({ where: { userId, entryId: entry.id } }),
        db.receiptImport.count({ where: { userId, ledgerEntryId: entry.id } }),
        db.ledgerPointEarning.count({ where: { userId, entryId: entry.id } }),
        db.ledgerEntry.count({ where: { userId, refundOfEntryId: entry.id } }),
    ])
    return { payments, advances, receipts, pointEarnings, refunds, spreadMonths: entry.spreadMonths, hasReceiptSplitRestore: entry.receiptSplitRestore != null, subscriptionId: entry.subscriptionId }
}

async function loadSplitInfo(
    userId: string,
    entry: { id: number; date: string; amount: number; kind: string; status: string; subscriptionId: number | null; fromAccount: { hasStatementFeed: boolean } | null },
    sources: LedgerSubscriptionSource[],
    today: DayKey
): Promise<LedgerSubscriptionState["split"]> {
    if (entry.kind !== "EXPENSE" || entry.status !== "CONFIRMED" || !entry.fromAccount?.hasStatementFeed) return null
    const row = await prisma.ledgerEntry.findFirst({ where: { id: entry.id, userId }, select: { spreadMonths: true, receiptSplitRestore: true } })
    if (!row) return null
    const facts = await loadSplitFacts(prisma, userId, { id: entry.id, subscriptionId: entry.subscriptionId, spreadMonths: row.spreadMonths, receiptSplitRestore: row.receiptSplitRestore })
    return {
        total: entry.amount,
        blockedReason: splitBlockReason(facts),
        options: sources.map((s) => {
            const price = s.prices.length > 0 ? getCurrentPrice(s.prices, entry.date) : null
            return { id: s.id, name: s.name, ended: s.endDate !== null && s.endDate < today, amount: price && !s.variableAmount && price.currency === "JPY" ? Math.round(price.amount) : null }
        }),
    }
}

/**
 * 定期払いに設定された家計簿のカテゴリ（Issue #1288）。消えた・非表示・支出以外のカテゴリは未設定として扱う。
 * 表示名は「大分類 › 中分類」。
 */
async function loadSubscriptionCategory(db: Pick<typeof prisma, "ledgerCategory">, userId: string, categoryId: number | null): Promise<{ id: number; label: string } | null> {
    if (categoryId == null) return null
    const row = await db.ledgerCategory.findFirst({
        where: { id: categoryId, userId, kind: "EXPENSE", hidden: false },
        select: { id: true, name: true, parent: { select: { name: true } } },
    })
    return row ? { id: row.id, label: row.parent ? `${row.parent.name} › ${row.name}` : row.name } : null
}

/** 「明細を取り込む」で見せる、定期払いのカテゴリの表示名（Issue #1288）。未設定・使えないときは null */
export async function loadSubscriptionCategoryLabel(userId: string, subscriptionId: number): Promise<string | null> {
    const row = await prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, select: { ledgerCategoryId: true } })
    return (await loadSubscriptionCategory(prisma, userId, row?.ledgerCategoryId ?? null))?.label ?? null
}

/** 品目のいまのカテゴリの表示名（プレビューの「変更前」用） */
async function labelLines<T extends { categoryId: number | null }>(db: Pick<typeof prisma, "ledgerCategory">, userId: string, lines: T[]): Promise<Array<T & { categoryLabel: string | null }>> {
    const ids = [...new Set(lines.map((l) => l.categoryId).filter((id): id is number => id != null))]
    const rows = ids.length === 0 ? [] : await db.ledgerCategory.findMany({ where: { userId, id: { in: ids } }, select: { id: true, name: true, parent: { select: { name: true } } } })
    const labels = new Map(rows.map((r) => [r.id, r.parent ? `${r.parent.name} › ${r.name}` : r.name]))
    return lines.map((l) => ({ ...l, categoryLabel: l.categoryId != null ? (labels.get(l.categoryId) ?? null) : null }))
}

async function assertLinkable(userId: string, entryId: number) {
    const entry = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId, ...ENTRY_LINKABLE_WHERE }, select: { id: true, rejectedSubscriptionIds: true } })
    if (!entry) throw new Error("紐付けできる取引が見つかりません")
    return entry
}

const ENTRY_CHANGED = "この取引は、プレビューを開いたあとに別の操作で変わりました。開き直してください"

/** 紐付ける前の変更プレビュー（Issue #957）。何も書き換えない */
export interface SubscriptionAttachPreviewView {
    entryId: number
    /** 取引の更新時刻（ISO）。確定時に渡して、プレビューを開いたあとの変更を検出する */
    entryUpdatedAt: string
    entryDate: string
    amount: number
    subscription: { id: number; name: string }
    plan: SubscriptionAttachPlan
}

export async function loadSubscriptionAttachPreview(userId: string, entryId: number, subscriptionId: number): Promise<SubscriptionAttachPreviewView> {
    await assertLinkable(userId, entryId)
    const [entry, subscription] = await Promise.all([
        prisma.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...ENTRY_LINKABLE_WHERE },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
        }),
        prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, select: { id: true, name: true, ledgerCategoryId: true } }),
    ])
    if (!entry) throw new Error("紐付けできる取引が見つかりません")
    if (!subscription) throw new Error("定期払いが見つかりません")
    const category = await loadSubscriptionCategory(prisma, userId, subscription.ledgerCategoryId)
    const lines = await labelLines(prisma, userId, entry.lines)
    return {
        entryId: entry.id,
        entryUpdatedAt: entry.updatedAt.toISOString(),
        entryDate: entry.date,
        amount: entry.amount,
        subscription: { id: subscription.id, name: subscription.name },
        plan: planSubscriptionAttach({ entry: { place: entry.place, lines }, subscriptionName: subscription.name, category }),
    }
}

export interface LinkSubscriptionOptions {
    select?: Partial<SubscriptionAttachSelection>
    expectedUpdatedAt?: string
}

/**
 * サブスクを取引に紐付ける。同じ取引に付いていた別のサブスクは置き換える。
 * 品目・店名は、画面で「変更する」にした項目だけ書き換える（金額・日付・カテゴリは変えない）。
 * 取り込んだ取引は、次の取り込みで戻されないよう、書き換えた項目を手直し済み（`editedFields`）にする。
 */
export async function linkSubscriptionToEntry(userId: string, entryId: number, subscriptionId: number, options: LinkSubscriptionOptions = {}): Promise<void> {
    await assertLinkable(userId, entryId)
    const subscription = await prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, select: { id: true, name: true, ledgerCategoryId: true } })
    if (!subscription) throw new Error("定期払いが見つかりません")
    await prisma.$transaction(async (tx) => {
        // 取引を行ロックしてから読み直し、プレビューを開いたあとに変わっていたら止める（変わった内容を黙って消さない）
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id = ${entryId} FOR UPDATE`
        const entry = await tx.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...ENTRY_LINKABLE_WHERE },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
        })
        if (!entry) throw new Error("紐付けできる取引が見つかりません")
        if (!updatedAtMatches(options.expectedUpdatedAt, entry.updatedAt)) throw new Error(ENTRY_CHANGED)
        const category = await loadSubscriptionCategory(tx, userId, subscription.ledgerCategoryId)
        const plan = planSubscriptionAttach({ entry, subscriptionName: subscription.name, category })
        const select = resolveSubscriptionSelection(plan, options.select)
        const overwritesPlace = select.place && entry.place != null
        const edited = [...new Set([...readEditedFields(entry.editedFields), ...(select.lines || select.category ? ["lines" as const] : []), ...(overwritesPlace ? ["place" as const] : [])])]
        // カテゴリは人が選んだものとして残す（あとの分類ルール・AIで上書きしない）
        if (select.category && plan.category.categoryId != null) {
            await tx.ledgerLine.update({ where: { id: entry.lines[0].id }, data: { categoryId: plan.category.categoryId, classifiedBy: "MANUAL", suggestedCategoryId: null } })
        }
        // 品目は名前だけを置き換える（金額・カテゴリ・分類元は残す）
        if (select.lines) await tx.ledgerLine.update({ where: { id: entry.lines[0].id }, data: { name: plan.lines.after[0].name } })
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                subscriptionId,
                ...(select.place ? { place: plan.place.after } : {}),
                ...(entry.sourceProvider && (select.lines || select.category || overwritesPlace) ? { editedFields: edited } : {}),
            },
        })
    })
}

/**
 * 取り込みで取引ができた（付いた）とき、一致する定期払いを自動で紐付ける（Issue #1416）。
 * 印を付け、定期払いに設定したカテゴリだけ品目へ反映する（Issue #1514。品名・店名は書き換えない。手で分類した品目は変えない）。すでに定期払いが付いている取引は人の判断を尊重して変えない。
 * 失敗しても取り込みは止めない。紐付けたら定期払いの id、付けなかったら null を返す。
 */
export async function autoLinkSubscriptionForEntry(
    userId: string,
    entryId: number,
    original?: { amount: number; currency: string } | null
): Promise<number | null> {
    try {
        const entry = await prisma.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...ENTRY_LINKABLE_WHERE },
            select: { id: true, date: true, amount: true, place: true, counterparty: true, subscriptionId: true, rejectedSubscriptionIds: true, lines: { select: { name: true } } },
        })
        if (!entry || entry.subscriptionId != null) return null
        const rows = (await prisma.subscription.findMany({ where: { userId }, select: subscriptionSelect })) as unknown as SubscriptionRow[]
        const names = [entry.place, entry.counterparty, ...entry.lines.map((l) => l.name)].filter((n): n is string => !!n)
        const id = pickAutoLinkSubscription(
            { date: entry.date, amount: entry.amount, names, ...(original ? { original } : {}) },
            await toSources(userId, rows),
            readRejectedIds(entry.rejectedSubscriptionIds)
        )
        if (id === null) return null
        // 画面の確認を経ないので、品名・店名は変えない。カテゴリは明示せず既定に任せる（手で分類した品目は上書きしない）
        await linkSubscriptionToEntry(userId, entryId, id, { select: { lines: false, place: false } })
        return id
    } catch (error) {
        console.error("定期払いの自動紐付けに失敗しました", error)
        return null
    }
}

export async function unlinkSubscriptionFromEntry(userId: string, entryId: number): Promise<void> {
    await assertLinkable(userId, entryId)
    await prisma.ledgerEntry.update({ where: { id: entryId }, data: { subscriptionId: null } })
}

/** 候補で「違う」を押したサブスクを、この取引の候補から外す */
export async function rejectSubscriptionCandidate(userId: string, entryId: number, subscriptionId: number): Promise<void> {
    const entry = await assertLinkable(userId, entryId)
    const rejected = [...new Set([...readRejectedIds(entry.rejectedSubscriptionIds), subscriptionId])]
    await prisma.ledgerEntry.update({ where: { id: entryId }, data: { rejectedSubscriptionIds: rejected } })
}

/** 明細一覧のバッジ用。取引に付いているサブスクの id → 名前（消えた id は含まない） */
export async function loadSubscriptionNames(userId: string, ids: Array<number | null>): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => id != null))]
    if (unique.length === 0) return new Map()
    const rows = await prisma.subscription.findMany({ where: { userId, id: { in: unique } }, select: { id: true, name: true } })
    return new Map(rows.map((r) => [r.id, r.name]))
}

/** 取り込み候補の最大件数（古いものは切る） */
export const IMPORT_CANDIDATE_LIMIT = 200

export interface SubscriptionImportCandidateView {
    id: number
    date: string
    amount: number
    place: string
    accountName: string | null
    strength: SubscriptionLinkStrength
}

/**
 * 定期払いに紐付けられそうな家計簿の明細（Issue #1220）。どの定期払いにも紐付いていない確定済みの支出を、
 * 契約期間の前後 `WIDE_DATE_TOLERANCE_DAYS` 日の範囲から取り、`pickImportCandidates` で絞る。新しい順で最大 `IMPORT_CANDIDATE_LIMIT` 件。
 */
export async function loadSubscriptionImportCandidates(userId: string, subscriptionId: number): Promise<SubscriptionImportCandidateView[]> {
    const row = (await prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, select: subscriptionSelect })) as unknown as SubscriptionRow | null
    if (!row) throw new Error("定期払いが見つかりません")
    const [source] = await toSources(userId, [row])
    if (source.prices.length === 0) return []
    const from = addDays(source.startDate, -WIDE_DATE_TOLERANCE_DAYS)
    const to = addDays(source.endDate ?? todayDayKey(), WIDE_DATE_TOLERANCE_DAYS)
    const rows = await prisma.ledgerEntry.findMany({
        where: { userId, subscriptionId: null, ...LINKABLE_WHERE, date: { gte: from, lte: to } },
        orderBy: [{ date: "desc" }, { id: "desc" }],
        select: {
            rejectedSubscriptionIds: true,
            id: true,
            date: true,
            amount: true,
            place: true,
            counterparty: true,
            fromAccount: { select: { name: true, shortName: true } },
            lines: { orderBy: { order: "asc" }, select: { name: true } },
        },
    })
    // 明細の画面で「違う」を押した契約は、候補に再び出さない
    const entries = rows.filter((e) => !readRejectedIds(e.rejectedSubscriptionIds).includes(subscriptionId))
    const byId = new Map(entries.map((e) => [e.id, e]))
    const picked = pickImportCandidates(
        source,
        entries.map((e) => ({ id: e.id, date: e.date, amount: e.amount, names: [e.place, e.counterparty, ...e.lines.map((l) => l.name)].filter((n): n is string => !!n) }))
    )
    return picked.slice(0, IMPORT_CANDIDATE_LIMIT).map((c) => {
        const e = byId.get(c.id)!
        return {
            id: e.id,
            date: e.date,
            amount: e.amount,
            place: pickPaymentPlace(e),
            accountName: e.fromAccount ? (e.fromAccount.shortName?.trim() || e.fromAccount.name) : null,
            strength: c.strength,
        }
    })
}

/**
 * 選んだ明細をまとめて定期払いに紐付ける（Issue #1220）。印を付けるだけで、金額・日付・品目は変えない。
 * 開いたあとに紐付け済み・対象外になった明細は黙って飛ばし、紐付けた件数を返す。
 */
export async function linkSubscriptionToEntries(userId: string, subscriptionId: number, entryIds: number[], options: { applyCategory?: boolean } = {}): Promise<number> {
    const ids = [...new Set(entryIds)].filter((id) => Number.isInteger(id))
    if (ids.length === 0) return 0
    if (ids.length > IMPORT_CANDIDATE_LIMIT) throw new Error("一度に取り込める件数を超えています")
    const subscription = await prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, select: { id: true, ledgerCategoryId: true } })
    if (!subscription) throw new Error("定期払いが見つかりません")
    const category = options.applyCategory ? await loadSubscriptionCategory(prisma, userId, subscription.ledgerCategoryId) : null
    return prisma.$transaction(async (tx) => {
        // 対象の行を先にロックして、いま未紐付けのものだけを最新の状態で決める。ロックなしの読み取りは開始時点のスナップショットを
        // 見るため、別の定期払いの取り込みが先に紐付けた明細を未紐付けと読んでしまい、条件付きの更新でも競合を見分けられない
        const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id IN (${Prisma.join(ids)}) AND subscriptionId IS NULL AND kind = 'EXPENSE' AND status = 'CONFIRMED' ORDER BY id FOR UPDATE`
        const lockedIds = locked.map((r) => r.id)
        if (lockedIds.length === 0) return 0
        const where = { userId, id: { in: lockedIds }, subscriptionId: null, ...LINKABLE_WHERE }
        // 付ける対象は、紐付ける前に決める（品目が1行で未分類の取引だけ。手で分類した品目・複数行の取引は変えない）
        const targets = category
            ? await tx.ledgerEntry.findMany({ where, select: { id: true, sourceProvider: true, editedFields: true, lines: { select: { id: true, categoryId: true } } } })
            : []
        const result = await tx.ledgerEntry.updateMany({ where, data: { subscriptionId } })
        if (category) {
            for (const entry of targets) {
                if (entry.lines.length !== 1 || entry.lines[0].categoryId !== null) continue
                await tx.ledgerLine.update({ where: { id: entry.lines[0].id }, data: { categoryId: category.id, classifiedBy: "MANUAL", suggestedCategoryId: null } })
                if (entry.sourceProvider) {
                    const edited = [...new Set([...readEditedFields(entry.editedFields), "lines" as const])]
                    await tx.ledgerEntry.update({ where: { id: entry.id }, data: { editedFields: edited } })
                }
            }
        }
        return result.count
    })
}

/**
 * サブスクの支払い履歴（Issue #992）。紐付け済みの確定した支出を新しい順に返す。
 * 一覧の取得には載せず、詳細を開いたときにだけ呼ぶ。`all` でなければ直近 `PAYMENT_PREVIEW_LIMIT` 件まで。
 */
export async function loadSubscriptionPayments(userId: string, subscriptionId: number, all = false): Promise<SubscriptionPaymentsView> {
    const where = { userId, subscriptionId, ...LINKABLE_WHERE }
    const [rows, aggregate, categoryRows, methodAccounts] = await Promise.all([
        prisma.ledgerEntry.findMany({
            where,
            orderBy: [{ date: "desc" }, { id: "desc" }],
            ...(all ? {} : { take: PAYMENT_PREVIEW_LIMIT + 1 }),
            select: {
                id: true,
                date: true,
                amount: true,
                place: true,
                counterparty: true,
                fromAccount: { select: { id: true, name: true, shortName: true } },
                lines: { orderBy: { order: "asc" }, select: { name: true, categoryId: true } },
            },
        }),
        prisma.ledgerEntry.aggregate({ where, _count: { _all: true }, _sum: { amount: true }, _max: { date: true } }),
        prisma.ledgerCategory.findMany({ where: { userId }, select: { id: true, name: true, parentId: true } }),
        loadPaymentMethodAccounts(userId, [subscriptionId]),
    ])
    return buildPaymentsView(
        rows,
        { count: aggregate._count._all, total: aggregate._sum.amount ?? 0, latestDate: aggregate._max.date ?? null },
        all,
        new Map(categoryRows.map((category) => [category.id, category])),
        methodAccounts.get(subscriptionId) ?? []
    )
}

export interface SplitEntryOptions {
    expectedUpdatedAt?: string
}

/**
 * まとめて請求されたカード明細を、定期払いごとの支出に分ける（Issue #2003）。
 * - 定期払いごとに新しい取引（手入力・確定・確認済み）を作る。日付・時刻・口座・特別な支出・特典の設定は元の明細と同じ
 * - 元の明細は、切り出した分だけ金額を減らす。合計が元の金額と同じなら、最後の1件を元の明細が引き受けて定期払いを付ける
 * - 取り込み元・取り込みの重複防止キーは元の明細に残す。取り込んだ明細は、次の取り込みで金額・品目を戻さないよう手直し済みにする
 * 口座の合計は変わらない（同じ口座・同じ日付）。支払いを分けた・立て替え・レシート付きなどの明細は分けない（`splitBlockReason`）。
 */
export async function splitEntryBySubscriptions(userId: string, entryId: number, parts: SplitPart[], options: SplitEntryOptions = {}): Promise<void> {
    const subscriptionIds = parts.map((p) => p.subscriptionId)
    const subscriptions = await prisma.subscription.findMany({ where: { userId, id: { in: subscriptionIds } }, select: { id: true, name: true, ledgerCategoryId: true } })
    if (subscriptions.length !== new Set(subscriptionIds).size) throw new Error("定期払いが見つかりません")
    const before = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId, ...SPLITTABLE_WHERE }, select: { fromAccountId: true } })
    if (!before) throw new Error("分けられるカード明細ではありません（カード明細の取り込み口座の確定済みの支出だけです）")

    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [before.fromAccountId])
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id = ${entryId} FOR UPDATE`
        const entry = await tx.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...SPLITTABLE_WHERE },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
        })
        if (!entry) throw new Error("分けられるカード明細ではありません（カード明細の取り込み口座の確定済みの支出だけです）")
        if (!updatedAtMatches(options.expectedUpdatedAt, entry.updatedAt)) throw new Error(ENTRY_CHANGED)
        const invalid = validateSplitParts(entry.amount, parts)
        if (invalid) throw new Error(invalid)
        const blocked = splitBlockReason(await loadSplitFacts(tx, userId, entry))
        if (blocked) throw new Error(blocked)

        const plan = planSubscriptionSplit(entry.amount, entry.lines, parts)
        const byId = new Map(subscriptions.map((s) => [s.id, s]))
        const fallbackCategoryId = entry.lines.find((l) => l.categoryId != null)?.categoryId ?? null

        for (const part of plan.created) {
            const subscription = byId.get(part.subscriptionId)!
            const category = await loadSubscriptionCategory(tx, userId, subscription.ledgerCategoryId)
            const categoryId = category?.id ?? fallbackCategoryId
            await tx.ledgerEntry.create({
                data: {
                    userId,
                    kind: "EXPENSE",
                    status: "CONFIRMED",
                    date: entry.date,
                    time: entry.time,
                    amount: part.amount,
                    fromAccountId: entry.fromAccountId,
                    place: subscription.name,
                    excludeFromTotals: entry.excludeFromTotals,
                    special: entry.special,
                    origin: "MANUAL",
                    subscriptionId: subscription.id,
                    rewardOverride: entry.rewardOverride,
                    rewardOverrideNote: entry.rewardOverrideNote,
                    pointRateBp: entry.pointRateBp,
                    // 分ける操作で人が確かめたことになるので、確認済みにする（#1494 と同じ）
                    zaimReviewedAt: entry.zaimReviewedAt ?? new Date(),
                    lines: { create: [{ order: 0, name: subscription.name, amount: part.amount, categoryId, classifiedBy: categoryId != null ? "MANUAL" : null }] },
                },
            })
        }

        for (const id of plan.lines.removeLineIds) await tx.ledgerLine.delete({ where: { id } })
        for (const update of plan.lines.updates) await tx.ledgerLine.update({ where: { id: update.id }, data: { amount: update.amount } })
        const edited = [...new Set([...readEditedFields(entry.editedFields), "amount" as const, "lines" as const])]
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                amount: plan.original.amount,
                ...(plan.original.subscriptionId != null ? { subscriptionId: plan.original.subscriptionId } : {}),
                ...(entry.sourceProvider ? { editedFields: edited } : {}),
                zaimReviewedAt: entry.zaimReviewedAt ?? new Date(),
                ...(plan.lines.gapLine != null ? { lines: { create: [{ order: entry.lines.length, name: AMOUNT_GAP_LINE_NAME, amount: plan.lines.gapLine, categoryId: null, classifiedBy: null }] } } : {}),
            },
        })
    })
}
