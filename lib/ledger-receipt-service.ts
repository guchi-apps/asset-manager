/**
 * レシート・メールを家計簿の取引に付ける（Issue #818）。
 *
 * 取引は「1回の支払い」として1件だけ。レシート・メール・カード明細はどれもその根拠として付け、
 * 取引を増やすのは付け先が見つからないときだけにする（#814）。判定は `lib/ledger-match.ts`。
 *
 * 口座の分からないレシート・メールは「口座未定の反映待ち」（`fromAccountId = null`）で登録する（#859）。
 * カード明細との結び付けは、候補が1件でも人が確かめてから行う（照合待ち `MATCH_PENDING` → `resolveMatchPending`）。
 */
import { LOCK_CONFLICT_MESSAGE } from "@/lib/db-lock-conflict"
import { lockAccountsForWrite } from "@/lib/ledger-account-lock"
import { balanceEffect } from "@/lib/ledger-balance"
import { applyStatementToPayments, isLaterSplit, statementMatchAmount, sumPayments } from "@/lib/ledger-payments"
import { Prisma, type LedgerClassificationSource, type LedgerEntryStatus } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { attachSamePaymentFollowers, otherEvidenceCount } from "@/lib/receipt-same-payment"
import { addDays } from "@/lib/jp-holidays"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { toDayKey } from "@/lib/subscription-billing"
import { jstTimeOf } from "@/lib/date-field"
import { loadMappingResolver, type MappingResolver } from "@/lib/ledger-sources/mapping-service"
import { repointDuplicates } from "@/lib/ledger-sources/duplicate-service"
import { buildLineDrafts, readEditedFields } from "@/lib/ledger-sources/sync-plan"
import type { SourceRecordInput } from "@/lib/ledger-sources/types"
import {
    BILLING_LAG_DAYS,
    billingLagKindOf,
    bulkConfirmablePairs,
    dateToleranceOf,
    isBillingLagMatch,
    isLateNoticeMatch,
    LATE_NOTICE_DAYS,
    decideRegistration,
    decideStatement,
    EMAIL_DATE_TOLERANCE_DAYS,
    evidenceKindOf,
    exactCandidates,
    MANUAL_DATE_TOLERANCE_DAYS,
    manualFitsStatement,
    manualMergeMode,
    matchStrength,
    nearCandidates,
    pendingFitsStatement,
    pickUncountedStatements,
    readRejectedIds,
    planStatementPart,
    statementPartCandidates,
    statementReceiptCandidates,
    UNMATCHED_PENDING_DAYS,
    WIDE_DATE_TOLERANCE_DAYS,
    type EvidenceKind,
    type MatchStrength,
} from "@/lib/ledger-match"
import {
    AMOUNT_GAP_LINE_NAME,
    gapPlacement,
    planAttach,
    resolveSelection,
    updatedAtMatches,
    type AttachPlan,
    type AttachSelection,
} from "@/lib/ledger-attach-preview"
import { planSplitAttach, resolveReceiptSplit, splitTargetKind, type ReceiptSplitRequest, type ResolvedReceiptSplit, type SplitTargetEntry } from "@/lib/receipt-payment-split"
import { buildSplitMark, buildSplitRestore, isUntouchedSplit, pickRestoreRecord, planSplitRestore, readSplitRestore } from "@/lib/receipt-split-restore"
import { indexVerdicts, judgeStoreMatch, storeAgreement, storeKey, type StorePairVerdict } from "@/lib/card-store-match"
import { candidateReviewOf, summarizeCandidateCategory, toCandidateLines, type CandidateLine, type CandidateReview } from "@/lib/ledger-candidate-detail"
import { loadRemovedPointBaseAdjustments, loadZaimLinkedAccountIds, movePointEarnings,savePointEarnings } from "@/lib/ledger-point-service"
import type { ParsedPointEarning } from "@/lib/ledger-input"
import { clearRefundLinks, moveRefundLinks } from "@/lib/ledger-refund-service"
import { autoLinkSubscriptionForEntry } from "@/lib/ledger-subscription-service"
import { POINT_PAYMENT_LINE_NAME, POINT_PAYMENT_OVER_ERROR, pointPaymentParts, receiptPaidAmount } from "@/lib/ledger-point-payment"
import {
    isBulkRegisterTarget,
    judgeLedgerState,
    LEGACY_RECEIPT_STATUSES,
    LINKED_RECEIPT_SOURCES,
    type LedgerReceiptState,
} from "@/lib/ledger-receipt-status"

const PROVIDER = "zaim"
/** 旧運用（Zaimへ登録・置き換え）で進めたレシート。家計簿には付けない（Zaim側の明細と二重になる） */
const LEGACY_STATUSES: readonly string[] = LEGACY_RECEIPT_STATUSES

export interface LedgerCandidateView {
    id: number
    date: string
    amount: number
    place: string | null
    origin: string
    status: string
    /** 支払った口座の名前。口座未定なら null */
    accountName: string | null
    /** 支払いを分けてある取引か */
    split?: boolean
}

export type RegisterResult =
    | { result: "attached"; entryId: number }
    | { result: "created"; entryId: number; status: "CONFIRMED" | "PENDING_STATEMENT" }
    | { result: "choose"; candidates: LedgerCandidateView[] }

type ReceiptWithItems = Prisma.ReceiptImportGetPayload<{ include: { items: true } }>

/** レシートの商品の分類の出どころ → 家計簿の品目の分類の出どころ */
const CLASSIFIED_BY: Record<string, "MANUAL" | "HISTORY" | "AI"> = { MANUAL: "MANUAL", HISTORY: "HISTORY", AI: "AI" }

/**
 * レシートの商品を家計簿の品目にする。カテゴリは商品に付いた家計簿のカテゴリ（Issue #843）をそのまま使う。
 * カテゴリが付く前の旧い行だけ、Zaimの分類名を対応表で寄せる（`classifiedBy: SOURCE`）。
 * `expenseCategoryIds` は利用者の支出のカテゴリ。消した・支出でなくなったカテゴリは付けない（未分類にする）。
 */
export function receiptLines(
    receipt: Pick<ReceiptWithItems, "items"> & { pointPaymentAmount?: number | null },
    resolver: Pick<MappingResolver, "category">,
    expenseCategoryIds: ReadonlySet<number>
) {
    const lines = itemLines(receipt, resolver, expenseCategoryIds)
    // アプリ外のポイント・クーポンで払った分（#1692）。値引きと同じく、マイナスの品目にして取引の金額を支払額にする。
    // 全額をポイントで払ったときは、カテゴリごとの合計を打ち消す行に分ける（#1693）
    const parts = pointPaymentParts(lines, [receipt.pointPaymentAmount ?? 0])
    return [
        ...lines,
        ...parts.map((part, index) => ({
            order: lines.length + index,
            name: POINT_PAYMENT_LINE_NAME,
            amount: part.amount,
            quantity: 1,
            categoryId: part.categoryId,
            sourceCategoryName: null,
            sourceGenreName: null,
            classifiedBy: null,
            pointPayment: true,
        })),
    ]
}

function itemLines(
    receipt: Pick<ReceiptWithItems, "items">,
    resolver: Pick<MappingResolver, "category">,
    expenseCategoryIds: ReadonlySet<number>
) {
    return [...receipt.items]
        .sort((a, b) => a.order - b.order)
        .map((item, index) => {
            const own = item.ledgerCategoryId != null && expenseCategoryIds.has(item.ledgerCategoryId) ? item.ledgerCategoryId : null
            const categoryId = own ?? (item.ledgerCategoryId == null ? resolver.category(item.categoryName, item.genreName, "EXPENSE") : null)
            return {
                order: index,
                name: item.rawName.slice(0, 191),
                amount: item.amount,
                quantity: item.quantity,
                categoryId,
                sourceCategoryName: item.categoryName,
                sourceGenreName: item.genreName,
                classifiedBy:
                    categoryId == null ? null : own != null ? (CLASSIFIED_BY[item.classifiedBy] ?? ("AI" as const)) : ("SOURCE" as const),
            }
        })
}

/** 取引に付いているレシート・メールの種類 */
async function linkedKinds(userId: string, entryIds: number[]): Promise<Map<number, Set<EvidenceKind>>> {
    const rows = entryIds.length
        ? await prisma.receiptImport.findMany({
              where: { userId, ledgerEntryId: { in: entryIds } },
              select: { ledgerEntryId: true, source: true },
          })
        : []
    const map = new Map<number, Set<EvidenceKind>>()
    for (const row of rows) {
        const set = map.get(row.ledgerEntryId as number) ?? new Set<EvidenceKind>()
        set.add(evidenceKindOf(row.source))
        map.set(row.ledgerEntryId as number, set)
    }
    return map
}

/** 取引に付いたレシート・メールの店名（取引の `place` が無いときの店名の手がかり）。取引の id ごとに最初の1件 */
async function linkedStoreNames(userId: string, entryIds: number[]): Promise<Map<number, string>> {
    const rows = entryIds.length
        ? await prisma.receiptImport.findMany({
              where: { userId, ledgerEntryId: { in: entryIds }, storeName: { not: null } },
              select: { ledgerEntryId: true, storeName: true },
              orderBy: { id: "asc" },
          })
        : []
    const map = new Map<number, string>()
    for (const row of rows) if (!map.has(row.ledgerEntryId as number) && row.storeName) map.set(row.ledgerEntryId as number, row.storeName)
    return map
}

/** カード明細の店名の手がかり（`judgeStoreMatch` に渡す形）。お店と先頭の品目名 */
export interface StatementStoreLabel {
    place: string | null
    name: string | null
}

/** レシート・メールの金額が概算か（外貨を円へ換算した・請求額の見込み。Issue #483・#1510） */
function isApproximateReceipt(receipt: { amountApproximate: boolean; originalCurrency: string | null }): boolean {
    return receipt.amountApproximate || (!!receipt.originalCurrency && receipt.originalCurrency !== "JPY")
}

/**
 * 金額が概算の取引の id（Issue #1510）。付いているレシート・メールが概算か、紐付けた定期払いの
 * その日の料金が外貨建てのもの。カード会社の換算額と一致しないので、カード明細の候補を近い金額まで広げる
 */
async function approximateEntryIds(
    userId: string,
    entries: readonly { id: number; date: string; subscriptionId: number | null }[]
): Promise<Set<number>> {
    if (entries.length === 0) return new Set()
    const subscriptionIds = [...new Set(entries.map((e) => e.subscriptionId).filter((id): id is number => id != null))]
    const [receipts, subscriptions] = await Promise.all([
        prisma.receiptImport.findMany({
            where: {
                userId,
                ledgerEntryId: { in: entries.map((e) => e.id) },
                OR: [{ amountApproximate: true }, { AND: [{ originalCurrency: { not: null } }, { originalCurrency: { not: "JPY" } }] }],
            },
            select: { ledgerEntryId: true },
        }),
        subscriptionIds.length
            ? prisma.subscription.findMany({
                  where: { userId, id: { in: subscriptionIds } },
                  select: { id: true, prices: { orderBy: { effectiveFrom: "asc" }, select: { currency: true, effectiveFrom: true } } },
              })
            : [],
    ])
    const ids = new Set(receipts.map((r) => r.ledgerEntryId as number))
    const pricesById = new Map(subscriptions.map((s) => [s.id, s.prices.map((p) => ({ currency: p.currency, effectiveFrom: toDayKey(p.effectiveFrom) }))]))
    for (const entry of entries) {
        const prices = entry.subscriptionId != null ? pricesById.get(entry.subscriptionId) : undefined
        if (!prices?.length) continue
        // その日に有効な料金（`getCurrentPrice` と同じ選び方。最初の適用開始日より前ならいちばん古いもの）
        const price = [...prices].reverse().find((p) => p.effectiveFrom <= entry.date) ?? prices[0]
        if (price.currency !== "JPY") ids.add(entry.id)
    }
    return ids
}

/** 取引の行に、金額が概算か（`approximate`）を付ける */
async function withApproximate<T extends { id: number; date: string; subscriptionId: number | null }>(
    userId: string,
    rows: readonly T[]
): Promise<(T & { approximate: boolean })[]> {
    const ids = await approximateEntryIds(userId, rows)
    return rows.map((r) => ({ ...r, approximate: ids.has(r.id) }))
}

const RECEIPT_ALREADY_REGISTERED = "すでに家計簿に登録しています"

/** 登録できるか（家計簿へ渡す内容が揃っているか）。足りなければ理由を返す */
export function receiptRegisterBlocker(receipt: {
    status: string
    ledgerEntryId: number | null
    totalAmount: number | null
    purchasedAt: Date | null
    items: { amount: number; detailMissing: boolean }[]
    pointPaymentAmount?: number | null
}): string | null {
    if (receipt.ledgerEntryId != null) return RECEIPT_ALREADY_REGISTERED
    if (LEGACY_STATUSES.includes(receipt.status)) return "Zaimへ登録した明細（旧運用）は家計簿に登録できません"
    if (receipt.status === "ANALYZING" || receipt.status === "FAILED") return "解析が終わっていません"
    if (!receipt.purchasedAt) return "購入日を入れてください"
    if (receipt.totalAmount == null || receipt.totalAmount <= 0) return "総額を入れてください"
    if (receipt.items.length === 0) return "商品がありません"
    if (receipt.items.some((i) => i.detailMissing)) return "商品の内訳を取得できていない行があります"
    const sum = receipt.items.reduce((acc, i) => acc + i.amount, 0)
    if (sum !== receipt.totalAmount) {
        return `商品の合計（${sum.toLocaleString("ja-JP")}円）が総額（${receipt.totalAmount.toLocaleString("ja-JP")}円）と一致しません`
    }
    // ポイント分が総額を超えるレシートは登録できない。全額ちょうど（支払0円）は登録できる（#1693）
    if (receiptPaidAmount(receipt.totalAmount, receipt.pointPaymentAmount) < 0) return POINT_PAYMENT_OVER_ERROR
    return null
}


const CANDIDATE_SELECT = {
    id: true,
    fromAccountId: true,
    amount: true,
    date: true,
    place: true,
    origin: true,
    status: true,
    fromAccount: { select: { name: true } },
    payments: { select: { accountId: true, amount: true } },
} satisfies Prisma.LedgerEntrySelect

/** 支払いを分けた反映待ち（#944）は、待っている口座の分の金額でカード明細と突き合わせる */
function withMatchAmount<T extends { amount: number; fromAccountId: number | null; payments: { accountId: number; amount: number }[] }>(row: T): T {
    return { ...row, amount: statementMatchAmount(row) }
}

type CandidateRow = Prisma.LedgerEntryGetPayload<{ select: typeof CANDIDATE_SELECT }>

function toCandidateView(c: CandidateRow): LedgerCandidateView {
    return { id: c.id, date: c.date, amount: c.amount, place: c.place, origin: c.origin, status: c.status, accountName: c.fromAccount?.name ?? null, split: c.payments.length > 0 }
}

function uniqueById<T extends { id: number }>(rows: readonly T[]): T[] {
    return rows.filter((row, i, all) => all.findIndex((x) => x.id === row.id) === i)
}

/**
 * 請求メール・外部アプリの日付より後に届いていた、金額が同じ・店名が近いカード明細（#1690）。前後 `EMAIL_DATE_TOLERANCE_DAYS` 日の
 * 通常の幅の外で、`BILLING_LAG_DAYS` 日後まで。レシート（写真・スマートレシート）なら探さない
 */
async function findLaggedStatements(
    userId: string,
    evidence: { kind: EvidenceKind; storeName: string | null; amount: number; date: string },
    where: Prisma.LedgerEntryWhereInput
): Promise<CandidateRow[]> {
    if (evidence.kind !== "email" && evidence.kind !== "app") return []
    const rows = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            kind: "EXPENSE",
            status: "CONFIRMED",
            amount: evidence.amount,
            date: { gt: addDays(evidence.date, EMAIL_DATE_TOLERANCE_DAYS), lte: addDays(evidence.date, BILLING_LAG_DAYS) },
            ...where,
        },
        select: { ...CANDIDATE_SELECT, lines: { select: { name: true }, orderBy: [{ order: "asc" }, { id: "asc" }], take: 1 } },
    })
    if (rows.length === 0) return []
    const verdicts = await loadStoreVerdicts(userId)
    return rows.filter((row) => {
        const sameStore = judgeStoreMatch({ place: row.place, name: row.lines[0]?.name ?? null }, evidence.storeName, verdicts).status === "same"
        return isBillingLagMatch(row, evidence, sameStore)
    })
}

async function loadRegisterableReceipt(userId: string, receiptId: number) {
    const receipt = await prisma.receiptImport.findFirst({ where: { id: receiptId, userId }, include: { items: true } })
    if (!receipt) throw new Error("レシートが見つかりません")
    const blocker = receiptRegisterBlocker(receipt)
    if (blocker) throw new Error(blocker)
    const kind = evidenceKindOf(receipt.source)
    return { receipt, kind, date: getCalendarDayKey(receipt.purchasedAt as Date), amount: receiptPaidAmount(receipt.totalAmount as number, receipt.pointPaymentAmount), tolerance: dateToleranceOf(kind) }
}

async function buildReceiptLines(userId: string, receipt: ReceiptWithItems) {
    const [resolver, expenseCategories] = await Promise.all([
        loadMappingResolver(userId, PROVIDER),
        prisma.ledgerCategory.findMany({ where: { userId, kind: "EXPENSE" }, select: { id: true } }),
    ])
    return receiptLines(receipt, resolver, new Set(expenseCategories.map((c) => c.id)))
}

type ReceiptTx = Prisma.TransactionClient

/**
 * レシートを取引に紐付ける権利を、「まだ未登録のときだけ」取る。取れなければ例外にし、呼び出し側のトランザクションごと巻き戻す。
 * 取引の新規作成（`createReceiptEntry`）と既存の取引への紐付け（`attachReceiptToEntry`）の両方がこれを通るので、
 * 一括登録・画面からの個別登録・再送が同時に走っても、先に取った1つだけが残る（#894）。
 * Prisma の updateMany は MySQL では先に対象のidを SELECT してから UPDATE するため、条件がUPDATEの時点で評価されず、
 * 同時実行を弾けない。条件付き更新は生のSQLで1文にする（行ロックを取り、コミット済みの値で `ledgerEntryId IS NULL` を判定する）。
 */
async function claimReceipt(tx: ReceiptTx, userId: string, receipt: { id: number }, entryId: number, accountId: number | null): Promise<void> {
    const claimed = await tx.$executeRaw`
        UPDATE \`ReceiptImport\`
        SET \`ledgerEntryId\` = ${entryId}, \`ledgerAccountId\` = ${accountId}, \`updatedAt\` = UTC_TIMESTAMP(3),
            \`status\` = CASE WHEN \`status\` = 'REVIEW_REQUIRED' THEN 'CONFIRMED' ELSE \`status\` END
        WHERE \`id\` = ${receipt.id} AND \`userId\` = ${userId} AND \`ledgerEntryId\` IS NULL`
    if (claimed !== 1) throw new Error(RECEIPT_ALREADY_REGISTERED)
    // 同じ支払いとして紐付けた明細は、代表と同じ取引へ連れて付ける（#1564）
    await attachSamePaymentFollowers(tx, userId, receipt.id, entryId, accountId)
}

/**
 * レシート・メールだけで取引を作る。`accountId` が null なら口座未定の反映待ち。
 * 「Zaimの確認」（`lib/ledger-zaim-review.ts`）に出すのは、スマートレシート・Amazonを自動で登録した取引だけ（#1479）。
 * その経路だけ `leaveUnreviewed` で確認済みの印（`zaimReviewedAt`）を空けて作り、ほかは作った時点で確認済みにする。
 */
async function createReceiptEntry(
    userId: string,
    receipt: ReceiptWithItems,
    date: string,
    amount: number,
    accountId: number | null,
    status: "CONFIRMED" | "PENDING_STATEMENT",
    options: { leaveUnreviewed?: boolean; payments?: ResolvedReceiptSplit["payments"]; pointEarnings?: ParsedPointEarning[] } = {}
): Promise<number> {
    const payments = options.payments ?? []
    const pointEarnings = options.pointEarnings ?? []
    const lines = await buildReceiptLines(userId, receipt)
    // 取引の作成とレシートへの紐付けは1つのトランザクションにし、紐付けは「まだ未登録のときだけ」の条件付き更新で取る。
    // 二つのリクエストが同じレシートを同時に読んでも、先に紐付けた側だけが残り、後の側は取引ごと巻き戻る（#894）
    return prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [accountId, ...payments.map((x) => x.accountId), ...pointEarnings.map((x) => x.accountId)])
        const entry = await tx.ledgerEntry.create({
            data: {
                userId,
                kind: "EXPENSE",
                status,
                date,
                // レシートの購入時刻（JST）を取引へ引き継ぐ。時刻なし（00:00）は null（#1390）
                time: receipt.purchasedAt ? jstTimeOf(receipt.purchasedAt) || null : null,
                amount,
                fromAccountId: accountId,
                place: receipt.storeName?.slice(0, 191) ?? null,
                origin: "RECEIPT",
                zaimReviewedAt: options.leaveUnreviewed ? null : new Date(),
                // 登録で分けた取引の印。カード明細と照合するときに、手で分けた取引と区別する（#1699）
                ...(payments.length > 0
                    ? { receiptSplitRestore: buildSplitMark({ amount, status, fromAccountId: accountId, counterparty: null, payments }) }
                    : {}),
                lines: { create: lines },
                payments: { create: payments.map((x, order) => ({ userId, accountId: x.accountId, amount: x.amount, order })) },
            },
        })
        await claimReceipt(tx, userId, receipt, entry.id, accountId)
        await savePointEarnings(tx, userId, entry.id, pointEarnings)
        return entry.id
    })
}

/** 取引ができた（付いた）レシート・メールに一致する定期払いを自動で紐付ける（#1416）。外貨建てなら元の金額・通貨で比べる */
async function autoLinkSubscription(userId: string, receipt: ReceiptWithItems, entryId: number): Promise<void> {
    const original =
        receipt.originalAmount != null && receipt.originalCurrency
            ? { amount: Number(receipt.originalAmount), currency: receipt.originalCurrency }
            : null
    await autoLinkSubscriptionForEntry(userId, entryId, original)
}

/**
 * レシート・メールを既存の取引の根拠として付ける。口座未定の取引に口座の決まったレシートを付けたら、その口座にする
 * （明細が届く口座なら反映待ちのまま、届かない口座なら確定）。
 */
async function attachReceiptToEntry(
    userId: string,
    receipt: ReceiptWithItems,
    kind: EvidenceKind,
    entryId: number,
    account: { id: number; hasStatementFeed: boolean } | null,
    options: AttachOptions = {},
    pointEarnings: ParsedPointEarning[] = []
): Promise<void> {
    const entry = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId }, include: { lines: true, fromAccount: { select: { name: true } } } })
    if (!entry) throw new Error("付け先の取引が見つかりません")
    if (!updatedAtMatches(options.expectedUpdatedAt, entry.updatedAt)) throw new Error(ENTRY_CHANGED)
    const lines = await buildReceiptLines(userId, receipt)
    // 何を書き換えるか。プレビュー画面と同じ判定（`planAttach`）で決め、画面で外された項目は書き換えない（#947）
    const plan = planAttach({
        entry,
        receipt,
        receiptLines: lines,
        kind,
        account: account ? { id: account.id, name: "" } : null,
        entryAccountName: entry.fromAccount?.name ?? null,
    })
    const select = resolveSelection(plan, options.select)
    const replaceLines = select.lines
    // 金額が近いだけの取引へ付けたときは、正であるカード明細の金額に品目の合計を合わせる
    const gap = entry.amount - lines.reduce((acc, l) => acc + l.amount, 0)
    const placement = replaceLines ? gapPlacement(lines.length, gap) : "none"
    if (placement === "absorb") lines[0] = { ...lines[0], amount: lines[0].amount + gap }
    else if (placement === "line") lines.push({ ...amountGapLine(lines.length, gap), quantity: 1, sourceCategoryName: null, sourceGenreName: null })
    // 店名を上書きしたときも、次の取り込みで戻されないよう手直し済みにする（店名が空のときに埋めるだけなら従来どおり印は付けない）
    const overwritesPlace = select.place && entry.place != null
    const edited = [
        ...new Set([...readEditedFields(entry.editedFields), ...(replaceLines ? ["lines" as const] : []), ...(overwritesPlace ? ["place" as const] : [])]),
    ]
    const assign = select.account && account != null
    const accountId = assign ? account.id : entry.fromAccountId
    // 先にレシートを取る（行ロック）。すでに別の取引に紐付いていたら、取引・品目の変更ごと巻き戻す
    await prisma.$transaction(async (tx) => {
        if (assign || pointEarnings.length > 0) {
            await lockAccountsForWrite(tx, userId, [assign ? account.id : null, ...pointEarnings.map((x) => x.accountId)])
        }
        // プレビューを出してから確定するまでの間に、別の操作で取引が変わっていたら止める（変わった内容を黙って消さない）
        if (options.expectedUpdatedAt !== undefined) {
            await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id = ${entry.id} FOR UPDATE`
            const current = await tx.ledgerEntry.findFirst({ where: { id: entry.id, userId }, select: { updatedAt: true } })
            if (!current || !updatedAtMatches(options.expectedUpdatedAt, current.updatedAt)) throw new Error(ENTRY_CHANGED)
        }
        await claimReceipt(tx, userId, receipt, entry.id, accountId)
        if (replaceLines) await tx.ledgerLine.deleteMany({ where: { entryId: entry.id } })
        await tx.ledgerEntry.update({
            where: { id: entry.id },
            data: {
                ...(select.place ? { place: plan.place.after } : {}),
                // 取り込んだ取引は、次の取り込みでZaimの代表の1行に戻さないよう「品目を手直しした」扱いにする
                ...(entry.sourceProvider ? { editedFields: edited } : {}),
                ...(replaceLines ? { lines: { create: lines } } : {}),
                ...(assign ? { fromAccountId: account.id, status: account.hasStatementFeed ? "PENDING_STATEMENT" : "CONFIRMED" } : {}),
            },
        })
        await savePointEarnings(tx, userId, entry.id, pointEarnings)
        // 口座が決まったら、同じ取引に付いているほかのレシート・メールの口座も揃える
        if (assign) await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: entry.id }, data: { ledgerAccountId: account.id } })
    })
}

/** 付けるときの指定（#947）。何も渡さなければ従来どおり（品目は置き換え、店名は空のときだけ、口座は未定のときだけ決める） */
export interface AttachOptions {
    /** 項目ごとに「変更する」か。無い項目は既定に従う */
    select?: Partial<AttachSelection>
    /** プレビューを出した時点の取引の更新時刻（ISO）。違っていたら、別の操作で変わったとして止める */
    expectedUpdatedAt?: string
}

const ENTRY_CHANGED = "この取引は、プレビューを開いたあとに別の操作で変わりました。開き直してください"

/**
 * レシート・メールを画面から家計簿へ登録する（`accountId` が null なら「あとで決める」）。
 * - 付け先の候補（同じ金額・日付の幅の中の取引。口座を選んだならその口座、未定なら明細が届く口座すべてと、口座未定の反映待ち）が
 *   あれば、1件でも候補を返して人に選ばせる（#859。カード明細との結び付けは必ず確認を経る）
 * - 無ければ新しく作る（明細が届く口座・口座未定なら「反映待ち」、届かない口座なら「確定」）
 * - `targetEntryId` で選んだ取引に付ける。0 は「別の支払いとして登録」
 * - `split` を渡すと、支払いを複数の口座に分けて登録する（#1694。`accountId` は使わない）
 * - `pointEarnings` は確認画面で入れた、この支払いで付いたポイント（#1933）。取引を作る・付けるのと同じトランザクションで書く
 */
export async function registerReceiptToLedger(
    userId: string,
    receiptId: number,
    accountId: number | null,
    targetEntryId?: number,
    options: AttachOptions = {},
    split: ReceiptSplitRequest | null = null,
    pointEarnings: ParsedPointEarning[] = []
): Promise<RegisterResult> {
    const { receipt, kind, date, amount, tolerance } = await loadRegisterableReceipt(userId, receiptId)
    // 全額をポイント・クーポンで払ったレシート（支払0円。#1693）は口座を動かさないので、付け先を探さず口座なしの確定で作る
    if (amount === 0) return createFullPointEntry(userId, receipt, date, { pointEarnings })
    if (split) return registerSplitReceipt(userId, { receipt, kind, date, amount, tolerance }, split, targetEntryId, pointEarnings)
    const account =
        accountId == null
            ? null
            : await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { id: true, hasStatementFeed: true } })
    if (accountId != null && !account) throw new Error("口座が見つかりません")

    // 自動で付ける候補（日付の幅の中・金額一致）と、確認に回す候補（日付が近い・金額が近い）をまとめて読む
    const window = Math.max(tolerance, EMAIL_DATE_TOLERANCE_DAYS)
    const nearby = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            kind: "EXPENSE",
            date: { gte: addDays(date, -window), lte: addDays(date, window) },
            status: { in: ["CONFIRMED", "PENDING_STATEMENT"] },
            OR: [
                accountId != null ? { fromAccountId: accountId } : { fromAccount: { is: { hasStatementFeed: true } } },
                { fromAccountId: null, status: "PENDING_STATEMENT" },
            ],
        },
        select: CANDIDATE_SELECT,
    })
    const kinds = await linkedKinds(userId, nearby.map((e) => e.id))
    // 同じ種類の根拠（レシート同士・メール同士）がもう付いている取引は、別の支払いとみなす
    const eligible = nearby.filter((e) => !(kinds.get(e.id)?.has(kind) ?? false))
    const target = { accountId, amount, date, tolerance, allowUnassigned: true }
    const candidates = exactCandidates(target, eligible)
    // 日付だけ違う（レシートは同じ日でないと候補にしない）・金額だけ近い取引も、確認には出す（#814）
    // 請求メールより後に届いていたカード明細（#1690）も確認に出す
    const lagged = await findLaggedStatements(
        userId,
        { kind, storeName: receipt.storeName, amount, date },
        accountId != null ? { fromAccountId: accountId } : { fromAccount: { is: { hasStatementFeed: true } } }
    )
    const laggedKinds = await linkedKinds(userId, lagged.map((e) => e.id))
    const loose = uniqueById([
        ...exactCandidates({ ...target, tolerance: window }, eligible),
        ...nearCandidates(target, eligible),
        ...lagged.filter((e) => !(laggedKinds.get(e.id)?.has(kind) ?? false)),
    ]).filter((c) => !candidates.some((x) => x.id === c.id))
    const all = [...candidates, ...loose]

    if (targetEntryId != null && targetEntryId !== 0) {
        if (!all.some((c) => c.id === targetEntryId)) throw new Error("選んだ取引は付け先にできません")
        await attachReceiptToEntry(userId, receipt, kind, targetEntryId, account, options, pointEarnings)
        return finishChosenAttach(userId, receipt, targetEntryId)
    }
    const decision = decideRegistration(account ? account.hasStatementFeed : null, targetEntryId === 0 ? [] : all.map((c) => c.id))
    if (decision.action === "choose") return { result: "choose", candidates: all.map(toCandidateView) }
    const entryId = await createReceiptEntry(userId, receipt, date, amount, accountId, decision.status, { pointEarnings })
    await autoLinkSubscription(userId, receipt, entryId)
    return { result: "created", entryId, status: decision.status }
}

/** 付け先にしたあとの後始末。人が付け先を選んで紐付けたので、確認済みにする（「Zaimの確認」に残さない。#1494 と同じ扱い） */
async function finishChosenAttach(userId: string, receipt: ReceiptWithItems, entryId: number): Promise<RegisterResult> {
    await prisma.ledgerEntry.updateMany({ where: { id: entryId, userId, zaimReviewedAt: null }, data: { zaimReviewedAt: new Date() } })
    await autoLinkSubscription(userId, receipt, entryId)
    return { result: "attached", entryId }
}

/**
 * 支払いを複数の口座に分けて登録する（#1694）。持ち方は手入力の「支払いを分ける」と同じ。
 * 同じ支払いかもしれない取引（カードの分の明細・すでに記録した取引）があれば、単独の口座のときと同じく人に選ばせる
 */
async function registerSplitReceipt(
    userId: string,
    { receipt, kind, date, amount, tolerance }: Awaited<ReturnType<typeof loadRegisterableReceipt>>,
    request: ReceiptSplitRequest,
    targetEntryId: number | undefined,
    pointEarnings: ParsedPointEarning[]
): Promise<RegisterResult> {
    const accounts = await loadReceiptLedgerAccounts(userId)
    const feedById = new Map(accounts.map((a) => [a.id, a.hasStatementFeed]))
    const resolved = resolveReceiptSplit(request, amount, (id) => feedById.get(id) ?? false)
    if (!resolved.ok) throw new Error(resolved.error)
    const split = resolved.value
    if (split.payments.some((p) => !feedById.has(p.accountId))) throw new Error("口座が見つかりません")

    const window = Math.max(tolerance, EMAIL_DATE_TOLERANCE_DAYS)
    const ids = split.payments.map((p) => p.accountId)
    const accountWhere: Prisma.LedgerEntryWhereInput[] = [
        { fromAccountId: { in: ids } },
        { payments: { some: { accountId: { in: ids } } } },
        { fromAccountId: null, status: "PENDING_STATEMENT" },
        ...(split.later ? [{ fromAccount: { is: { hasStatementFeed: true } } }] : []),
    ]
    const select = { ...CANDIDATE_SELECT, fromAccount: { select: { name: true, hasStatementFeed: true } } } satisfies Prisma.LedgerEntrySelect
    const nearby = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            kind: "EXPENSE",
            date: { gte: addDays(date, -window), lte: addDays(date, window) },
            status: { in: ["CONFIRMED", "PENDING_STATEMENT"] },
            OR: accountWhere,
        },
        select,
    })
    // 請求メールより後に届いていたカード明細（#1690）も確認に出す
    const lagged =
        split.awaitedAmount != null
            ? await findLaggedStatements(
                  userId,
                  { kind, storeName: receipt.storeName, amount: split.awaitedAmount, date },
                  split.awaitedAccountId != null ? { fromAccountId: split.awaitedAccountId } : { fromAccount: { is: { hasStatementFeed: true } } }
              )
            : []
    const laggedRows = lagged.length ? await prisma.ledgerEntry.findMany({ where: { userId, id: { in: lagged.map((e) => e.id) } }, select }) : []
    const rows = uniqueById([...nearby, ...laggedRows]).sort(
        (a, b) => Math.abs(Date.parse(a.date) - Date.parse(date)) - Math.abs(Date.parse(b.date) - Date.parse(date)) || a.id - b.id
    )
    const kinds = await linkedKinds(userId, rows.map((e) => e.id))
    const toTarget = (e: (typeof rows)[number]): SplitTargetEntry => ({
        amount: e.amount,
        status: e.status,
        fromAccountId: e.fromAccountId,
        fromHasStatementFeed: e.fromAccount?.hasStatementFeed ?? false,
        payments: e.payments,
    })
    // 同じ種類の根拠（レシート同士・メール同士）がもう付いている取引は、別の支払いとみなす
    const candidates = rows.filter((e) => !(kinds.get(e.id)?.has(kind) ?? false) && splitTargetKind(toTarget(e), split, amount) !== null)

    if (targetEntryId != null && targetEntryId !== 0) {
        const target = candidates.find((c) => c.id === targetEntryId)
        if (!target) throw new Error("選んだ取引は付け先にできません")
        if (splitTargetKind(toTarget(target), split, amount) === "keep") {
            await attachReceiptToEntry(userId, receipt, kind, target.id, null, {}, pointEarnings)
        } else {
            await attachSplitReceiptToEntry(userId, receipt, target.id, planSplitAttach(toTarget(target), split, amount), target, pointEarnings)
        }
        return finishChosenAttach(userId, receipt, target.id)
    }
    if (targetEntryId == null && candidates.length > 0) return { result: "choose", candidates: candidates.map(toCandidateView) }
    const entryId = await createReceiptEntry(userId, receipt, date, amount, split.fromAccountId, split.status, { payments: split.payments, pointEarnings })
    await autoLinkSubscription(userId, receipt, entryId)
    return { result: "created", entryId, status: split.status }
}

/**
 * 分けていない取引にレシートを付けて、金額と支払いをレシートのとおりにする（#1694）。品目はレシートの内容に置き換える。
 * `before` は付けられるかを判定した時点の内容で、そこから変わっていたら止める
 */
async function attachSplitReceiptToEntry(
    userId: string,
    receipt: ReceiptWithItems,
    entryId: number,
    plan: ReturnType<typeof planSplitAttach>,
    before: { amount: number; status: string; fromAccountId: number | null },
    pointEarnings: ParsedPointEarning[]
): Promise<void> {
    const lines = await buildReceiptLines(userId, receipt)
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [plan.fromAccountId, ...plan.payments.map((p) => p.accountId), ...pointEarnings.map((p) => p.accountId)])
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id = ${entryId} FOR UPDATE`
        const entry = await tx.ledgerEntry.findFirst({ where: { id: entryId, userId }, include: { payments: { select: { id: true } } } })
        if (
            !entry ||
            entry.payments.length > 0 ||
            entry.amount !== before.amount ||
            entry.status !== before.status ||
            entry.fromAccountId !== before.fromAccountId
        ) {
            throw new Error(ENTRY_CHANGED)
        }
        await claimReceipt(tx, userId, receipt, entryId, plan.fromAccountId)
        // 取り込んだ取引は、次の取り込みで金額・口座・品目を戻さないよう手直し済みにする
        const edited = [...new Set([...readEditedFields(entry.editedFields), "amount" as const, "accounts" as const, "lines" as const])]
        await tx.ledgerLine.deleteMany({ where: { entryId } })
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                amount: plan.amount,
                status: plan.status,
                fromAccountId: plan.fromAccountId,
                counterparty: null,
                ...(entry.place ? {} : { place: receipt.storeName?.slice(0, 191) ?? null }),
                ...(entry.sourceProvider ? { editedFields: edited } : {}),
                // 外すときに、ここで変えた金額と支払いだけを戻せるようにする（#1699）
                receiptSplitRestore: buildSplitRestore(
                    { ...entry, editedFields: readEditedFields(entry.editedFields) },
                    { ...plan, counterparty: null }
                ),
                lines: { create: lines },
                payments: { create: plan.payments.map((p, order) => ({ userId, accountId: p.accountId, amount: p.amount, order })) },
            },
        })
        await savePointEarnings(tx, userId, entryId, pointEarnings)
        await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: entryId }, data: { ledgerAccountId: plan.fromAccountId } })
    })
    // 金額が変わって候補でなくなった照合待ちは、別の支払いとして戻す
    await releaseOrphanedMatches(userId)
}

/** 全額をポイント・クーポンで払ったレシートの取引（0円・出金元なし・確定。#1693）を作る */
async function createFullPointEntry(
    userId: string,
    receipt: ReceiptWithItems,
    date: string,
    options: { leaveUnreviewed?: boolean; pointEarnings?: ParsedPointEarning[] } = {}
): Promise<{ result: "created"; entryId: number; status: "CONFIRMED" }> {
    const entryId = await createReceiptEntry(userId, receipt, date, 0, null, "CONFIRMED", options)
    await autoLinkSubscription(userId, receipt, entryId)
    return { result: "created", entryId, status: "CONFIRMED" }
}

export type ImportedRegisterResult =
    | { result: "attached"; entryId: number }
    | { result: "created"; entryId: number; heldStatements: number }
    | { result: "choose" }

/**
 * メール・外部アプリ（`/api/receipts/import`）の明細を、口座を決めずに家計簿へ登録する（#859）。人がいないので選ばせない。
 * - 同じ支払いの別の根拠（Gmailとcar-careなど。#857）がすでに付いた取引が1件あれば、それに付ける。複数なら止める（`choose`）
 * - 無ければ口座未定の反映待ちを作る。すでに届いていたカード明細（まだ根拠の無いもの）が同じ金額・日付の幅の中にあれば、
 *   それを照合待ちに戻し、確認待ちの画面で人に確かめてもらう（確かめるまでカード明細は集計に入れない）
 */
export async function registerImportedReceipt(
    userId: string,
    receiptId: number,
    options: { leaveUnreviewed?: boolean } = {}
): Promise<ImportedRegisterResult> {
    const { receipt, kind, date, amount, tolerance } = await loadRegisterableReceipt(userId, receiptId)
    // 全額をポイント・クーポンで払ったレシート（支払0円。#1693）は、カード明細を待たずに口座なしの確定で作る
    if (amount === 0) {
        const created = await createFullPointEntry(userId, receipt, date, options)
        return { result: "created", entryId: created.entryId, heldStatements: 0 }
    }
    const nearby = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            kind: "EXPENSE",
            date: { gte: addDays(date, -tolerance), lte: addDays(date, tolerance) },
            OR: [
                { fromAccountId: null, status: "PENDING_STATEMENT" },
                { status: "CONFIRMED", origin: "SOURCE", fromAccount: { is: { hasStatementFeed: true } } },
            ],
        },
        select: CANDIDATE_SELECT,
    })
    const kinds = await linkedKinds(userId, nearby.map((e) => e.id))
    const matches = exactCandidates({ accountId: null, amount, date, tolerance }, nearby)
    // 根拠がもう付いている取引（人が一度確かめた支払い）には、別の種類の根拠を付ける
    const withEvidence = matches.filter((e) => (kinds.get(e.id)?.size ?? 0) > 0 && !kinds.get(e.id)?.has(kind))
    if (withEvidence.length === 1) {
        await attachReceiptToEntry(userId, receipt, kind, withEvidence[0].id, null)
        await autoLinkSubscription(userId, receipt, withEvidence[0].id)
        return { result: "attached", entryId: withEvidence[0].id }
    }
    if (withEvidence.length > 1) return { result: "choose" }
    // 根拠の無い口座未定の反映待ち（手入力など）は付けず、根拠の無いカード明細だけを確かめてもらう
    // 請求メールより後に届いていたカード明細（#1690）も、根拠が無ければ確かめてもらう
    const lagged = await findLaggedStatements(
        userId,
        { kind, storeName: receipt.storeName, amount, date },
        { origin: "SOURCE", fromAccount: { is: { hasStatementFeed: true } } }
    )
    const laggedKinds = await linkedKinds(userId, lagged.map((e) => e.id))
    const statements = uniqueById([
        ...matches.filter((e) => e.status === "CONFIRMED" && !kinds.has(e.id)),
        ...lagged.filter((e) => !laggedKinds.has(e.id)),
    ])
    const entryId = await createReceiptEntry(userId, receipt, date, amount, null, "PENDING_STATEMENT", {
        leaveUnreviewed: options.leaveUnreviewed,
    })
    await autoLinkSubscription(userId, receipt, entryId)
    const held = statements.length
        ? await prisma.ledgerEntry.updateMany({ where: { userId, id: { in: statements.map((e) => e.id) }, status: "CONFIRMED" }, data: { status: "MATCH_PENDING" } })
        : { count: 0 }
    return { result: "created", entryId, heldStatements: held.count }
}

/**
 * レシート・メールを家計簿の取引から外す。
 * - レシートだけで作った取引（ほかに根拠が無い）は消す
 * - カード明細の取引に付けていたなら、品目をカード明細の内容に戻す
 */
export async function unregisterReceiptFromLedger(userId: string, receiptId: number): Promise<void> {
    const receipt = await prisma.receiptImport.findFirst({ where: { id: receiptId, userId } })
    if (!receipt || receipt.ledgerEntryId == null) throw new Error("家計簿に登録していません")
    const entryId = receipt.ledgerEntryId
    const [entry, totalOthers, followers, records] = await Promise.all([
        prisma.ledgerEntry.findFirst({ where: { id: entryId, userId } }),
        prisma.receiptImport.count({ where: { userId, ledgerEntryId: entryId, id: { not: receipt.id } } }),
        // 代表と一緒に付いた明細（#1564）は「ほかの根拠」に数えず、代表と同時に外す
        prisma.receiptImport.count({ where: { userId, ledgerEntryId: entryId, setAsideReason: "SAME_PAYMENT", setAsideForReceiptId: receipt.id } }),
        prisma.ledgerSourceRecord.findMany({ where: { userId, entryId }, orderBy: { id: "asc" } }),
    ])
    // 取り込んだ取引を分けて反映待ちにし、カード明細と照合すると記録が2件付く（#1700）。品目を戻す元は決まった順で1件選ぶ
    const record = entry ? pickRestoreRecord(records, entry.amount) : (records[0] ?? null)
    const others = otherEvidenceCount(totalOthers, followers)
    const detach = (db: Prisma.TransactionClient) => [
        db.receiptImport.update({ where: { id: receipt.id }, data: { ledgerEntryId: null, ledgerAccountId: null } }),
        db.receiptImport.updateMany({
            where: { userId, ledgerEntryId: entryId, setAsideReason: "SAME_PAYMENT", setAsideForReceiptId: receipt.id },
            data: { ledgerEntryId: null, ledgerAccountId: null },
        }),
    ]
    if (entry && record && others === 0) {
        await restoreSourceEntry(userId, entry, record, detach)
        // 外したことで候補の無くなった照合待ちは、別の支払いとして戻す
        await releaseOrphanedMatches(userId)
        return
    }
    const ops: Prisma.PrismaPromise<unknown>[] = detach(prisma) as Prisma.PrismaPromise<unknown>[]
    if (entry && !record && others === 0 && entry.origin === "RECEIPT") {
        const adjustments = await loadRemovedPointBaseAdjustments(prisma, userId, [entryId])
        if (adjustments.length > 0) ops.push(prisma.ledgerEntry.createMany({ data: adjustments }))
        ops.push(
            prisma.ledgerLine.deleteMany({ where: { entryId } }),
            prisma.ledgerAdvance.deleteMany({ where: { entryId, userId } }),
            prisma.ledgerPointEarning.deleteMany({ where: { entryId, userId } }),
            prisma.ledgerPayment.deleteMany({ where: { entryId, userId } }),
            prisma.ledgerEntry.delete({ where: { id: entryId } })
        )
    }
    await prisma.$transaction(ops)
    // 外したことで候補の無くなった照合待ちは、別の支払いとして戻す
    await releaseOrphanedMatches(userId)
}

/** 外すときに戻し先の口座が付け替わっていた場合に、やり直す回数の上限 */
const RESTORE_ATTEMPTS = 3

/**
 * 取り込んだ取引から最後のレシート・メールを外し、品目を取り込み元の内容に戻す。金額と支払いは、紐付けで変えた記録があり、
 * そのあと変わっていないときだけ戻す（#1699）。紐付けの前からの分割・手直しは残し、品目の合計は残る金額に合わせる。
 * `detach` はレシート・メールを取引から外す書き込み（同じトランザクションで実行する）
 *
 * 戻し先の口座は取引より先にロックするため、取引をロックする前に読んだ記録から決める。その間に口座の結合が記録の口座を
 * 付け替えていたら（#1709）、何も書かずにやり直し、付け替え後の口座をロックしてから戻せるかを決める
 */
async function restoreSourceEntry(
    userId: string,
    entry: { id: number; receiptSplitRestore: Prisma.JsonValue },
    record: { provider: string; payload: Prisma.JsonValue },
    detach: (db: Prisma.TransactionClient) => PromiseLike<unknown>[]
): Promise<void> {
    const resolver = await loadMappingResolver(userId, record.provider)
    const payload = record.payload as unknown as SourceRecordInput
    const entryId = entry.id
    const restoreAccountOf = (value: Prisma.JsonValue) => readSplitRestore(value)?.before.fromAccountId ?? null
    let restoreAccountId = restoreAccountOf(entry.receiptSplitRestore)
    // 戻すかどうかは、取引の行をロックして読み直した内容で決める（確かめてから書くまでの間の編集を消さない）
    const attempt = () => prisma.$transaction(async (tx) => {
        // 戻し先の口座が削除と競合しないようにする（#917）。取引より先に口座をロックする
        // 戻し先の口座が消えていたら（記録だけが古い口座を指している）、金額と支払いは戻さない（#1700）
        const accountGone =
            restoreAccountId != null &&
            (await tx.$queryRaw<{ id: number }[]>`SELECT id FROM LedgerAccount WHERE userId = ${userId} AND id = ${restoreAccountId} LOCK IN SHARE MODE`)
                .length === 0
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id = ${entryId} FOR UPDATE`
        const current = await tx.ledgerEntry.findFirstOrThrow({ where: { id: entryId, userId }, include: { payments: true } })
        const latestAccountId = restoreAccountOf(current.receiptSplitRestore)
        if (latestAccountId !== restoreAccountId) return { latestAccountId }
        const restore = accountGone ? null : planSplitRestore(current.receiptSplitRestore, current, payload.amount)
        const drafts = buildLineDrafts(payload, resolver).map((l, i) => ({ order: i, ...l }))
        const gap = (restore?.amount ?? current.amount) - drafts.reduce((acc, l) => acc + l.amount, 0)
        const placement = current.kind === "EXPENSE" && drafts.length > 0 ? gapPlacement(drafts.length, gap) : "none"
        if (placement === "absorb") drafts[0] = { ...drafts[0], amount: drafts[0].amount + gap }
        const lines = placement === "line" ? [...drafts, amountGapLine(drafts.length, gap)] : drafts
        // 品目の合計を残る金額に合わせたときは、次の取り込みで取り込み元の品目に戻さないよう手直し済みのままにする
        const reverted: string[] = [...(restore?.revertedFields ?? []), ...(placement === "none" ? ["lines"] : [])]
        const edited = [...new Set([...readEditedFields(current.editedFields), ...(placement === "none" ? [] : ["lines" as const])])].filter(
            (f) => !reverted.includes(f)
        )
        for (const op of detach(tx)) await op
        if (restore) await tx.ledgerPayment.deleteMany({ where: { entryId, userId } })
        await tx.ledgerLine.deleteMany({ where: { entryId } })
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                ...(restore
                    ? {
                          amount: restore.amount,
                          status: restore.status as LedgerEntryStatus,
                          fromAccountId: restore.fromAccountId,
                          counterparty: restore.counterparty,
                      }
                    : {}),
                receiptSplitRestore: Prisma.DbNull,
                editedFields: edited.length > 0 ? edited : Prisma.DbNull,
                lines: { create: lines },
            },
        })
        return null
    })
    for (let i = 0; i < RESTORE_ATTEMPTS; i++) {
        const stale = await attempt()
        if (!stale) return
        restoreAccountId = stale.latestAccountId
    }
    throw new Error(LOCK_CONFLICT_MESSAGE)
}

/** 支払った口座として選べる口座（表示中・証券以外） */
export async function loadReceiptLedgerAccounts(userId: string) {
    return prisma.ledgerAccount.findMany({
        where: { userId, hidden: false, kind: { not: "SECURITIES" } },
        orderBy: [{ order: "asc" }, { id: "asc" }],
        select: { id: true, name: true, kind: true, hasStatementFeed: true, creditCards: { select: { numberTail4: true }, orderBy: { id: "asc" } } },
    })
}

/** 登録の画面に出す、選べる口座と、今付いている取引 */
export async function loadReceiptLedgerState(userId: string, receiptId: number) {
    const [accounts, pointRows, zaimLinked, receipt] = await Promise.all([
        loadReceiptLedgerAccounts(userId),
        // 「ポイント還元」欄（#1933）。非表示でも自動計算の口座は出すので、支払い口座の一覧とは別に読む
        prisma.ledgerAccount.findMany({
            where: { userId, kind: "POINT" },
            orderBy: [{ order: "asc" }, { id: "asc" }],
            select: { id: true, name: true, kind: true, hidden: true, pointSourceAccountId: true, pointRateBp: true, pointBonusLagDays: true },
        }),
        loadZaimLinkedAccountIds(userId),
        prisma.receiptImport.findFirst({
            where: { id: receiptId, userId },
            select: { ledgerEntryId: true, ledgerAccountId: true },
        }),
    ])
    const entry = receipt?.ledgerEntryId
        ? await prisma.ledgerEntry.findFirst({
              where: { id: receipt.ledgerEntryId, userId },
              select: { id: true, date: true, amount: true, status: true, origin: true, fromAccountId: true },
          })
        : null
    // Zaimと対応付けた口座も選べる（#1971）。入れたポイントは残高に足さないので、画面で断り書きを出す
    const pointAccounts = pointRows.map((a) => ({ ...a, zaimLinked: zaimLinked.has(a.id) }))
    return { accounts, pointAccounts, entry, ledgerAccountId: receipt?.ledgerAccountId ?? null }
}

/* ───────────── 後から届いたカード明細（取り込み側から呼ぶ） ───────────── */

/** 候補を探す明細。まだ取引にしていない（取り込み中の）ものも渡せるよう、取引の行とは別の形で受ける */
export interface StatementToMatch {
    kind: string
    fromAccountId: number | null
    toAccountId: number | null
    amount: number
    date: string
    /** 人が「違う」を押した取引 */
    rejectedIds: readonly number[]
    /** 店名の手がかり。照合待ちにした取引の place・先頭の品目名と同じものを渡す */
    card: StatementStoreLabel
}

export interface StatementMatches {
    exactIds: number[]
    nearIds: number[]
}

/**
 * 後から届いた明細と、同じ支払い・入金かもしれない取引を探す。結果は `statements` と同じ並び。
 * 取り込み時（`placeNewStatement`）・照合待ちの再評価（`loadMatchReviews`・`releaseOrphanedMatches`）・残高の計算
 * （`loadUncountedStatementIds`）が同じ判定を使う（食い違うと、取り込み時に止めた照合待ちが再評価で確定へ戻る）。
 *
 * - 支出の明細 ⇔ 反映待ちの支出（同じ口座と、口座未定。#859）。レシートの付いた取引は同じ日だけ、メール・手入力だけの取引は
 *   メールと同じ誤差を許す。金額が近いだけの候補（`nearIds`）は同じ口座のものと、金額が概算（外貨建て。#1510）の口座未定のもの。
 *   請求のあとに届いたカード明細（メール・外部アプリの日付の `BILLING_LAG_DAYS` 日後まで、金額が同じ・店名が近い。#1690）も `exactIds` に入れる
 * - 収入・支出・振替の明細 ⇔ 手入力した確定済みの取引（`manualFitsStatement`。#2077）
 */
export async function findStatementMatches(userId: string, statements: readonly StatementToMatch[]): Promise<StatementMatches[]> {
    const results = statements.map((): StatementMatches => ({ exactIds: [], nearIds: [] }))
    if (statements.length === 0) return results
    const days = statements.map((s) => s.date).sort()
    const [firstDay, lastDay] = [days[0], days[days.length - 1]]
    const expenseAccounts = [...new Set(statements.flatMap((s) => (s.kind === "EXPENSE" && s.fromAccountId !== null ? [s.fromAccountId] : [])))]
    const amounts = [...new Set(statements.map((s) => s.amount))]
    const [pendings, manualRows] = await Promise.all([
        expenseAccounts.length === 0
            ? []
            : prisma.ledgerEntry
                  .findMany({
                      where: {
                          userId,
                          kind: "EXPENSE",
                          status: "PENDING_STATEMENT",
                          OR: [{ fromAccountId: { in: expenseAccounts } }, { fromAccountId: null }],
                          date: { gte: addDays(firstDay, -BILLING_LAG_DAYS), lte: addDays(lastDay, EMAIL_DATE_TOLERANCE_DAYS) },
                      },
                      select: { id: true, fromAccountId: true, amount: true, date: true, place: true, subscriptionId: true, payments: { select: { accountId: true, amount: true } } },
                  })
                  .then((rows) => withApproximate(userId, rows.map(withMatchAmount))),
        prisma.ledgerEntry.findMany({
            where: {
                ...MANUAL_ENTRY_WHERE,
                userId,
                date: { gte: addDays(firstDay, -MANUAL_DATE_TOLERANCE_DAYS), lte: addDays(lastDay, MANUAL_DATE_TOLERANCE_DAYS) },
                OR: [{ amount: { in: amounts } }, { payments: { some: { amount: { in: amounts } } } }],
            },
            select: { id: true, kind: true, fromAccountId: true, toAccountId: true, amount: true, date: true, payments: { select: { accountId: true, amount: true } } },
        }),
    ])
    const manuals = await withMatchedSides(userId, await withoutSourceRecords(userId, manualRows))
    const pendingIds = pendings.map((p) => p.id)
    const [kinds, stores, verdicts] = await Promise.all([
        linkedKinds(userId, pendingIds),
        pendingIds.length > 0 ? linkedStoreNames(userId, pendingIds) : new Map<number, string>(),
        pendingIds.length > 0 ? loadStoreVerdicts(userId) : null,
    ])
    statements.forEach((statement, index) => {
        const { exactIds, nearIds } = results[index]
        const { amount, date, fromAccountId: accountId } = statement
        const rejected = new Set(statement.rejectedIds)
        if (statement.kind === "EXPENSE" && accountId !== null) {
            for (const pending of pendings) {
                if (rejected.has(pending.id) || (pending.fromAccountId !== null && pending.fromAccountId !== accountId)) continue
                const tolerance = kinds.get(pending.id)?.has("receipt") ? 0 : EMAIL_DATE_TOLERANCE_DAYS
                const target = { accountId, amount, date, tolerance, allowUnassigned: true }
                if (exactCandidates(target, [pending]).length > 0) exactIds.push(pending.id)
                else if (nearCandidates(target, [pending]).length > 0) nearIds.push(pending.id)
                else if (verdicts && pending.amount === amount && billingLagKindOf(kinds.get(pending.id)) != null) {
                    const label = pending.place ?? stores.get(pending.id) ?? null
                    const sameStore = judgeStoreMatch(statement.card, label, verdicts).status === "same"
                    if (isBillingLagMatch({ amount, date }, { ...pending, kind: billingLagKindOf(kinds.get(pending.id)) }, sameStore)) exactIds.push(pending.id)
                }
            }
        }
        for (const manual of manuals) if (!rejected.has(manual.id) && manualFitsStatement(statement, manual)) exactIds.push(manual.id)
    })
    return results
}

/** 手入力した（取り込み元の無い）確定済みの取引。残高調整・CSVの移行分・取り込んだ明細は含めない */
const MANUAL_ENTRY_WHERE = {
    kind: { in: ["EXPENSE", "INCOME", "TRANSFER"] },
    status: "CONFIRMED",
    origin: { in: ["MANUAL", "RECEIPT"] },
    sourceProvider: null,
} satisfies Prisma.LedgerEntryWhereInput

/** もう明細の記録が付いている取引を除く */
async function withoutSourceRecords<T extends { id: number }>(userId: string, rows: readonly T[]): Promise<T[]> {
    if (rows.length === 0) return []
    const linked = await prisma.ledgerSourceRecord.findMany({ where: { userId, entryId: { in: rows.map((r) => r.id) } }, select: { entryId: true } })
    const ids = new Set(linked.map((r) => r.entryId))
    return rows.filter((r) => !ids.has(r.id))
}

/**
 * 手入力の振替に、片側の明細とまとめ済みの向きを付ける（#2082）。まとめた明細の記録は取引を指さない
 * （`DISMISSED`）ので、`pendingFields` に控えた `sideOfEntryId` から引く。
 */
async function withMatchedSides<T extends { id: number; kind: string }>(userId: string, rows: readonly T[]): Promise<(T & { matchedSides: string[] })[]> {
    const transfers = new Set(rows.filter((r) => r.kind === "TRANSFER").map((r) => r.id))
    const records =
        transfers.size === 0
            ? []
            : await prisma.ledgerSourceRecord.findMany({
                  where: { userId, state: "DISMISSED", entryId: null, pendingFields: { not: Prisma.AnyNull } },
                  select: { pendingFields: true },
              })
    const sides = new Map<number, string[]>()
    for (const { pendingFields } of records) {
        const mark = pendingFields as { sideOfEntryId?: unknown; side?: unknown } | null
        if (typeof mark?.sideOfEntryId !== "number" || typeof mark.side !== "string" || !transfers.has(mark.sideOfEntryId)) continue
        sides.set(mark.sideOfEntryId, [...(sides.get(mark.sideOfEntryId) ?? []), mark.side])
    }
    return rows.map((r) => ({ ...r, matchedSides: sides.get(r.id) ?? [] }))
}

const HELD_SELECT = {
    id: true,
    kind: true,
    fromAccountId: true,
    toAccountId: true,
    amount: true,
    date: true,
    place: true,
    matchRejectedIds: true,
    lines: { select: { name: true }, orderBy: [{ order: "asc" }, { id: "asc" }], take: 1 },
} satisfies Prisma.LedgerEntrySelect

type HeldRow = Prisma.LedgerEntryGetPayload<{ select: typeof HELD_SELECT }>

function toStatement(entry: HeldRow): StatementToMatch {
    return { ...entry, rejectedIds: readRejectedIds(entry.matchRejectedIds), card: { place: entry.place, name: entry.lines[0]?.name ?? null } }
}

/**
 * 残高に数えない紐付け待ちの明細の id（#2077）。相手の取引をもう同じ口座の残高に数えている明細は、決まるまで数えない。
 * 口座未定の反映待ちしか候補に無い明細は、相手を残高に数えていないので含めない（明細のほうを数える）。
 */
export async function loadUncountedStatementIds(userId: string): Promise<Set<number>> {
    const held = await prisma.ledgerEntry.findMany({ where: { userId, status: "MATCH_PENDING" }, select: HELD_SELECT, orderBy: [{ date: "asc" }, { id: "asc" }] })
    if (held.length === 0) return new Set()
    const matches = await findStatementMatches(userId, held.map(toStatement))
    const ids = [...new Set(matches.flatMap((m) => [...m.exactIds, ...m.nearIds]))]
    if (ids.length === 0) return new Set()
    const rows = await prisma.ledgerEntry.findMany({
        where: { userId, id: { in: ids } },
        select: { id: true, date: true, amount: true, fromAccountId: true, toAccountId: true, payments: { select: { accountId: true, amount: true } } },
    })
    const byId = new Map(rows.map((r) => [r.id, r]))
    return pickUncountedStatements(
        held.map((entry, i) => {
            const accountIds = [entry.fromAccountId, entry.toAccountId].filter((id): id is number => id !== null)
            const counted = (id: number) => {
                const row = byId.get(id)
                return row !== undefined && accountIds.every((a) => Math.sign(balanceEffect(a, row)) === Math.sign(balanceEffect(a, entry)))
            }
            return { id: entry.id, accountIds, candidateIds: accountIds.length === 0 ? [] : [...matches[i].exactIds, ...matches[i].nearIds].filter(counted) }
        })
    )
}

export { decideStatement }

/**
 * 反映待ちの取引を、届いたカード明細で確定にする（金額・日付・口座はカード明細の値。品目は手直し扱いで残す）。
 * 口座未定の反映待ちは、ここでカード明細の口座に決まる（#859）。
 */
export function confirmPendingWithStatementData(
    entry: { editedFields: unknown; amount: number },
    statement: { date: string; amount: number; sourceProvider: string; sourceFromName: string | null; fromAccountId: number | null }
) {
    const edited = [...new Set([...readEditedFields(entry.editedFields), "lines" as const])]
    return {
        status: "CONFIRMED" as const,
        date: statement.date,
        amount: statement.amount,
        fromAccountId: statement.fromAccountId,
        sourceProvider: statement.sourceProvider,
        sourceFromName: statement.sourceFromName,
        editedFields: edited,
    }
}

/** 金額が近いだけの候補にまとめたとき、品目の合計をカード明細の金額へ合わせる差額の行 */
export function amountGapLine(order: number, gap: number) {
    return { order, name: AMOUNT_GAP_LINE_NAME, amount: gap, categoryId: null, classifiedBy: null }
}

/* ───────────── 照合待ち（MATCH_PENDING）の確認（#818・#859） ───────────── */

const EVIDENCE_LABELS: Record<EvidenceKind, string> = { receipt: "レシート", email: "メール", app: "外部アプリ" }

export interface MatchCandidateDetail extends LedgerCandidateView {
    kind: "EXPENSE" | "INCOME" | "TRANSFER"
    /** 品目の名前（先頭の数件） */
    items: string[]
    itemCount: number
    /** 付いている根拠（レシート・メール・外部アプリ）。無ければ手入力 */
    evidence: string[]
    strength: MatchStrength
    /** 確認済みか（#1507）。照合待ちの候補は家計簿に登録済みの反映待ち */
    review: CandidateReview
    /** 全品目（名前・金額・カテゴリ） */
    lines: CandidateLine[]
    /** 候補全体のカテゴリ。未設定なら null */
    categoryText: string | null
}

/** 候補の口座名。振替は「出金元 → 入金先」 */
function candidateAccountName(row: { kind: string; fromAccount: { name: string } | null; toAccount: { name: string } | null }): string | null {
    if (row.kind === "TRANSFER") return `${row.fromAccount?.name ?? "口座不明"} → ${row.toAccount?.name ?? "口座不明"}`
    return row.fromAccount?.name ?? row.toAccount?.name ?? null
}

export interface MatchReviewView {
    entryId: number
    kind: "EXPENSE" | "INCOME" | "TRANSFER"
    date: string
    amount: number
    place: string | null
    /** カード明細の品名（加盟店名が無いときの手がかり） */
    itemName: string | null
    accountName: string | null
    candidates: MatchCandidateDetail[]
}

async function loadCategoryNodes(userId: string) {
    const rows = await prisma.ledgerCategory.findMany({ where: { userId }, select: { id: true, name: true, parentId: true } })
    return new Map(rows.map((c) => [c.id, c]))
}

async function loadStoreVerdicts(userId: string) {
    const rows = await prisma.cardStorePairVerdict.findMany({
        where: { userId },
        select: { cardStore: true, receiptStore: true, verdict: true, source: true, reason: true },
    })
    return indexVerdicts(rows as StorePairVerdict[])
}

export async function loadMatchReviews(userId: string): Promise<MatchReviewView[]> {
    const held = await prisma.ledgerEntry.findMany({
        where: { userId, status: "MATCH_PENDING" },
        select: { ...HELD_SELECT, fromAccount: { select: { name: true } }, toAccount: { select: { name: true } } },
        orderBy: [{ date: "desc" }, { id: "desc" }],
        take: 100,
    })
    const matches = await findStatementMatches(userId, held.map(toStatement))
    const idsByEntry = new Map(held.map((entry, i) => [entry.id, [...matches[i].exactIds, ...matches[i].nearIds]]))
    const allIds = [...new Set([...idsByEntry.values()].flat())]
    const [rows, receipts, verdicts, categories] = await Promise.all([
        allIds.length
            ? prisma.ledgerEntry.findMany({
                  where: { id: { in: allIds }, userId },
                  select: {
                      ...CANDIDATE_SELECT,
                      kind: true,
                      toAccount: { select: { name: true } },
                      subscriptionId: true,
                      zaimReviewedAt: true,
                      lines: { select: { name: true, amount: true, categoryId: true }, orderBy: [{ order: "asc" }, { id: "asc" }] },
                  },
              }).then((found) => withApproximate(userId, found.map(withMatchAmount)))
            : [],
        allIds.length
            ? prisma.receiptImport.findMany({ where: { userId, ledgerEntryId: { in: allIds } }, select: { ledgerEntryId: true, source: true, storeName: true } })
            : [],
        loadStoreVerdicts(userId),
        loadCategoryNodes(userId),
    ])
    const rowById = new Map(rows.map((r) => [r.id, r]))
    return held.map((entry) => {
        const card = { place: entry.place, name: entry.lines[0]?.name ?? null }
        const candidates = (idsByEntry.get(entry.id) ?? [])
            .map((id) => rowById.get(id))
            .filter((r): r is NonNullable<typeof r> => r != null)
            .map((found): MatchCandidateDetail => {
                // 手入力の取引は明細と同じ金額のものだけが候補になる（分けた支払いなら、その口座の分の金額で比べる。#2077）
                const manual = found.status === "CONFIRMED"
                const row = manual ? { ...found, amount: entry.amount } : found
                const linked = receipts.filter((r) => r.ledgerEntryId === row.id)
                const storeLabel = row.place ?? linked.find((r) => r.storeName)?.storeName ?? null
                const sameStore = storeAgreement(card, storeLabel, verdicts)
                const lines = toCandidateLines(row.lines, categories)
                return {
                    ...toCandidateView(row),
                    accountName: candidateAccountName(row),
                    kind: row.kind as MatchCandidateDetail["kind"],
                    review: candidateReviewOf(true, row.zaimReviewedAt),
                    lines,
                    categoryText: summarizeCandidateCategory(lines),
                    items: row.lines.slice(0, 3).map((l) => l.name),
                    itemCount: row.lines.length,
                    evidence: [...new Set(linked.map((r) => EVIDENCE_LABELS[evidenceKindOf(r.source)]))],
                    strength: matchStrength(entry, row, sameStore),
                }
            })
            // 一致の度合いの高い順（金額 → 日付 → 店名）
            .sort(
                (a, b) =>
                    Number(b.strength.sameAmount) - Number(a.strength.sameAmount) ||
                    a.strength.dayGap - b.strength.dayGap ||
                    Number(b.strength.sameStore) - Number(a.strength.sameStore) ||
                    a.id - b.id
            )
        return {
            entryId: entry.id,
            kind: entry.kind as MatchReviewView["kind"],
            date: entry.date,
            amount: entry.amount,
            place: entry.place,
            itemName: entry.lines[0]?.name ?? null,
            accountName: candidateAccountName(entry),
            candidates,
        }
    })
}

/**
 * 候補の無くなった照合待ちを確定に戻す（別の支払いとして集計に入れる）。候補の取引が確定・取り消し・削除されたり、
 * 「違う」で候補を外し切ったりしたあとに呼ぶ。戻した件数を返す。
 */
export async function releaseOrphanedMatches(userId: string): Promise<number> {
    const held = await prisma.ledgerEntry.findMany({ where: { userId, status: "MATCH_PENDING" }, select: HELD_SELECT })
    const matches = await findStatementMatches(userId, held.map(toStatement))
    const orphaned = held.filter((_, i) => matches[i].exactIds.length + matches[i].nearIds.length === 0).map((entry) => entry.id)
    if (orphaned.length === 0) return 0
    const result = await prisma.ledgerEntry.updateMany({ where: { userId, id: { in: orphaned }, status: "MATCH_PENDING" }, data: { status: "CONFIRMED" } })
    return result.count
}

/** 人が同じ支払いと確かめた組の店舗名を、同じ店として覚える（次から「店名が近い」に数える。#774 の判定に乗る） */
async function rememberSameStore(userId: string, cardLabel: string | null, receiptLabel: string | null): Promise<void> {
    const cardStore = storeKey(cardLabel)
    const receiptStore = storeKey(receiptLabel)
    if (!cardLabel || !receiptLabel || !cardStore || !receiptStore || cardStore === receiptStore) return
    const labels = { cardLabel: cardLabel.slice(0, 191), receiptLabel: receiptLabel.slice(0, 191) }
    // 人が「別の店」と決めた組は上書きしない（店が違っても、同じ金額の支払いを同じとする判断はありうる）
    const existing = await prisma.cardStorePairVerdict.findUnique({ where: { userId_cardStore_receiptStore: { userId, cardStore, receiptStore } } })
    if (existing?.source === "USER") return
    await prisma.cardStorePairVerdict.upsert({
        where: { userId_cardStore_receiptStore: { userId, cardStore, receiptStore } },
        create: { userId, cardStore, receiptStore, verdict: "SAME", source: "USER", reason: null, ...labels },
        update: { verdict: "SAME", source: "USER", reason: null, ...labels },
    })
}

/**
 * 照合待ちを解消する。
 * - candidateId: その反映待ちの取引と同じ支払い。反映待ちの取引をカード明細の値（日付・金額・口座）で確定にし、
 *   カード明細の取引は消して、取り込みの記録とレシート・メールを反映待ちの取引へ付け替える
 *   手入力した確定済みの取引なら `mergeStatementIntoManual`（#2077）
 * - "separate": 別の支払い。カード明細の取引をそのまま確定にする
 */
export async function resolveMatchPending(userId: string, entryId: number, choice: number | "separate"): Promise<void> {
    const statement = await prisma.ledgerEntry.findFirst({
        where: { id: entryId, userId, status: "MATCH_PENDING" },
        include: { lines: { select: { name: true }, orderBy: [{ order: "asc" }, { id: "asc" }], take: 1 } },
    })
    if (!statement) throw new Error("紐付け待ちの取引が見つかりません")
    if (choice === "separate") {
        await prisma.ledgerEntry.update({ where: { id: entryId }, data: { status: "CONFIRMED" } })
        return
    }
    const pending = await prisma.ledgerEntry.findFirst({
        where: { id: choice, userId, status: "PENDING_STATEMENT", kind: "EXPENSE", OR: [{ fromAccountId: null }, { fromAccountId: statement.fromAccountId }] },
        include: { lines: true, payments: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
    })
    if (!pending) return mergeStatementIntoManual(userId, statement, choice)
    // 支払いを分けた反映待ち（#944）は、待っていた口座の分だけをカード明細の金額にし、取引の金額はほかの支払いとの合計にする
    const split =
        pending.payments.length > 0 && statement.fromAccountId != null
            ? applyStatementToPayments(pending.payments, statement.fromAccountId, statement.amount, {
                  later: pending.fromAccountId === null && isLaterSplit(pending),
              })
            : null
    const total = split?.amount ?? statement.amount
    const gap = total - pending.lines.reduce((acc, l) => acc + l.amount, 0)
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [statement.fromAccountId, ...pending.payments.map((p) => p.accountId)])
        // 品目が1つなら、その品目が差額を吸収した金額にする（差額の行は足さない。#1515）
        if (gapPlacement(pending.lines.length, gap) === "absorb") {
            await tx.ledgerLine.update({ where: { id: pending.lines[0].id }, data: { amount: pending.lines[0].amount + gap } })
        }
        if (split) {
            await tx.ledgerPayment.deleteMany({ where: { userId, entryId: pending.id } })
            await tx.ledgerPayment.createMany({
                data: split.payments.map((p, order) => ({ userId, entryId: pending.id, accountId: p.accountId, amount: p.amount, order })),
            })
        }
        const confirmed = confirmPendingWithStatementData(pending, {
            date: statement.date,
            amount: total,
            sourceProvider: statement.sourceProvider ?? PROVIDER,
            sourceFromName: statement.sourceFromName,
            fromAccountId: statement.fromAccountId,
        })
        await tx.ledgerEntry.update({
            where: { id: pending.id },
            data: {
                ...confirmed,
                // カード明細と紐付けた時点で人が確かめたことになるので、確認済みにする（#1494）
                zaimReviewedAt: pending.zaimReviewedAt ?? new Date(),
                // 金額が取り込み元（カードの分）と違うので、次の取り込みで金額・口座を戻さないよう手直し済みにする
                ...(split ? { editedFields: [...new Set([...confirmed.editedFields, "amount" as const, "accounts" as const])] } : {}),
                // レシート・メールの登録で分けた反映待ちなら、外すときにカード明細の金額・口座へ戻せるようにする（#1699）。
                // 手で分けた・分けたあとに直した反映待ちは、付いているレシート・メールを外しても分けたまま残す
                receiptSplitRestore:
                    split && pending.origin === "RECEIPT" && isUntouchedSplit(pending.receiptSplitRestore, pending)
                        ? buildSplitRestore(
                              {
                                  amount: statement.amount,
                                  status: "CONFIRMED",
                                  fromAccountId: statement.fromAccountId,
                                  counterparty: pending.counterparty,
                                  editedFields: readEditedFields(statement.editedFields),
                              },
                              { ...confirmed, amount: total, counterparty: pending.counterparty, payments: split.payments }
                          )
                        : Prisma.DbNull,
                // 反映待ちに付けた定期払いの紐付け（#1330）は、この行を残すのでそのまま残る。消えるカード明細は照合待ち（MATCH_PENDING）で、紐付けを持たない
                place: pending.place ?? statement.place,
                special: pending.special || statement.special,
                excludeFromTotals: pending.excludeFromTotals || statement.excludeFromTotals,
                ...rewardOverrideCarryOver(pending.rewardOverride, statement.rewardOverride, statement.rewardOverrideNote),
                ...(gapPlacement(pending.lines.length, gap) === "line" ? { lines: { create: [amountGapLine(pending.lines.length, gap)] } } : {}),
            },
        })
        await tx.ledgerSourceRecord.updateMany({ where: { userId, entryId: statement.id }, data: { entryId: pending.id } })
        await repointDuplicates(tx, userId, statement.id, pending.id)
        // 付いているレシート・メールは確定した取引へまとめ、口座をカード明細の口座に揃える
        await tx.receiptImport.updateMany({
            where: { userId, ledgerEntryId: { in: [statement.id, pending.id] } },
            data: { ledgerEntryId: pending.id, ledgerAccountId: statement.fromAccountId },
        })
        // カード明細の取引に付けた立て替え（#880）は、残る反映待ちの取引へ移す
        await tx.ledgerAdvance.updateMany({ where: { userId, entryId: statement.id }, data: { entryId: pending.id } })
        // ポイント還元（#1583）も残る反映待ちの取引へ移す
        await movePointEarnings(tx, userId, statement.id, pending.id)
        // カード明細の取引を返金元にしていた返金（#1259）も、残る反映待ちの取引へ移す
        await moveRefundLinks(tx, userId, statement.id, pending.id)
        // 照合待ちのカード明細は支払いを分けられないが、念のため消す（#944）
        await tx.ledgerPayment.deleteMany({ where: { userId, entryId: statement.id } })
        await tx.ledgerLine.deleteMany({ where: { entryId: statement.id } })
        await tx.ledgerEntry.delete({ where: { id: statement.id } })
    })
    await rememberSameStore(userId, statement.place ?? statement.lines[0]?.name ?? null, pending.place).catch((error) =>
        console.error("[ledger-match] 店舗名の組を覚えられませんでした", error)
    )
    // ほかのカード明細がこの反映待ちだけを候補にしていたら、別の支払いとして戻す
    await releaseOrphanedMatches(userId)
}

/**
 * 照合待ちの明細を、手入力した確定済みの取引と1件にまとめる（#2077）。手入力の取引を残し、明細の取引は消す。
 * - 同じ種別: 明細の記録を手入力の取引へ付け替え、日付を明細に揃える（正は明細。#814）。金額は一致している。入力した品目・店名・メモは
 *   手直し扱いにして、次の取り込みで上書きしない
 * - 手入力が振替で、明細がその片側の入出金: 振替はそのまま残し、明細は「取り込まない」扱いにする（反対側の口座の明細とも突き合わせられる）
 */
async function mergeStatementIntoManual(
    userId: string,
    statement: Prisma.LedgerEntryGetPayload<{ include: { lines: { select: { name: true } } } }>,
    manualId: number
): Promise<void> {
    const [manual] = await withMatchedSides(
        userId,
        await withoutSourceRecords(
            userId,
            await prisma.ledgerEntry.findMany({ where: { ...MANUAL_ENTRY_WHERE, userId, id: manualId }, include: { payments: { select: { accountId: true, amount: true } } } })
        )
    )
    const mode = manual && manualFitsStatement(statement, manual) ? manualMergeMode(statement.kind, manual.kind) : null
    if (!manual || !mode) throw new Error("選んだ取引が見つかりません。画面を開き直してください")
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [manual.fromAccountId, manual.toAccountId, ...manual.payments.map((p) => p.accountId)])
        const now = new Date()
        const edited = new Set([...readEditedFields(manual.editedFields), "lines" as const])
        if ((manual.place ?? statement.place) !== statement.place) edited.add("place")
        if ((manual.memo ?? statement.memo) !== statement.memo) edited.add("memo")
        if (manual.excludeFromTotals !== statement.excludeFromTotals) edited.add("excludeFromTotals")
        if (manual.payments.length > 0) edited.add("amount").add("accounts")
        // 画面を開いたあとに直された・別の明細とまとめられた取引には書かない
        const { count } = await tx.ledgerEntry.updateMany({
            where: { ...MANUAL_ENTRY_WHERE, userId, id: manual.id, updatedAt: manual.updatedAt },
            data: {
                zaimReviewedAt: manual.zaimReviewedAt ?? now,
                ...(mode === "same"
                    ? {
                          date: statement.date,
                          place: manual.place ?? statement.place,
                          memo: manual.memo ?? statement.memo,
                          sourceProvider: statement.sourceProvider ?? PROVIDER,
                          sourceFromName: statement.sourceFromName,
                          sourceToName: statement.sourceToName,
                          editedFields: [...edited],
                      }
                    : {}),
            },
        })
        if (count !== 1) throw new Error("選んだ取引が別の操作で変わりました。画面を開き直してください")
        if (mode === "same") {
            await tx.ledgerSourceRecord.updateMany({ where: { userId, entryId: statement.id }, data: { entryId: manual.id } })
            await repointDuplicates(tx, userId, statement.id, manual.id)
            await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: statement.id }, data: { ledgerEntryId: manual.id } })
            await tx.ledgerAdvance.updateMany({ where: { userId, entryId: statement.id }, data: { entryId: manual.id } })
            await movePointEarnings(tx, userId, statement.id, manual.id)
            await moveRefundLinks(tx, userId, statement.id, manual.id)
        } else {
            await tx.ledgerSourceRecord.updateMany({
                where: { userId, entryId: statement.id },
                // 同じ側の別の明細が、この振替をもう候補にしないように、まとめた相手と向きを控える（`withMatchedSides`）
                data: { entryId: null, ignoredAt: now, state: "DISMISSED", pendingFields: { sideOfEntryId: manual.id, side: statement.kind } },
            })
            await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: statement.id }, data: { ledgerEntryId: null, ledgerAccountId: null } })
            await tx.ledgerAdvance.deleteMany({ where: { userId, entryId: statement.id } })
            await tx.ledgerPointEarning.deleteMany({ where: { userId, entryId: statement.id } })
            await clearRefundLinks(tx, userId, [statement.id])
        }
        await tx.ledgerPayment.deleteMany({ where: { userId, entryId: statement.id } })
        await tx.ledgerLine.deleteMany({ where: { entryId: statement.id } })
        await tx.ledgerEntry.delete({ where: { id: statement.id } })
    })
    if (statement.kind === "EXPENSE" && manual.kind === "EXPENSE") {
        await rememberSameStore(userId, statement.place ?? statement.lines[0]?.name ?? null, manual.place).catch((error) =>
            console.error("[ledger-match] 店舗名の組を覚えられませんでした", error)
        )
    }
    await releaseOrphanedMatches(userId)
}

/** 照合待ちのカード明細の候補から、人が「違う」と言った取引を外す。候補が尽きたら別の支払いとして確定に戻す */
export async function rejectMatchCandidate(userId: string, entryId: number, candidateId: number): Promise<void> {
    const statement = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId, status: "MATCH_PENDING" }, select: { matchRejectedIds: true } })
    if (!statement) throw new Error("紐付け待ちの取引が見つかりません")
    const rejected = [...new Set([...readRejectedIds(statement.matchRejectedIds), candidateId])]
    await prisma.ledgerEntry.update({ where: { id: entryId }, data: { matchRejectedIds: rejected } })
    await releaseOrphanedMatches(userId)
}

/**
 * まとめて確定する。今の照合待ちを読み直し、まとめて確定してよい組（`bulkConfirmablePairs`）に含まれるものだけを確定する
 * （画面を開いてから状況が変わった組は飛ばす）。確定した件数を返す。
 */
export async function resolveMatchPendingBulk(userId: string, pairs: readonly { entryId: number; candidateId: number }[]): Promise<number> {
    const allowed = new Set(bulkConfirmablePairs(await loadMatchReviews(userId)).map((p) => `${p.entryId}:${p.candidateId}`))
    let done = 0
    for (const pair of pairs) {
        if (!allowed.has(`${pair.entryId}:${pair.candidateId}`)) continue
        await resolveMatchPending(userId, pair.entryId, pair.candidateId)
        done += 1
    }
    if (done === 0) throw new Error("まとめて確定できる組がありませんでした。画面を開き直してください")
    return done
}

/* ───────────── カード明細が届かない口座未定の反映待ち（#859） ───────────── */

export interface UnmatchedPendingView {
    entryId: number
    date: string
    amount: number
    place: string | null
    items: string[]
    evidence: string[]
}

/** 口座未定のまま `UNMATCHED_PENDING_DAYS` 日たってもカード明細と結び付かない反映待ち */
export async function loadUnmatchedPendings(userId: string, today = getCalendarDayKey(new Date())): Promise<UnmatchedPendingView[]> {
    const rows = await prisma.ledgerEntry.findMany({
        where: { userId, kind: "EXPENSE", status: "PENDING_STATEMENT", fromAccountId: null, date: { lte: addDays(today, -UNMATCHED_PENDING_DAYS) } },
        include: { lines: { select: { name: true }, orderBy: [{ order: "asc" }, { id: "asc" }], take: 3 } },
        orderBy: [{ date: "asc" }, { id: "asc" }],
        take: 100,
    })
    const receipts = rows.length
        ? await prisma.receiptImport.findMany({ where: { userId, ledgerEntryId: { in: rows.map((r) => r.id) } }, select: { ledgerEntryId: true, source: true } })
        : []
    return rows.map((row) => ({
        entryId: row.id,
        date: row.date,
        amount: row.amount,
        place: row.place,
        items: row.lines.map((l) => l.name),
        evidence: [...new Set(receipts.filter((r) => r.ledgerEntryId === row.id).map((r) => EVIDENCE_LABELS[evidenceKindOf(r.source)]))],
    }))
}

export type UnassignedSettlement = { account: number } | "cash" | "cancel"

/**
 * 口座未定の反映待ちを片付ける。
 * - `{ account }`: その口座で払った。確定にする
 * - "cash": 現金で払った。現金の口座（表示中の先頭）で確定にする
 * - "cancel": 取り消す。取引を消し、付いていたレシート・メールは家計簿から外す（レシートそのものは残る）
 */
export async function settleUnassignedPending(userId: string, entryId: number, choice: UnassignedSettlement): Promise<void> {
    const entry = await prisma.ledgerEntry.findFirst({
        where: { id: entryId, userId, kind: "EXPENSE", status: "PENDING_STATEMENT", fromAccountId: null },
        select: { id: true },
    })
    if (!entry) throw new Error("口座未定の取引が見つかりません")
    if (choice === "cancel") {
        const adjustments = await loadRemovedPointBaseAdjustments(prisma, userId, [entry.id])
        await prisma.$transaction([
            ...(adjustments.length > 0 ? [prisma.ledgerEntry.createMany({ data: adjustments })] : []),
            prisma.receiptImport.updateMany({ where: { userId, ledgerEntryId: entry.id }, data: { ledgerEntryId: null, ledgerAccountId: null } }),
            prisma.ledgerSourceRecord.updateMany({ where: { userId, entryId: entry.id }, data: { entryId: null } }),
            prisma.ledgerLine.deleteMany({ where: { entryId: entry.id } }),
            prisma.ledgerAdvance.deleteMany({ where: { entryId: entry.id, userId } }),
            prisma.ledgerPointEarning.deleteMany({ where: { entryId: entry.id, userId } }),
            prisma.ledgerPayment.deleteMany({ where: { entryId: entry.id, userId } }),
            prisma.ledgerEntry.delete({ where: { id: entry.id } }),
        ])
        await releaseOrphanedMatches(userId)
        return
    }
    const account =
        choice === "cash"
            ? await prisma.ledgerAccount.findFirst({ where: { userId, kind: "CASH", hidden: false }, orderBy: [{ order: "asc" }, { id: "asc" }], select: { id: true } })
            : await prisma.ledgerAccount.findFirst({ where: { userId, id: choice.account }, select: { id: true } })
    if (!account) throw new Error(choice === "cash" ? "現金の口座がありません。口座タブで種類「現金」の口座を作ってください" : "口座が見つかりません")
    await prisma.$transaction(async (tx) => {
        // 「あとで決める」残りを持つ部分支払い（#944）は、支払いの合計が取引の金額に届かない。出金元だけを変えても
        // 残高は支払いの合計でしか動かないため、残額を選んだ口座の支払いへ足して合計を金額に揃える（#1249）
        const current = await tx.ledgerEntry.findFirst({
            where: { id: entry.id, userId, kind: "EXPENSE", status: "PENDING_STATEMENT", fromAccountId: null },
            select: { amount: true, payments: { select: { accountId: true, amount: true }, orderBy: [{ order: "asc" }, { id: "asc" }] } },
        })
        if (!current) throw new Error("口座未定の取引が見つかりません（別の操作で変わった可能性があります）。開き直してください")
        const split = isLaterSplit(current)
            ? applyStatementToPayments(current.payments, account.id, current.amount - sumPayments(current.payments), { later: true })
            : null
        await lockAccountsForWrite(tx, userId, [account.id, ...current.payments.map((p) => p.accountId)])
        if (split) {
            await tx.ledgerPayment.deleteMany({ where: { userId, entryId: entry.id } })
            await tx.ledgerPayment.createMany({
                data: split.payments.map((p, order) => ({ userId, entryId: entry.id, accountId: p.accountId, amount: p.amount, order })),
            })
        }
        const updated = await tx.ledgerEntry.updateMany({
            where: { id: entry.id, userId, kind: "EXPENSE", status: "PENDING_STATEMENT", fromAccountId: null },
            data: { fromAccountId: account.id, status: "CONFIRMED" },
        })
        if (updated.count !== 1) throw new Error("口座未定の取引が別の操作で変わりました。開き直してください")
        await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: entry.id }, data: { ledgerAccountId: account.id } })
    })
    await releaseOrphanedMatches(userId)
}

/* ───────────── レシート画面の一覧（#886） ───────────── */

export interface ReceiptLedgerRow {
    id: number
    source: string
    status: string
    storeName: string | null
    /** YYYY-MM-DD（JST） */
    purchasedDate: string | null
    totalAmount: number | null
    itemNames: string[]
    state: LedgerReceiptState
    /** 未登録のとき、いまは家計簿へ登録できない理由（無ければ null） */
    blocker: string | null
}

export interface ReceiptLedgerOverview {
    rows: ReceiptLedgerRow[]
    /** 家計簿の取り込み開始日。未設定なら null */
    startDate: string | null
    /** 一覧に出せなかった（新しい順の上限を超えた）レシート・メールの件数 */
    hiddenCount: number
}

/** 一覧に出す最大件数 */
const OVERVIEW_LIMIT = 300
/** 自動確定した紐付けの登録対象を読むときの1ページの件数 */
const BULK_PAGE_SIZE = 200

const OVERVIEW_SOURCES = ["PHOTO", "GMAIL", "EXTERNAL_APP", "SMART_RECEIPT", "AMAZON"] as const

function overviewWhere(userId: string): Prisma.ReceiptImportWhereInput {
    return {
        userId,
        setAsideAt: null,
        source: { in: [...OVERVIEW_SOURCES] },
        status: { notIn: ["ANALYZING", "FAILED"] },
        // 旧運用（Zaimへ登録・置き換え）のまま家計簿に付いていない行は、もう使わないので出さない（#1118）
        NOT: { status: { in: [...LEGACY_RECEIPT_STATUSES] }, ledgerEntryId: null },
    }
}

/**
 * 登録の対象を、一覧の上限とは別にidの昇順で全件読む。家計簿に未登録（`ledgerEntryId: null`）の行だけを対象にし、
 * idのカーソルで進めるので、登録できずに未登録のまま残る行があっても同じ行を読み直さない。
 */
async function* iterateBulkTargets(
    userId: string,
    narrow: Prisma.ReceiptImportWhereInput = {}
): AsyncGenerator<{ id: number; purchasedDate: string | null }> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { ledgerSourceStartDate: true } })
    const startDate = user?.ledgerSourceStartDate ?? null
    let cursor = 0
    for (;;) {
        const page = await prisma.receiptImport.findMany({
            where: { AND: [overviewWhere(userId), narrow], ledgerEntryId: null, id: { gt: cursor } },
            include: { items: true },
            orderBy: { id: "asc" },
            take: BULK_PAGE_SIZE,
        })
        if (page.length === 0) return
        cursor = page[page.length - 1].id
        for (const receipt of page) {
            const purchasedDate = receipt.purchasedAt ? getCalendarDayKey(receipt.purchasedAt) : null
            const state = judgeLedgerState(receipt, null, new Set())
            if (isBulkRegisterTarget({ source: receipt.source, purchasedDate }, state, startDate) && registerBlockerForList(receipt) === null) {
                yield { id: receipt.id, purchasedDate }
            }
        }
    }
}

/**
 * 家計簿に未登録のレシート・メールの件数（Issue #1071。取引明細の入口カードに出す）。
 * 一覧（`listReceiptsWithLedgerState`）の「未登録」と同じ対象を、一覧を組み立てずに数える。
 * 旧運用（Zaimへ登録済み）の行は家計簿に付けないので数えない。
 */
export async function countUnregisteredReceipts(userId: string): Promise<number> {
    return prisma.receiptImport.count({
        where: { AND: [overviewWhere(userId), { status: { notIn: [...LEGACY_RECEIPT_STATUSES] } }], ledgerEntryId: null },
    })
}

/** レシート・メール（「使わない」にしたものを除く）と、それぞれの家計簿での状態 */
export async function listReceiptsWithLedgerState(userId: string): Promise<ReceiptLedgerOverview> {
    const [user, receipts, reviews, total] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { ledgerSourceStartDate: true } }),
        prisma.receiptImport.findMany({
            where: overviewWhere(userId),
            include: { items: { orderBy: { order: "asc" } } },
            orderBy: [{ purchasedAt: "desc" }, { id: "desc" }],
            take: OVERVIEW_LIMIT,
        }),
        loadMatchReviews(userId),
        prisma.receiptImport.count({ where: overviewWhere(userId) }),
    ])
    const startDate = user?.ledgerSourceStartDate ?? null
    const matchCandidateIds = new Set(reviews.flatMap((r) => r.candidates.map((c) => c.id)))
    const entryIds = [...new Set(receipts.map((r) => r.ledgerEntryId).filter((id): id is number => id !== null))]
    const entries = entryIds.length
        ? await prisma.ledgerEntry.findMany({
              where: { userId, id: { in: entryIds } },
              select: { id: true, status: true, date: true, amount: true, fromAccount: { select: { name: true } } },
          })
        : []
    const entryById = new Map(entries.map((e) => [e.id, { id: e.id, status: e.status, date: e.date, amount: e.amount, accountName: e.fromAccount?.name ?? null }]))
    const rows = receipts.map((receipt): ReceiptLedgerRow => {
        const state = judgeLedgerState(receipt, receipt.ledgerEntryId !== null ? (entryById.get(receipt.ledgerEntryId) ?? null) : null, matchCandidateIds)
        const purchasedDate = receipt.purchasedAt ? getCalendarDayKey(receipt.purchasedAt) : null
        const blocker = state.kind === "unregistered" ? registerBlockerForList(receipt) : null
        return {
            id: receipt.id,
            source: receipt.source,
            status: receipt.status,
            storeName: receipt.storeName,
            purchasedDate,
            totalAmount: receipt.totalAmount,
            itemNames: receipt.items.slice(0, 3).map((item) => item.rawName),
            state,
            blocker,
        }
    })
    return { rows, startDate, hiddenCount: Math.max(0, total - receipts.length) }
}

function registerBlockerForList(receipt: ReceiptWithItems): string | null {
    const blocker = receiptRegisterBlocker(receipt)
    if (blocker) return blocker
    return receipt.source === "PHOTO" ? "写真のレシートは、詳細画面で支払い口座を選んで登録します" : null
}

export interface BulkRegisterResult {
    created: number
    attached: number
    /** 付け先の候補が複数で止めた件数 */
    choose: number
    /** 作った反映待ちのうち、同じ金額・日付のカード明細を照合待ちに回した件数 */
    heldStatements: number
    failed: Array<{ id: number; error: string }>
}

/**
 * 家計簿に未登録のスマートレシート・Amazon（`importLinkedReceipts`）を、口座未定の反映待ちで家計簿へ登録する（#1005・#1479）。
 * 対象は `isBulkRegisterTarget`・`receiptRegisterBlocker` を満たすもの。今回作った行に限らず、未登録のまま残っている行も拾う。
 * #1479 までは自動確定（`CONFIRMED`）したものだけを登録し、確認待ち（`REVIEW_REQUIRED`）は人が詳細画面で登録していたが、
 * 登録されないまま残り続けたため、確認待ちも登録する。内訳の確認は「Zaimの確認」で行う（新しく作った取引は未確認で並ぶ）。
 * 家計簿から外しても次の取り込みで登録し直すので、使わないものは「使わない」にする。
 */
export async function registerLinkedReceipts(userId: string): Promise<BulkRegisterResult> {
    return registerBulkTargets(
        userId,
        iterateBulkTargets(userId, { source: { in: [...LINKED_RECEIPT_SOURCES] }, status: { in: ["CONFIRMED", "REVIEW_REQUIRED"] } }),
        { leaveUnreviewed: true }
    )
}

async function registerBulkTargets(
    userId: string,
    source: AsyncGenerator<{ id: number; purchasedDate: string | null }>,
    options: { leaveUnreviewed?: boolean } = {}
): Promise<BulkRegisterResult> {
    const targets: Array<{ id: number; purchasedDate: string | null }> = []
    for await (const target of source) targets.push(target)
    targets.sort((a, b) => (a.purchasedDate ?? "").localeCompare(b.purchasedDate ?? "") || a.id - b.id)
    const result: BulkRegisterResult = { created: 0, attached: 0, choose: 0, heldStatements: 0, failed: [] }
    for (const row of targets) {
        try {
            const registered = await registerImportedReceipt(userId, row.id, options)
            if (registered.result === "created") {
                result.created += 1
                result.heldStatements += registered.heldStatements
            } else if (registered.result === "attached") result.attached += 1
            else result.choose += 1
        } catch (error) {
            // 同時に走ったもう一方の登録が先に取った行は、二重に作らず飛ばす（失敗には数えない）
            if (error instanceof Error && error.message === RECEIPT_ALREADY_REGISTERED) continue
            result.failed.push({ id: row.id, error: error instanceof Error ? error.message : "登録に失敗しました" })
        }
    }
    return result
}

/* ───────────── 確定済みのカード明細から、レシート・メールを付ける（#912） ───────────── */

/** 取り込み元の表示名（レシート画面と同じ） */
const RECEIPT_SOURCE_LABELS: Record<string, string> = {
    GMAIL: "Gmail",
    EXTERNAL_APP: "外部アプリ",
    SMART_RECEIPT: "スマートレシート",
    AMAZON: "Amazon",
    PHOTO: "レシート",
}

/**
 * 確定済みのカード明細に付けられそうなもの。家計簿に未登録のレシート・メール（`receipt`）か、反映待ちの取引（`pending`）。
 * `part` は、まとめて引き落とされたカード明細の一部になっていそうな反映待ちの取引（#1522。金額がカード明細より小さい）
 */
export interface StatementCandidateView {
    type: "receipt" | "pending" | "part"
    id: number
    date: string
    amount: number
    place: string | null
    /** 取り込み元・付いている根拠（Gmail・レシートなど）。手入力の反映待ちなら空 */
    sources: string[]
    /** 反映待ちのときの支払った口座。口座未定なら null */
    accountName: string | null
    items: string[]
    itemCount: number
    strength: MatchStrength
    /** 未登録のレシートで、いまは付けられない理由（内訳が揃っていないなど）。付けられるなら null */
    blocker: string | null
    /** 確認済みか（#1507）。未登録のレシート・メールは「未登録」 */
    review: CandidateReview
    /** 全品目（名前・金額・カテゴリ）。レシートのカテゴリは登録したときに付くもの */
    lines: CandidateLine[]
    /** 候補全体のカテゴリ。未設定なら null */
    categoryText: string | null
}

export interface StatementCandidatesView {
    entryId: number
    date: string
    amount: number
    place: string | null
    itemName: string | null
    accountName: string | null
    candidates: StatementCandidateView[]
}

/** 候補を探す対象のカード明細（確定済み・明細が届く口座の支出・レシートがまだ付いていない） */
const STATEMENT_WHERE = {
    kind: "EXPENSE",
    status: "CONFIRMED",
    fromAccount: { is: { hasStatementFeed: true } },
} satisfies Prisma.LedgerEntryWhereInput

type StatementRow = {
    id: number
    date: string
    amount: number
    fromAccountId: number | null
    place: string | null
    matchRejectedIds: Prisma.JsonValue
    rejectedReceiptIds: Prisma.JsonValue
    lines: { name: string; amount: number }[]
    payments: { id: number }[]
    editedFields: Prisma.JsonValue
}

/** `YYYY-MM-DD`（JST）の範囲を、`purchasedAt` を引く日時の範囲にする（前後1日広めに取り、日付で絞り直す） */
function purchasedRange(start: string, end: string) {
    return { gte: new Date(`${addDays(start, -1)}T00:00:00+09:00`), lte: new Date(`${addDays(end, 1)}T23:59:59+09:00`) }
}

/** 日付の範囲にある、家計簿に未登録のレシート・メール（使わないにしたもの・旧運用・解析が終わっていないものを除く） */
async function loadUnregisteredReceipts(userId: string, start: string, end: string) {
    const rows = await prisma.receiptImport.findMany({
        where: {
            userId,
            ledgerEntryId: null,
            setAsideAt: null,
            totalAmount: { not: null },
            status: { notIn: [...LEGACY_RECEIPT_STATUSES, "ANALYZING", "FAILED"] },
            purchasedAt: purchasedRange(start, end),
        },
        include: { items: true },
    })
    return rows
        .map((r) => ({
            receipt: r,
            id: r.id,
            amount: receiptPaidAmount(r.totalAmount as number, r.pointPaymentAmount),
            date: getCalendarDayKey(r.purchasedAt as Date),
            approximate: isApproximateReceipt(r),
        }))
        // 全額をポイント・クーポンで払ったレシート（支払0円。#1693）はカード明細に出てこないので、候補にしない
        .filter((r) => r.date >= start && r.date <= end && r.amount > 0)
}

/** 日付の範囲にある反映待ちの取引（口座未定を含む） */
async function loadPendingEntries(userId: string, start: string, end: string) {
    return prisma.ledgerEntry.findMany({
        where: { userId, kind: "EXPENSE", status: "PENDING_STATEMENT", date: { gte: start, lte: end } },
        select: {
            ...CANDIDATE_SELECT,
            counterparty: true,
            subscriptionId: true,
            zaimReviewedAt: true,
            lines: { select: { name: true, amount: true, categoryId: true }, orderBy: [{ order: "asc" }, { id: "asc" }] },
        },
    }).then((rows) => withApproximate(userId, rows.map(withMatchAmount)))
}

type UnregisteredReceipt = Awaited<ReturnType<typeof loadUnregisteredReceipts>>[number]
type PendingEntry = Awaited<ReturnType<typeof loadPendingEntries>>[number]

/** 1件のカード明細について、候補を一致の度合いの高い順に並べる */
function pickCandidates(
    statement: StatementRow,
    receipts: readonly UnregisteredReceipt[],
    pendings: readonly PendingEntry[],
    wide: boolean,
    sameStore: (place: string | null) => boolean,
    // レシート・メールがすでに付いたカード明細は、丸ごと付ける候補を出さず、一部だけ探す（#1530）
    partsOnly = false,
    // 反映待ちに付いた根拠の種類。請求のあとに届いたカード明細（#1690）の判定に使う
    pendingKinds: ReadonlyMap<number, Set<EvidenceKind>> = new Map()
): { receipts: UnregisteredReceipt[]; pendings: PendingEntry[]; parts: PendingEntry[] } {
    const accountId = statement.fromAccountId as number
    const rejectedPendings = new Set(readRejectedIds(statement.matchRejectedIds))
    const fitting = pendings.filter((p) => pendingFitsStatement(accountId, p))
    // 請求メールより後に届いたカード明細（#1690）と、カード明細より後に届いたメール（#1738）。
    // 日付の手がかりが弱いので、金額が同じ・店名が近いものだけ
    const lagged = (evidence: { amount: number; date: string; kind: EvidenceKind | null }, place: string | null) => {
        const same = sameStore(place)
        return isBillingLagMatch(statement, evidence, same) || isLateNoticeMatch(statement, evidence, same)
    }
    const pendingLag = (p: PendingEntry) => lagged({ ...p, kind: billingLagKindOf(pendingKinds.get(p.id)) }, p.place)
    const receiptLag = (r: UnregisteredReceipt) => lagged({ ...r, kind: evidenceKindOf(r.receipt.source) }, r.receipt.storeName)
    // 一部を切り出したカード明細（金額を手直し済み）は、残りの支払いのメールが前後3日より離れていることが多い（まとめて請求されるまでの日数）。
    // 同じ金額のものは既定でも前後7日まで探す（#1522）
    const amountEdited = readEditedFields(statement.editedFields).includes("amount")
    const whole = partsOnly ? [] : uniqueById([
        ...statementReceiptCandidates(statement, fitting, { wide, rejected: rejectedPendings, billingLag: pendingLag }),
        ...(amountEdited && !wide
            ? statementReceiptCandidates(statement, fitting, { wide: true, rejected: rejectedPendings }).filter((p) => p.amount === statement.amount)
            : []),
    ])
    const wholeIds = new Set(whole.map((p) => p.id))
    // まとめて引き落としの一部（#1522）。支払いを分けた取引（#944）・分けたカード明細は、どの口座の分を切り出すか決められないので出さない
    const parts =
        statement.payments.length > 0
            ? []
            : statementPartCandidates(
                  { amount: statement.amount, date: statement.date, lineAmounts: statement.lines.map((l) => l.amount) },
                  fitting.filter((p) => p.payments.length === 0 && !wholeIds.has(p.id)),
                  { wide, rejected: rejectedPendings, sameStore: (p) => sameStore(p.place) }
              )
    return {
        receipts: partsOnly
            ? []
            : statementReceiptCandidates(statement, receipts, {
                  wide,
                  rejected: new Set(readRejectedIds(statement.rejectedReceiptIds)),
                  billingLag: receiptLag,
              }),
        pendings: whole,
        parts,
    }
}

/** 根拠（レシート・メール）の付いている取引の id。候補を探すカード明細から外す */
async function entriesWithReceipts(userId: string, entryIds: number[]): Promise<Set<number>> {
    return new Set((await linkedKinds(userId, entryIds)).keys())
}

const STATEMENT_SELECT = {
    id: true,
    date: true,
    amount: true,
    fromAccountId: true,
    place: true,
    matchRejectedIds: true,
    rejectedReceiptIds: true,
    fromAccount: { select: { name: true } },
    lines: { select: { name: true, amount: true }, orderBy: [{ order: "asc" }, { id: "asc" }] },
    payments: { select: { id: true } },
    editedFields: true,
} satisfies Prisma.LedgerEntrySelect

type StatementWithName = Prisma.LedgerEntryGetPayload<{ select: typeof STATEMENT_SELECT }>

/** 複数のカード明細について、既定の条件で候補を探す（明細一覧のバッジ・確認待ちのカード） */
async function findCandidatesFor(userId: string, statements: readonly StatementWithName[], wide: boolean) {
    if (statements.length === 0) return new Map<number, ReturnType<typeof pickCandidates>>()
    const days = wide ? WIDE_DATE_TOLERANCE_DAYS : EMAIL_DATE_TOLERANCE_DAYS
    const dates = statements.map((s) => s.date).sort()
    // 請求のあとに届いたカード明細（#1690）を探すため、前は `BILLING_LAG_DAYS` 日まで読む。カード明細のあとに届いたメール（#1738）を
    // 探すため、後ろは `LATE_NOTICE_DAYS` 日まで読む（日付は候補ごとに絞り直す）
    const start = addDays(dates[0], -Math.max(days, BILLING_LAG_DAYS))
    const end = addDays(dates[dates.length - 1], Math.max(days, LATE_NOTICE_DAYS))
    // まとめて引き落としの一部（#1522）は既定でも前後7日を探すので、反映待ちは広い範囲で読む（日付は候補ごとに絞り直す）
    const [withReceipts, receipts, pendings, verdicts] = await Promise.all([
        entriesWithReceipts(userId, statements.map((s) => s.id)),
        loadUnregisteredReceipts(userId, start, end),
        loadPendingEntries(userId, start, addDays(dates[dates.length - 1], Math.max(WIDE_DATE_TOLERANCE_DAYS, LATE_NOTICE_DAYS))),
        loadStoreVerdicts(userId),
    ])
    const pendingKinds = await linkedKinds(userId, pendings.map((p) => p.id))
    const result = new Map<number, ReturnType<typeof pickCandidates>>()
    for (const statement of statements) {
        const card = { place: statement.place, name: statement.lines[0]?.name ?? null }
        const picked = pickCandidates(
            statement,
            receipts,
            pendings,
            wide,
            (place) => judgeStoreMatch(card, place, verdicts).status === "same",
            withReceipts.has(statement.id),
            pendingKinds
        )
        if (picked.receipts.length + picked.pendings.length + picked.parts.length > 0) result.set(statement.id, picked)
    }
    return result
}

function toStatementCandidatesView(
    statement: StatementWithName,
    picked: ReturnType<typeof pickCandidates>,
    evidence: Map<number, Set<EvidenceKind>>,
    verdicts: ReturnType<typeof indexVerdicts>,
    categories: ReadonlyMap<number, { id: number; name: string; parentId: number | null }>
): StatementCandidatesView {
    const card = { place: statement.place, name: statement.lines[0]?.name ?? null }
    const strength = (row: { amount: number; date: string; approximate?: boolean }, label: string | null) =>
        matchStrength(statement, row, storeAgreement(card, label, verdicts))
    const candidates: StatementCandidateView[] = [
        ...picked.receipts.map(({ receipt, id, amount, date, approximate }): StatementCandidateView => {
            const items = [...receipt.items].sort((a, b) => a.order - b.order)
            const lines = toCandidateLines(items.map((i) => ({ name: i.rawName, amount: i.amount, categoryId: i.ledgerCategoryId })), categories)
            return {
                type: "receipt",
                id,
                date,
                amount,
                place: receipt.storeName,
                sources: [RECEIPT_SOURCE_LABELS[receipt.source] ?? receipt.source],
                accountName: null,
                items: items.slice(0, 3).map((i) => i.rawName),
                itemCount: items.length,
                strength: strength({ amount, date, approximate }, receipt.storeName),
                blocker: receiptRegisterBlocker(receipt),
                review: candidateReviewOf(false, null),
                lines,
                categoryText: summarizeCandidateCategory(lines),
            }
        }),
        ...[...picked.pendings.map((p) => ({ p, part: false })), ...picked.parts.map((p) => ({ p, part: true }))].map(({ p, part }): StatementCandidateView => {
            const lines = toCandidateLines(p.lines, categories)
            return {
                type: part ? "part" : "pending",
                id: p.id,
                date: p.date,
                amount: p.amount,
                place: p.place,
                sources: [...(evidence.get(p.id) ?? [])].map((k) => EVIDENCE_LABELS[k]),
                accountName: p.fromAccount?.name ?? null,
                items: p.lines.slice(0, 3).map((l) => l.name),
                itemCount: p.lines.length,
                strength: part ? { ...strength(p, p.place), part: { remainder: statement.amount - p.amount } } : strength(p, p.place),
                blocker: null,
                review: candidateReviewOf(true, p.zaimReviewedAt),
                lines,
                categoryText: summarizeCandidateCategory(lines),
            }
        }),
    ].sort(
        (a, b) =>
            Number(b.strength.sameAmount) - Number(a.strength.sameAmount) ||
            a.strength.dayGap - b.strength.dayGap ||
            Number(b.strength.sameStore) - Number(a.strength.sameStore) ||
            a.id - b.id
    )
    return {
        entryId: statement.id,
        date: statement.date,
        amount: statement.amount,
        place: statement.place,
        itemName: statement.lines[0]?.name ?? null,
        accountName: statement.fromAccount?.name ?? null,
        candidates,
    }
}

async function buildViews(userId: string, statements: readonly StatementWithName[], wide: boolean): Promise<StatementCandidatesView[]> {
    const found = await findCandidatesFor(userId, statements, wide)
    const pendingIds = [...found.values()].flatMap((p) => [...p.pendings, ...p.parts].map((x) => x.id))
    const [evidence, verdicts, categories] = await Promise.all([linkedKinds(userId, pendingIds), loadStoreVerdicts(userId), loadCategoryNodes(userId)])
    return statements.filter((s) => found.has(s.id)).map((s) => toStatementCandidatesView(s, found.get(s.id)!, evidence, verdicts, categories))
}

/**
 * 1件のカード明細の候補（取引の画面の「レシート・メールを付ける」）。対象外のカード明細（確定済みでない・明細の届かない口座）なら null。
 * レシート・メールがもう付いていても、まとめて引き落としの一部の候補だけは探す（#1530）。`wide` は「条件を広げて探す」。
 */
export async function loadStatementCandidates(userId: string, entryId: number, wide: boolean): Promise<StatementCandidatesView | null> {
    const statement = await prisma.ledgerEntry.findFirst({ where: { id: entryId, userId, ...STATEMENT_WHERE }, select: STATEMENT_SELECT })
    if (!statement) return null
    const [view] = await buildViews(userId, [statement], wide)
    return (
        view ?? {
            entryId: statement.id,
            date: statement.date,
            amount: statement.amount,
            place: statement.place,
            itemName: statement.lines[0]?.name ?? null,
            accountName: statement.fromAccount?.name ?? null,
            candidates: [],
        }
    )
}

/** 反映待ちの取引から見た、付けられるカード明細1件（#1738）。`ref` を `attachToStatementAction(statement.entryId, ref)` へ渡す */
export interface PendingStatementCandidateView {
    statement: Omit<StatementCandidatesView, "candidates">
    /** カード明細から見たこの反映待ち。`type` が `part` なら、まとめて引き落としの一部として付ける（#1522） */
    candidate: StatementCandidateView
}

/**
 * 反映待ちの取引の画面の「この支払いに紐付ける」に出すカード明細（#1738）。カード明細側の候補（`pickCandidates`）と同じ判定を通し、
 * その候補にこの反映待ちが入っているカード明細だけを返す（付けるときの `requireCandidate` と食い違わない）。
 * 対象外の取引（反映待ちの支出でない）なら null。
 */
export async function loadPendingStatementCandidates(userId: string, entryId: number, wide: boolean): Promise<PendingStatementCandidateView[] | null> {
    const pending = await prisma.ledgerEntry.findFirst({
        where: { id: entryId, userId, kind: "EXPENSE", status: "PENDING_STATEMENT" },
        select: { date: true, counterparty: true },
    })
    if (!pending) return null
    // 後払い（口座未定でも相手がいる。#880）はどのカード明細にも付かない（`pendingFitsStatement`）
    if (pending.counterparty) return []
    // カード明細から見て候補になりうる範囲。前はメールより前の明細（#1738）、後ろは請求のあとに届く明細（#1690）
    const statements = await prisma.ledgerEntry.findMany({
        where: {
            userId,
            ...STATEMENT_WHERE,
            date: {
                gte: addDays(pending.date, -Math.max(WIDE_DATE_TOLERANCE_DAYS, LATE_NOTICE_DAYS)),
                lte: addDays(pending.date, Math.max(WIDE_DATE_TOLERANCE_DAYS, BILLING_LAG_DAYS)),
            },
        },
        select: STATEMENT_SELECT,
    })
    const views = await buildViews(userId, statements, wide)
    return views
        .flatMap(({ candidates, ...statement }) => {
            const candidate = candidates.find((c) => (c.type === "pending" || c.type === "part") && c.id === entryId)
            return candidate ? [{ statement, candidate }] : []
        })
        .sort(
            (a, b) =>
                Number(b.candidate.strength.sameAmount) - Number(a.candidate.strength.sameAmount) ||
                a.candidate.strength.dayGap - b.candidate.strength.dayGap ||
                a.statement.entryId - b.statement.entryId
        )
}

/** 確認待ちのカードに出す範囲（日）。古いカード明細まで遡ると、関係の無い候補ばかりになる */
export const STATEMENT_SUGGESTION_DAYS = 90
const STATEMENT_SUGGESTION_LIMIT = 50

/** 確認待ちの「レシートを付けられそうなカード明細」。既定の条件で候補のあるものを新しい順に */
export async function loadStatementSuggestions(userId: string, today = getCalendarDayKey(new Date())): Promise<StatementCandidatesView[]> {
    const statements = await prisma.ledgerEntry.findMany({
        where: { userId, ...STATEMENT_WHERE, date: { gte: addDays(today, -STATEMENT_SUGGESTION_DAYS), lte: today } },
        select: STATEMENT_SELECT,
        orderBy: [{ date: "desc" }, { id: "desc" }],
    })
    return (await buildViews(userId, statements, false)).slice(0, STATEMENT_SUGGESTION_LIMIT)
}

/** 明細一覧のバッジ。表示中の取引のうち、既定の条件で候補のあるカード明細ごとの件数 */
export async function countStatementCandidates(userId: string, entryIds: readonly number[]): Promise<Map<number, number>> {
    if (entryIds.length === 0) return new Map()
    const statements = await prisma.ledgerEntry.findMany({ where: { userId, id: { in: [...entryIds] }, ...STATEMENT_WHERE }, select: STATEMENT_SELECT })
    const found = await findCandidatesFor(userId, statements, false)
    return new Map([...found].map(([id, p]) => [id, p.receipts.length + p.pendings.length + p.parts.length]))
}

/**
 * 2件の取引を1件にまとめるとき、消える側に付いていた定期払いの紐付けを残る側へ引き継ぐ（Issue #1330）。
 * 反映待ちの取引にも定期払いを紐付けられるため、まとめた拍子に紐付けが消えないようにする。
 * 残る側にすでに紐付けがあれば、そちらを残す（人が確定済みの取引に付けた紐付けを上書きしない）。
 */
export function inheritSubscriptionLink(kept: { subscriptionId: number | null }, removed: { subscriptionId: number | null }): { subscriptionId?: number } {
    return kept.subscriptionId == null && removed.subscriptionId != null ? { subscriptionId: removed.subscriptionId } : {}
}

/**
 * 取引をまとめるとき、残す側にカード特典の上書き（#1532）が無ければ、消す側のものを引き継ぐ。
 * 両方にあれば残す側を優先する。引き継ぐものが無ければ何も書かない
 */
export function rewardOverrideCarryOver(
    keep: boolean | null | undefined,
    other: boolean | null | undefined,
    otherNote?: string | null
): { rewardOverride?: boolean; rewardOverrideNote?: string } {
    if (keep != null || other == null) return {}
    return otherNote ? { rewardOverride: other, rewardOverrideNote: otherNote } : { rewardOverride: other }
}

/**
 * 反映待ちの取引を、確定済みのカード明細へまとめるときの中身（#912）。カード明細の取引は残し（集計・取り込みの記録を動かさない）、
 * 品目・メモ・印を反映待ちから移す。照合待ちの解消（`resolveMatchPending`）とは残す取引が逆なので、別に組み立てる。
 * - 品目は反映待ちの内容（レシートが品目の正。#814）。合計がカード明細の金額と違えば差額の行を足す
 * - 金額・日付・口座・店名はカード明細のまま。メモは、カード明細に無いときだけ反映待ちのものを使う
 * - 取り込んだ取引なので、次の取り込みで戻されないよう手直し済みの項目（`editedFields`）に品目（とメモ）を足す
 */
export function absorbPendingIntoStatement(
    statement: { amount: number; memo: string | null; special: boolean; excludeFromTotals: boolean; editedFields: unknown; sourceProvider: string | null; rewardOverride?: boolean | null; rewardOverrideNote?: string | null },
    pending: {
        memo: string | null
        special: boolean
        excludeFromTotals: boolean
        /** カード特典の手動の上書き（#1532）。カード明細側に無ければ引き継ぐ */
        rewardOverride?: boolean | null
        rewardOverrideNote?: string | null
        lines: readonly {
            name: string
            amount: number
            quantity: number
            categoryId: number | null
            sourceCategoryName: string | null
            sourceGenreName: string | null
            classifiedBy: LedgerClassificationSource | null
            suggestedCategoryId: number | null
            /** アプリ外のポイント・クーポンの行（#1692）。読み出し側が選んでいなければ普通の品目として移す */
            pointPayment?: boolean
        }[]
    }
) {
    const lines: Prisma.LedgerLineUncheckedCreateWithoutEntryInput[] = pending.lines.map((l, order) => ({
        order,
        name: l.name,
        amount: l.amount,
        quantity: l.quantity,
        sourceCategoryName: l.sourceCategoryName,
        sourceGenreName: l.sourceGenreName,
        classifiedBy: l.classifiedBy,
        categoryId: l.categoryId,
        suggestedCategoryId: l.suggestedCategoryId,
        pointPayment: l.pointPayment === true,
    }))
    const gap = statement.amount - pending.lines.reduce((acc, l) => acc + l.amount, 0)
    const placement = gapPlacement(lines.length, gap)
    if (placement === "absorb") lines[0] = { ...lines[0], amount: statement.amount }
    else if (placement === "line") lines.push(amountGapLine(lines.length, gap))
    const takeMemo = !statement.memo && !!pending.memo
    const edited = [...new Set([...readEditedFields(statement.editedFields), "lines" as const, ...(takeMemo ? ["memo" as const] : [])])]
    return {
        lines,
        data: {
            ...(takeMemo ? { memo: pending.memo } : {}),
            special: statement.special || pending.special,
            excludeFromTotals: statement.excludeFromTotals || pending.excludeFromTotals,
            ...rewardOverrideCarryOver(statement.rewardOverride, pending.rewardOverride, pending.rewardOverrideNote),
            ...(statement.sourceProvider ? { editedFields: edited } : {}),
        },
    }
}

export type StatementCandidateRef = { type: "receipt" | "pending" | "part"; id: number }

/** 候補として出せるものか（画面を開いてから状況が変わったものは付けない）。広げた条件で読み直して確かめる */
async function requireCandidate(userId: string, entryId: number, ref: StatementCandidateRef) {
    const view = await loadStatementCandidates(userId, entryId, true)
    if (!view) throw new Error("レシート・メールを付けられるカード明細ではありません（すでに付いているか、確定していません）")
    const candidate = view.candidates.find((c) => c.type === ref.type && c.id === ref.id)
    if (!candidate) throw new Error("選んだものは、このカード明細の候補ではなくなりました。開き直してください")
    if (candidate.blocker) throw new Error(candidate.blocker)
    return view
}

/**
 * 確定済みのカード明細に、レシート・メール（未登録）か反映待ちの取引を付ける（#912）。カード明細の金額・日付・口座・集計は変えない。
 * - 未登録のレシート・メール: 既存の取引への紐付け（`attachReceiptToEntry`）と同じ。品目がレシートの内容になる
 * - 反映待ちの取引: 品目・レシート・立て替えをカード明細へ移し、反映待ちの取引を消す（`absorbPendingIntoStatement`）
 * 人が同じ支払いと確かめた組として、店舗名の組を覚える。
 */
export async function attachToStatement(userId: string, entryId: number, ref: StatementCandidateRef, options: AttachOptions = {}): Promise<void> {
    const view = await requireCandidate(userId, entryId, ref)
    if (ref.type === "part") return attachPartToStatement(userId, entryId, ref.id)
    const statement = await prisma.ledgerEntry.findFirstOrThrow({ where: { id: entryId, userId }, include: { lines: { select: { name: true }, take: 1 } } })
    const cardLabel = statement.place ?? statement.lines[0]?.name ?? null
    if (ref.type === "receipt") {
        const receipt = await prisma.receiptImport.findFirstOrThrow({ where: { id: ref.id, userId }, include: { items: true } })
        await attachReceiptToEntry(userId, receipt, evidenceKindOf(receipt.source), entryId, null, options)
        // カード明細へレシートを付けたので、確認済みにする（#1494）
        await prisma.ledgerEntry.updateMany({ where: { id: entryId, userId, zaimReviewedAt: null }, data: { zaimReviewedAt: new Date() } })
        await rememberSameStore(userId, cardLabel, receipt.storeName).catch((error) => console.error("[ledger-match] 店舗名の組を覚えられませんでした", error))
        return
    }
    // カード明細と反映待ちの行を同じトランザクションで先にロックし、読み直してから移す（#924）。
    // 事前の読み込みだけで移すと、別タブ・別端末で同じカード明細へ別の候補を付けた処理が先に移した品目を、
    // 古い品目で作り直して消してしまう。ロックの順は id の昇順にそろえ、デッドロックを避ける。
    const pending = await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [statement.fromAccountId])
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id IN (${Prisma.join([entryId, ref.id])}) ORDER BY id FOR UPDATE`
        const current = await tx.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...STATEMENT_WHERE },
            include: { lines: { select: { name: true }, take: 1 } },
        })
        if (!current) throw new Error("レシート・メールを付けられるカード明細ではありません（すでに付いているか、確定していません）")
        // 候補を確かめてからここまでの間に、別の操作（別の候補を付ける・編集など）でカード明細が変わっていたら、その内容を消さずに止める
        if (current.updatedAt.getTime() !== statement.updatedAt.getTime()) throw new Error("このカード明細は、開いたあとに別の操作で変わりました。開き直してください")
        if ((await tx.receiptImport.count({ where: { userId, ledgerEntryId: entryId } })) > 0) throw new Error("このカード明細には、すでにレシート・メールが付いています。開き直してください")
        const pending = await tx.ledgerEntry.findFirst({
            where: { id: ref.id, userId, kind: "EXPENSE", status: "PENDING_STATEMENT", OR: [{ fromAccountId: null }, { fromAccountId: current.fromAccountId }] },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] }, payments: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
        })
        if (!pending) throw new Error("選んだ反映待ちの取引が見つかりません（別の操作で付けられた可能性があります）。開き直してください")
        // 支払いを分けた反映待ち（#944）は、カード明細の口座の分をカード明細の金額にし、ほかの支払いと一緒にカード明細へ移す。
        // カード明細側に支払いがあれば（すでに分けてある）、そちらを残す
        const currentPayments = await tx.ledgerPayment.count({ where: { userId, entryId } })
        const split =
            pending.payments.length > 0 && currentPayments === 0 && current.fromAccountId != null
                ? applyStatementToPayments(pending.payments, current.fromAccountId, current.amount, {
                      later: pending.fromAccountId === null && isLaterSplit(pending),
                  })
                : null
        if (split) await lockAccountsForWrite(tx, userId, split.payments.map((p) => p.accountId))
        const { lines, data } = absorbPendingIntoStatement(split ? { ...current, amount: split.amount } : current, pending)
        await tx.ledgerLine.deleteMany({ where: { entryId } })
        if (split) {
            await tx.ledgerPayment.createMany({
                data: split.payments.map((p, order) => ({ userId, entryId, accountId: p.accountId, amount: p.amount, order })),
            })
        }
        const splitEdited = split && current.sourceProvider ? [...new Set([...readEditedFields(data.editedFields ?? current.editedFields), "amount" as const, "accounts" as const])] : null
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                ...data,
                ...(split ? { amount: split.amount } : {}),
                ...(splitEdited ? { editedFields: splitEdited } : {}),
                // レシート・メールの登録で分けたままの反映待ちを吸収したなら、外すときに戻せるようにする（#1699）
                receiptSplitRestore:
                    split && pending.origin === "RECEIPT" && isUntouchedSplit(pending.receiptSplitRestore, pending)
                        ? buildSplitRestore(
                              { ...current, editedFields: readEditedFields(current.editedFields) },
                              { ...current, amount: split.amount, payments: split.payments }
                          )
                        : Prisma.DbNull,
                ...inheritSubscriptionLink(current, pending),
                // 反映待ち（レシート由来）を吸収したので、確認済みにする（#1494）
                zaimReviewedAt: current.zaimReviewedAt ?? new Date(),
                lines: { create: lines },
            },
        })
        // 反映待ちに付いていたレシート・メール・取り込みの記録・立て替え（#880）は、残るカード明細へ移す
        await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: pending.id }, data: { ledgerEntryId: entryId, ledgerAccountId: current.fromAccountId } })
        await tx.ledgerSourceRecord.updateMany({ where: { userId, entryId: pending.id }, data: { entryId } })
        await repointDuplicates(tx, userId, pending.id, entryId)
        await tx.ledgerAdvance.updateMany({ where: { userId, entryId: pending.id }, data: { entryId } })
        // 反映待ちで入れたポイント還元（#1583）も、残るカード明細へ移す
        await movePointEarnings(tx, userId, pending.id, entryId)
        // この反映待ちを返金元にしていた返金は、残るカード明細を返金元にし直す（外部キーが無いので、しないと古いIDが残って紐づけが消えて見える）
        await moveRefundLinks(tx, userId, pending.id, entryId)
        await tx.ledgerPayment.deleteMany({ where: { userId, entryId: pending.id } })
        await tx.ledgerLine.deleteMany({ where: { entryId: pending.id } })
        await tx.ledgerEntry.delete({ where: { id: pending.id } })
        return pending
    })
    const pendingLabel = pending.place ?? view.candidates.find((c) => c.type === "pending" && c.id === pending.id)?.place ?? null
    await rememberSameStore(userId, cardLabel, pendingLabel).catch((error) => console.error("[ledger-match] 店舗名の組を覚えられませんでした", error))
    // ほかの照合待ちのカード明細が、この反映待ちだけを候補にしていたら別の支払いとして戻す
    await releaseOrphanedMatches(userId)
}

/**
 * まとめて引き落とされたカード明細に、その一部だった反映待ちの取引を付ける（#1522）。2件を1件にまとめず、カード明細を分ける。
 * - 反映待ちの取引: カード明細の口座・日付で確定にする。金額・品目・定期払いの紐付け・レシートはそのまま（支払い履歴に正しい金額で出る）
 * - カード明細: 金額を反映待ちの分だけ減らし、品目を合わせる（`planStatementPart`）。取り込んだ明細なら、次の取り込みで
 *   金額・品目を戻さないよう手直し済みの項目に足す
 * 口座の残高・カードの引き落とし合計は変わらない（同じ口座で合計が同じ）。
 */
async function attachPartToStatement(userId: string, entryId: number, pendingId: number): Promise<void> {
    const before = await prisma.ledgerEntry.findFirstOrThrow({ where: { id: entryId, userId }, select: { updatedAt: true, fromAccountId: true } })
    await prisma.$transaction(async (tx) => {
        await lockAccountsForWrite(tx, userId, [before.fromAccountId])
        await tx.$queryRaw`SELECT id FROM LedgerEntry WHERE userId = ${userId} AND id IN (${Prisma.join([entryId, pendingId])}) ORDER BY id FOR UPDATE`
        const current = await tx.ledgerEntry.findFirst({
            where: { id: entryId, userId, ...STATEMENT_WHERE },
            include: { lines: { select: { id: true, amount: true }, orderBy: [{ order: "asc" }, { id: "asc" }] } },
        })
        if (!current) throw new Error("一部を付けられるカード明細ではありません（確定していないか、見つかりません）")
        if (current.updatedAt.getTime() !== before.updatedAt.getTime()) throw new Error("このカード明細は、開いたあとに別の操作で変わりました。開き直してください")
        if ((await tx.ledgerPayment.count({ where: { userId, entryId } })) > 0) throw new Error("支払いを分けたカード明細には、一部として付けられません")
        const pending = await tx.ledgerEntry.findFirst({
            where: { id: pendingId, userId, kind: "EXPENSE", status: "PENDING_STATEMENT", counterparty: null, OR: [{ fromAccountId: null }, { fromAccountId: current.fromAccountId }] },
            select: { id: true, amount: true, subscriptionId: true, zaimReviewedAt: true, _count: { select: { payments: true } } },
        })
        if (!pending) throw new Error("選んだ反映待ちの取引が見つかりません（別の操作で付けられた可能性があります）。開き直してください")
        if (pending._count.payments > 0) throw new Error("支払いを分けた反映待ちの取引は、一部として付けられません")
        if (pending.amount <= 0 || pending.amount >= current.amount) throw new Error("反映待ちの金額が、カード明細の金額以上になっています。開き直してください")

        const plan = planStatementPart(current.amount, current.lines, pending.amount)
        if (plan.removeLineId != null) await tx.ledgerLine.delete({ where: { id: plan.removeLineId } })
        for (const update of plan.updates) await tx.ledgerLine.update({ where: { id: update.id }, data: { amount: update.amount } })
        const edited = [...new Set([...readEditedFields(current.editedFields), "amount" as const, "lines" as const])]
        await tx.ledgerEntry.update({
            where: { id: entryId },
            data: {
                amount: plan.remainder,
                ...(current.sourceProvider ? { editedFields: edited } : {}),
                // カード明細に付けていた定期払いが、切り出した支払いと同じなら切り出した側へ移す（金額が合うのはそちら）
                ...(current.subscriptionId != null && current.subscriptionId === pending.subscriptionId ? { subscriptionId: null } : {}),
                zaimReviewedAt: current.zaimReviewedAt ?? new Date(),
                ...(plan.gapLine != null ? { lines: { create: [amountGapLine(current.lines.length, plan.gapLine)] } } : {}),
            },
        })
        await tx.ledgerEntry.update({
            where: { id: pending.id },
            data: {
                status: "CONFIRMED",
                date: current.date,
                fromAccountId: current.fromAccountId,
                // カード明細と結び付けた時点で人が確かめたことになるので、確認済みにする（#1494）
                zaimReviewedAt: pending.zaimReviewedAt ?? new Date(),
            },
        })
        // 付いているレシート・メールは反映待ちの取引に残したまま、口座をカード明細の口座に揃える
        await tx.receiptImport.updateMany({ where: { userId, ledgerEntryId: pending.id }, data: { ledgerAccountId: current.fromAccountId } })
    })
    // ほかの照合待ちのカード明細が、この反映待ちだけを候補にしていたら別の支払いとして戻す
    await releaseOrphanedMatches(userId)
}

/**
 * 確定済みのカード明細の候補から、人が「違う」と言ったものを外す（#912）。反映待ちの取引の id は `matchRejectedIds`、
 * 未登録のレシート・メールの id は `rejectedReceiptIds` に分けて持つ（id の空間が違う）。
 * カード明細は確定済みのままなので、照合待ちの後始末（`releaseOrphanedMatches`）は呼ばない。
 */
export async function rejectStatementCandidate(userId: string, entryId: number, ref: StatementCandidateRef): Promise<void> {
    const statement = await prisma.ledgerEntry.findFirst({
        where: { id: entryId, userId, ...STATEMENT_WHERE },
        select: { matchRejectedIds: true, rejectedReceiptIds: true },
    })
    if (!statement) throw new Error("カード明細が見つかりません")
    if (ref.type === "receipt") {
        const rejected = [...new Set([...readRejectedIds(statement.rejectedReceiptIds), ref.id])]
        await prisma.ledgerEntry.update({ where: { id: entryId }, data: { rejectedReceiptIds: rejected } })
    } else {
        const rejected = [...new Set([...readRejectedIds(statement.matchRejectedIds), ref.id])]
        await prisma.ledgerEntry.update({ where: { id: entryId }, data: { matchRejectedIds: rejected } })
    }
}

/* ───────────── 付ける前の変更プレビューと、付いているレシート・メールの一覧（#947） ───────────── */

export interface AttachPreviewView {
    entryId: number
    /** 取引の更新時刻（ISO）。確定時に渡して、プレビューを開いたあとの変更を検出する */
    entryUpdatedAt: string
    entryLabel: string
    entryDate: string
    amount: number
    receipt: { id: number; label: string; storeName: string | null }
    plan: AttachPlan
}

/**
 * 付ける前に、取引の何が変わるかを読む（何も書き換えない）。`accountId` はレシート詳細から付けるときの支払い口座。
 * 付けられない組（登録できないレシート・別の取引に付いている）は例外にする。
 */
export async function loadAttachPreview(userId: string, entryId: number, receiptId: number, accountId: number | null): Promise<AttachPreviewView> {
    const { receipt, kind } = await loadRegisterableReceipt(userId, receiptId)
    const [entry, account] = await Promise.all([
        prisma.ledgerEntry.findFirst({
            where: { id: entryId, userId, kind: "EXPENSE", status: { in: ["CONFIRMED", "PENDING_STATEMENT"] } },
            include: { lines: { orderBy: [{ order: "asc" }, { id: "asc" }] }, fromAccount: { select: { name: true } } },
        }),
        accountId == null ? null : prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { id: true, name: true } }),
    ])
    if (!entry) throw new Error("付け先の取引が見つかりません")
    if (accountId != null && !account) throw new Error("口座が見つかりません")
    const lines = await buildReceiptLines(userId, receipt)
    const plan = planAttach({
        entry,
        receipt,
        receiptLines: lines,
        kind,
        account,
        entryAccountName: entry.fromAccount?.name ?? null,
    })
    return {
        entryId: entry.id,
        entryUpdatedAt: entry.updatedAt.toISOString(),
        entryLabel: entry.place ?? entry.lines[0]?.name ?? "（店名なし）",
        entryDate: entry.date,
        amount: entry.amount,
        receipt: { id: receipt.id, label: RECEIPT_SOURCE_LABELS[receipt.source] ?? "レシート", storeName: receipt.storeName },
        plan,
    }
}

export interface LinkedReceiptView {
    id: number
    /** Gmail・レシートなどの取り込み元 */
    label: string
    storeName: string | null
    /** 購入日（JSTの `YYYY-MM-DD`）。無ければ null */
    date: string | null
    amount: number | null
    items: string[]
    itemCount: number
    /** 外すと取引ごと削除されるか（ほかに根拠が無いレシート起点の取引）。確認文の出し分けに使う */
    removesEntry: boolean
}

/** 取引に付いているレシート・メール。付いていなければ空 */
export async function loadLinkedReceipts(userId: string, entryId: number): Promise<LinkedReceiptView[]> {
    const [entry, receipts, record] = await Promise.all([
        prisma.ledgerEntry.findFirst({ where: { id: entryId, userId }, select: { origin: true } }),
        prisma.receiptImport.findMany({
            where: { userId, ledgerEntryId: entryId },
            orderBy: [{ purchasedAt: "asc" }, { id: "asc" }],
            include: { items: { orderBy: { order: "asc" }, take: 4, select: { rawName: true } }, _count: { select: { items: true } } },
        }),
        prisma.ledgerSourceRecord.findFirst({ where: { userId, entryId }, select: { id: true } }),
    ])
    if (!entry) return []
    // `unregisterReceiptFromLedger` が取引ごと消す条件と同じ
    const removesEntry = receipts.length === 1 && !record && entry.origin === "RECEIPT"
    return receipts.map((r) => ({
        id: r.id,
        label: RECEIPT_SOURCE_LABELS[r.source] ?? "レシート",
        storeName: r.storeName,
        date: r.purchasedAt ? getCalendarDayKey(r.purchasedAt) : null,
        amount: r.totalAmount,
        items: r.items.slice(0, 3).map((i) => i.rawName),
        itemCount: r._count.items,
        removesEntry,
    }))
}
