"use server"

/**
 * 家計簿画面のサーバーアクション（Issue #815）。
 *
 * 読み書きの中身は `lib/ledger-service.ts`、入力の検証は `lib/ledger-input.ts` にあり、ここは認証と再検証だけを担う。
 */

import { parseSearchFilters } from "@/lib/ledger-search"
import { revalidatePath } from "next/cache"
import { revalidateUserDashboard } from "@/lib/dashboard-cache"

import { getCurrentUser, getCurrentUserId } from "@/lib/auth"
import { isZaimAllowedEmail } from "@/lib/zaim-access"
import { migrateZaimPoints } from "@/lib/ledger-point-migration"
import { isLockConflictError, LOCK_CONFLICT_MESSAGE } from "@/lib/db-lock-conflict"
import { mergePlaceRows, type PlaceSuggestion } from "@/lib/ledger-place-suggestions"
import { prisma } from "@/lib/prisma"
import { readBalanceCsv } from "@/lib/balance-csv"
import { analyzeBalanceImage, BalanceImageError } from "@/lib/balance-image-analysis"
import { parseBalanceRecords, type BalanceRecordInput, type ReadBalances } from "@/lib/ledger-balance-record"
import { MAX_STATEMENT_ENTRIES } from "@/lib/ledger-statement-import"
import {
    loadCategoryChoicesByKind,
    loadStatementImportContext,
    saveStatementImport,
    type StatementImportContext,
} from "@/lib/ledger-statement-import-service"
import {
    deleteBalanceRecord,
    loadRecordableAccountChoices,
    previewBalanceRecords,
    saveBalanceRecords,
    type BalanceRecordPreview,
} from "@/lib/ledger-balance-record-service"
import { isSupportedImageMimeType, MAX_IMAGE_BYTES } from "@/lib/receipt-analysis"
import {
    deleteCardWithdrawalConfirmation,
    loadCardWithdrawalSuggestion,
    loadCardWithdrawals,
    type CardWithdrawalSuggestionView,
    type CardWithdrawalView,
} from "@/lib/ledger-card-withdrawal-service"
import {
    linkReceiptToPayment,
    loadReceiptCandidates,
    loadRefundCandidates,
    unlinkReceiptFromPayment,
    type ReceiptCandidateView,
    type RefundCandidateView,
} from "@/lib/ledger-refund-service"
import {
    countUnreviewedZaimEntries,
    loadLastLedgerSync,
    loadUnreviewedZaimEntries,
    pickAideFetchedAt,
    setZaimEntryReviewed,
    setZaimEntriesReviewed,
    type ZaimReviewEntryView,
} from "@/lib/ledger-zaim-review"
import { loadSpendPace } from "@/lib/ledger-pace-service"
import { fetchMoneyListRefreshJob, requestMoneyListRefresh, ZaimRefreshError, type ZaimMoneyListRefreshJob } from "@/lib/zaim-aide-refresh"
import { getZaimWebWriteConfig } from "@/lib/zaim-web-write-config"
import { isZaimAideConfigured } from "@/lib/zaim-aide"
import { deleteRewardSnapshot, saveRewardSnapshot } from "@/lib/ledger-reward-service"
import { parseRewardSnapshotInput } from "@/lib/card-reward"
import { deleteMileageSnapshot, saveMileageSnapshot } from "@/lib/ledger-mileage-service"
import { parseMileageSnapshotInput } from "@/lib/etc-mileage"
import type { SpendPace } from "@/lib/ledger-pace"
import { syncZaimLedger } from "@/lib/ledger-sources/zaim/fetch"
import { syncMfLedger } from "@/lib/ledger-sources/mf/fetch"
import { setAccountBalanceSource, setAccountImportSource } from "@/lib/ledger-sources/import-source-service"
import { describeLinkedReceiptSync, syncLinkedReceipts } from "@/lib/linked-receipt-sync"
import { loadExternalBalances, type ExternalBalancesView } from "@/lib/ledger-external-balance-service"
import { loadUsesZaimForLedger } from "@/lib/zaim-usage"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { parseReconcileMode, type ReconcileMode } from "@/lib/ledger-external-balance"
import {
    loadLedgerSyncStatus,
    resolveChangedRecord,
    resolveDuplicateRecord,
    resolveMissingRecord,
    setSourceStartDate,
    type LedgerSyncStatusView,
} from "@/lib/ledger-sources/review-service"
import {
    createAccount,
    createCategory,
    createEntry,
    createSettlement,
    deleteAccount,
    deleteCategory,
    deleteEntry,
    getAccountDeletionImpact,
    getAccountMergeImpact,
    loadAccountHistory,
    loadDebtPage,
    loadEntryFormOptions,
    loadLedgerEntryView,
    loadLedgerPage,
    loadLedgerSearch,
    type LedgerSearchData,
    loadMergeCandidates,
    mergeAccount,
    mergeEntriesToTransfer,
    mergeCategory,
    reorderLedgerAccounts,
    saveLedgerPointOrder,
    saveLedgerPointSetting,
    reorderLedgerCategories,
    setAccountBalance,
    reconcileAccountBalances,
    setAccountHidden,
    renameAccountGroup,
    saveAccountGroup,
    setCategoryHidden,
    setCategoryStatGroup,
    setCategoryWorkRelated,
    setHouseholdProfile,
    getPeriodMode,
    setPeriodMode,
    suggestOpeningBalance,
    updateAccount,
    updateCategory,
    updateEntry,
    updateSettlement,
    type AccountDeletionImpact,
    type AccountMergeImpact,
    type EntryFormOptions,
    type LedgerAccountHistoryData,
    type LedgerDebtPageData,
    type LedgerEntryView,
    type MergeCandidateView,
    type LedgerPageData,
    type OpeningBalanceSuggestion,
} from "@/lib/ledger-service"
import {
    isValidIsoDate,
    parseAccountInput,
    SHORT_NAME_MAX,
    parseCategoryInput,
    parseEntryInput,
    parseIdList,
    parseSettlementInput,
    parseYen,
    type AccountInput,
    type CategoryInput,
    parsePointEarnings,
    type EntryInput,
    type SettlementInput,
} from "@/lib/ledger-input"
import { normalizePeriodMode, type LedgerPeriodMode } from "@/lib/ledger-period"
import { loadLedgerSummary, type LedgerSummaryPageData } from "@/lib/ledger-summary-service"
import { loadCategoryDetail, type CategoryDetail } from "@/lib/ledger-category-detail-service"
import { loadSpendingReview, type SpendingReviewData } from "@/lib/spending-review-service"
import { loadHouseholdAnalysis,type AnalysisUnit, type HouseholdAnalysis } from "@/lib/ledger-analysis-service"
import {
    deleteOffsettingAdjustmentPairs,
    findOffsettingAdjustmentCandidates,
    importZaimCsv,
    listImportBatches,
    previewZaimCsv,
    undoImportBatch,
    type CsvImportResult,
    type CsvPreview,
    type ImportBatchView,
    type OffsettingAdjustmentCandidate,
} from "@/lib/ledger-sources/csv-service"
import { parseSelection, type AttachSelection } from "@/lib/ledger-attach-preview"
import {
    attachToStatement,
    countStatementCandidates,
    loadAttachPreview,
    loadLinkedReceipts,
    loadReceiptLedgerAccounts,
    loadReceiptLedgerState,
    loadStatementCandidates,
    loadPendingStatementCandidates,
    loadStatementSuggestions,
    rejectStatementCandidate,
    registerReceiptToLedger,
    rejectMatchCandidate,
    releaseOrphanedMatches,
    resolveMatchPending,
    resolveMatchPendingBulk,
    settleUnassignedPending,
    unregisterReceiptFromLedger,
    type AttachOptions,
    type AttachPreviewView,
    type LinkedReceiptView,
    type RegisterResult,
    type StatementCandidateRef,
    type StatementCandidatesView,
    type PendingStatementCandidateView,
} from "@/lib/ledger-receipt-service"
import {
    applySourceMappings,
    createAccountsForUnmapped,
    loadMappingOverview,
    setAccountMapping,
    setAccountMappingRetired,
    setCategoryMapping,
    type MappingOverview,
} from "@/lib/ledger-sources/mapping-service"
import {
    applyClassificationRules,
    previewApplyClassificationRules,
    createRule,
    deleteRule,
    loadRuleOverview,
    moveRule,
    previewRule,
    updateRule,
    type ApplyRulesPreview,
    type ApplyRulesResult,
    type RulePreview,
    type RuleOverview,
} from "@/lib/ledger-rule-service"
import {
    linkSubscriptionToEntry,
    loadSubscriptionAttachPreview,
    loadSubscriptionLinkState,
    rejectSubscriptionCandidate,
    splitEntryBySubscriptions,
    unlinkSubscriptionFromEntry,
    type LedgerSubscriptionState,
    type SubscriptionAttachPreviewView,
} from "@/lib/ledger-subscription-service"
import { parseSubscriptionSelection, type SubscriptionAttachSelection } from "@/lib/ledger-subscription-attach"
import { parseRuleInput, type RuleInput } from "@/lib/ledger-rules"
import { isLlmConfigured, llmCredentialName } from "@/lib/llm/client"
import { suggestClassificationRules, type RuleSuggestResult } from "@/lib/ledger-rule-suggest-service"
import { RuleSuggestError } from "@/lib/ledger-rule-suggest"
import {
    adoptAiSuggestions,
    classifyUnclassifiedWithAi,
    listAiClassifyTargets,
    type AiClassifyTarget,
    suggestCategoryForDraft,
    classifyDraftLines,
    DRAFT_CLASSIFY_MAX,
    type AiClassifyResult,
    type DraftSubject,
} from "@/lib/ledger-ai-classify-service"
import {
    applyCategoryImport,
    presetCategoryImportText,
    previewCategoryImport,
    type CategoryImportPreview,
    type CategoryImportResult,
} from "@/lib/ledger-category-import-service"

export type LedgerActionResult = { success: true } | { success: false; error: string }

const LEDGER_PATH = "/ledger"
/** Zaim連携の取り込み・移行・対応付けはデータ連携画面（/data-fetch）で操作する（#1109）ので、そちらも再検証する */
const DATA_FETCH_PATH = "/data-fetch"
const ZAIM_REVIEW_PATH = "/ledger/zaim-review"

async function run(label: string, fn: (userId: string) => Promise<void>): Promise<LedgerActionResult> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        await fn(userId)
        // 照合の確認（/ledger/review）・Zaimの確認の紐付け候補（/ledger/zaim-review）も同じ取引を出すので、配下ごと再検証する
        revalidatePath(LEDGER_PATH, "layout")
        revalidatePath(DATA_FETCH_PATH)
        return { success: true }
    } catch (error) {
        console.error(`[ledger:${label}]`, error)
        // 同時の操作でのデッドロックは、Prismaの生のエラー文ではなくやり直しを促す（#1673）
        if (isLockConflictError(error)) return { success: false, error: LOCK_CONFLICT_MESSAGE }
        const message = error instanceof Error ? error.message : ""
        return { success: false, error: message || "保存に失敗しました" }
    }
}

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
    if (!result.ok) throw new Error(result.error)
    return result.value
}

export async function getLedgerPageData(offset = 0): Promise<LedgerPageData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadLedgerPage(userId, offset)
}

/** 取引明細の検索（#1755）。条件はURLのクエリのまま受け取り、ここで解釈する */
export async function getLedgerSearchData(params: Record<string, string | string[] | undefined>): Promise<LedgerSearchData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    const limit = Number(Array.isArray(params.limit) ? params.limit[0] : params.limit)
    return loadLedgerSearch(userId, parseSearchFilters(params), limit)
}

/** 家計簿トップの支出ペース（#876）。ホームでは使わないので `getLedgerPageData` とは別にする */
export async function getSpendPace(offset = 0): Promise<SpendPace | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadSpendPace(userId, offset)
}

/** 家計簿の「サマリー」タブ（#983）。取引明細の期間とは別に、月か年で集計する */
export async function getLedgerSummary(unit: AnalysisUnit = "month", offset = 0): Promise<LedgerSummaryPageData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadLedgerSummary(userId, unit === "year" ? "year" : "month", offset)
}

/* Zaimから取り込んだ取引の確認（#1342） */

/** 取引明細タブの入口に出す確認待ちの件数。取れなければ 0 */
export async function getUnreviewedZaimCount(): Promise<number> {
    const userId = await getCurrentUserId()
    if (!userId) return 0
    try {
        return await countUnreviewedZaimEntries(userId)
    } catch (error) {
        console.error("[ledger:getUnreviewedZaimCount]", error)
        return 0
    }
}

export async function getUnreviewedZaimEntries(): Promise<ZaimReviewEntryView[] | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadUnreviewedZaimEntries(userId)
}

/** Zaim新着の確認画面から取引を編集するための選択肢（#1385） */
export async function getEntryFormOptions(): Promise<EntryFormOptions | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadEntryFormOptions(userId)
}

/** 確認済みにする。`reviewed = false` は「元に戻す」 */
export async function setZaimEntryReviewedAction(id: number, reviewed: boolean): Promise<LedgerActionResult> {
    return run("setZaimEntryReviewed", async (userId) => {
        const changed = await setZaimEntryReviewed(userId, id, reviewed)
        if (!changed) throw new Error("対象の取引が見つかりません。画面を開き直してください")
    })
}

/** 複数件をまとめて確認済みにする。`reviewed = false` は「まとめて元に戻す」 */
export async function setZaimEntriesReviewedAction(ids: number[], reviewed: boolean): Promise<LedgerActionResult> {
    return run("setZaimEntriesReviewed", async (userId) => {
        const changed = await setZaimEntriesReviewed(userId, ids, reviewed)
        if (changed === 0) throw new Error("対象の取引が見つかりません。画面を開き直してください")
    })
}

/* 取引 */

/** サマリーの日別明細から取引の編集ダイアログを開くための1件取得（#1254） */
export async function getLedgerEntryAction(id: number): Promise<LedgerEntryView | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadLedgerEntryView(userId, id)
}

export async function createEntryAction(input: EntryInput): Promise<LedgerActionResult> {
    return run("createEntry", async (userId) => {
        await createEntry(userId, unwrap(parseEntryInput(input)))
    })
}

export async function updateEntryAction(id: number, input: EntryInput): Promise<LedgerActionResult> {
    return run("updateEntry", async (userId) => {
        await updateEntry(userId, id, unwrap(parseEntryInput(input)))
        // 反映待ちの金額・日付を直すと、照合待ちのカード明細の候補から外れることがある（#859）
        await releaseOrphanedMatches(userId)
    })
}

/** 編集中の収入・支出と、1件の振替にまとめられる取引（#1368）。取れなければ空 */
export async function getMergeCandidatesAction(id: number): Promise<MergeCandidateView[]> {
    const userId = await getCurrentUserId()
    if (!userId) return []
    try {
        return await loadMergeCandidates(userId, id)
    } catch (error) {
        console.error("[ledger:getMergeCandidates]", error)
        return []
    }
}

/** 2件の取引を1件の振替にまとめる（#1368） */
export async function mergeEntriesToTransferAction(id: number, partnerId: number): Promise<LedgerActionResult> {
    return run("mergeEntriesToTransfer", async (userId) => {
        await mergeEntriesToTransfer(userId, id, partnerId)
        await releaseOrphanedMatches(userId)
    })
}

export async function deleteEntryAction(id: number): Promise<LedgerActionResult> {
    return run("deleteEntry", async (userId) => {
        await deleteEntry(userId, id)
        await releaseOrphanedMatches(userId)
    })
}

/** 口座の履歴ページ（#900） */
export async function getAccountHistory(accountId: number, limit: number): Promise<LedgerAccountHistoryData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadAccountHistory(userId, accountId, limit)
}

/* 立て替え・後払い（#880） */

export async function getLedgerDebtPageData(): Promise<LedgerDebtPageData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadDebtPage(userId)
}

/** 回収・支払いを記録する。`id` を渡すと、その精算の取引を直す */
export async function saveSettlementAction(input: SettlementInput, id?: number): Promise<LedgerActionResult> {
    return run("saveSettlement", async (userId) => {
        const parsed = unwrap(parseSettlementInput(input))
        if (id != null) await updateSettlement(userId, id, parsed)
        else await createSettlement(userId, parsed)
    })
}

/** 設定モーダルが現在の月の区切りを読む（#1108）。未ログインは既定の給料日区切り */
export async function getPeriodModeAction(): Promise<LedgerPeriodMode> {
    const userId = await getCurrentUserId()
    return userId ? getPeriodMode(userId) : "payday"
}

export async function setPeriodModeAction(mode: string): Promise<LedgerActionResult> {
    return run("setPeriodMode", (userId) => setPeriodMode(userId, normalizePeriodMode(mode)))
}

/* 口座 */

export async function createAccountAction(input: AccountInput): Promise<LedgerActionResult> {
    return run("createAccount", async (userId) => {
        await createAccount(userId, unwrap(parseAccountInput(input)))
        // 口座の用途はホーム・投資資産の集計に効くので、集計のキャッシュも捨てる（#965）
        revalidateUserDashboard(userId)
    })
}

export async function updateAccountAction(id: number, input: AccountInput): Promise<LedgerActionResult> {
    return run("updateAccount", async (userId) => {
        await updateAccount(userId, id, unwrap(parseAccountInput(input)))
        revalidateUserDashboard(userId)
    })
}

export async function renameAccountGroupAction(from: string, to: string): Promise<LedgerActionResult> {
    return run("renameAccountGroup", async (userId) => {
        const name = to.trim()
        if (name.length > SHORT_NAME_MAX) throw new Error(`グループ名は${SHORT_NAME_MAX}文字以内で入力してください`)
        await renameAccountGroup(userId, from, name === "" ? null : name)
    })
}

/** 口座グループの作成（`from` が null）・編集（#1066）。名前と、グループに入れる口座をまとめて保存する */
export async function saveAccountGroupAction(from: string | null, name: string, accountIds: number[]): Promise<LedgerActionResult> {
    return run("saveAccountGroup", async (userId) => {
        const trimmed = (name ?? "").trim()
        if (trimmed === "") throw new Error("グループ名を入力してください")
        if (trimmed.length > SHORT_NAME_MAX) throw new Error(`グループ名は${SHORT_NAME_MAX}文字以内で入力してください`)
        await saveAccountGroup(userId, from, trimmed, Array.isArray(accountIds) ? accountIds.map(Number) : [])
    })
}

export async function setAccountHiddenAction(id: number, hidden: boolean): Promise<LedgerActionResult> {
    return run("setAccountHidden", async (userId) => {
        await setAccountHidden(userId, id, hidden)
        revalidateUserDashboard(userId)
    })
}

export async function getAccountDeletionImpactAction(
    id: number
): Promise<{ success: true; impact: AccountDeletionImpact } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, impact: await getAccountDeletionImpact(userId, id) }
    } catch (error) {
        console.error("[ledger:getAccountDeletionImpact]", error)
        return { success: false, error: error instanceof Error && error.message ? error.message : "件数を読めませんでした" }
    }
}

/** 口座と、その口座の取引をすべて消す（#899）。口座名の入力で確かめる */
export async function deleteAccountAction(id: number, confirmName: string): Promise<LedgerActionResult> {
    return run("deleteAccount", async (userId) => {
        await deleteAccount(userId, id, confirmName)
        // 消えた取引が候補だった照合待ちを、確定に戻す
        await releaseOrphanedMatches(userId)
    })
}

export async function getAccountMergeImpactAction(
    sourceId: number,
    targetId: number
): Promise<{ success: true; impact: AccountMergeImpact } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, impact: await getAccountMergeImpact(userId, sourceId, targetId) }
    } catch (error) {
        console.error("[ledger:getAccountMergeImpact]", error)
        return { success: false, error: error instanceof Error && error.message ? error.message : "件数を読めませんでした" }
    }
}

/** 口座を別の口座へ結合する（#973）。結合元の取引などを結合先へ付け替えて結合元を消す。結合元の口座名の入力で確かめる */
export async function mergeAccountAction(sourceId: number, targetId: number, confirmName: string): Promise<LedgerActionResult> {
    return run("mergeAccount", async (userId) => {
        await mergeAccount(userId, sourceId, targetId, confirmName)
        // 消えた振替が候補だった照合待ちを、確定に戻す
        await releaseOrphanedMatches(userId)
        // 口座の残高・用途はホーム・投資資産の集計に効く（#965）
        revalidateUserDashboard(userId)
    })
}

/** カード特典の利用額を、カード会社のアプリ（Vpassなど）で見た値で記録する（#1560） */
export async function saveRewardSnapshotAction(accountId: number, input: { date: string; amount: string }): Promise<LedgerActionResult> {
    return run("saveRewardSnapshot", async (userId) => {
        const value = unwrap(parseRewardSnapshotInput(input, getCalendarDayKey(new Date())))
        await saveRewardSnapshot(userId, accountId, value)
    })
}

export async function deleteRewardSnapshotAction(id: number): Promise<LedgerActionResult> {
    return run("deleteRewardSnapshot", async (userId) => {
        if (!(await deleteRewardSnapshot(userId, id))) throw new Error("記録が見つかりません")
    })
}

/** ETCマイレージサービスで見た還元額（円分）を記録する */
export async function saveMileageSnapshotAction(accountId: number, input: { date: string; amount: string }): Promise<LedgerActionResult> {
    return run("saveMileageSnapshot", async (userId) => {
        const value = unwrap(parseMileageSnapshotInput(input, getCalendarDayKey(new Date())))
        await saveMileageSnapshot(userId, accountId, value)
    })
}

export async function deleteMileageSnapshotAction(id: number): Promise<LedgerActionResult> {
    return run("deleteMileageSnapshot", async (userId) => {
        if (!(await deleteMileageSnapshot(userId, id))) throw new Error("記録が見つかりません")
    })
}

export async function setAccountBalanceAction(
    id: number,
    balance: string,
    date: string,
    /** 残高の記録として残す口座（#2077）で「Zaimが更新されるまでこの記録を使う」を選んだときの、いまのZaimの残高 */
    zaimAmount: number | null = null
): Promise<LedgerActionResult> {
    return run("setAccountBalance", async (userId) => {
        const target = parseYen(balance)
        if (target === null) throw new Error("残高は整数で入力してください")
        if (!isValidIsoDate(date)) throw new Error("日付が正しくありません")
        const changed = await setAccountBalance(userId, id, target, date, Number.isSafeInteger(zaimAmount) ? zaimAmount : null)
        if (!changed) throw new Error("今の残高と同じです")
        revalidateUserDashboard(userId)
    })
}

/* 残高の記録（#2077） */

/** 残高をまとめて記録する。`replaceId` は、明細画面の一覧から日付・金額を直すときの元の記録 */
export async function saveBalanceRecordsAction(records: BalanceRecordInput[], replaceId: number | null = null): Promise<LedgerActionResult> {
    return run("saveBalanceRecords", async (userId) => {
        await saveBalanceRecords(userId, unwrap(parseBalanceRecords(records, getCalendarDayKey(new Date()))), Number.isInteger(replaceId) ? replaceId : null)
        revalidateUserDashboard(userId)
    })
}

export async function deleteBalanceRecordAction(id: number): Promise<LedgerActionResult> {
    return run("deleteBalanceRecord", async (userId) => {
        await deleteBalanceRecord(userId, Number(id))
        revalidateUserDashboard(userId)
    })
}

/** 保存すると残高がどう変わるか。入力の途中でも呼ばれるので、失敗は画面に出す文言だけを返す */
export async function previewBalanceRecordsAction(
    records: BalanceRecordInput[],
    replaceId: number | null = null,
    entries: EntryInput[] = []
): Promise<{ success: true; data: BalanceRecordPreview[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Array.isArray(entries) || entries.length > MAX_STATEMENT_ENTRIES) return { success: false, error: `一度に登録できる取引は${MAX_STATEMENT_ENTRIES}件までです` }
        const today = getCalendarDayKey(new Date())
        const parsedRecords = entries.length > 0 && Array.isArray(records) && records.length === 0 ? [] : unwrap(parseBalanceRecords(records, today))
        const parsedEntries = parseStatementEntries(entries, today)
        return { success: true, data: await previewBalanceRecords(userId, parsedRecords, Number.isInteger(replaceId) ? replaceId : null, parsedEntries) }
    } catch (error) {
        console.error("[ledger:previewBalanceRecords]", error)
        return { success: false, error: error instanceof Error && error.message ? error.message : "残高を計算できませんでした" }
    }
}

/** 明細から読んだ取引の確認に使う、相手の口座・カテゴリ・近い日付の取引 */
export async function getStatementImportContextAction(
    from: string,
    to: string
): Promise<{ success: true; data: StatementImportContext } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!isValidIsoDate(from) || !isValidIsoDate(to)) return { success: false, error: "日付が正しくありません" }
        return { success: true, data: await loadStatementImportContext(userId, from, to) }
    } catch (error) {
        console.error("[ledger:getStatementImportContext]", error)
        return { success: false, error: "登録済みの取引を読めませんでした" }
    }
}

/** 画面の値をそのまま通さず、明細の取り込みで作れる形だけにする */
function parseStatementEntries(entries: EntryInput[], today: string) {
    return entries.map((input) => {
        const entry = unwrap(parseEntryInput({ ...input, status: "CONFIRMED", payments: undefined, advances: undefined, counterparty: undefined }))
        if (entry.date > today) throw new Error("先の日付の取引は登録できません")
        return entry
    })
}

/** 明細の画像から読んだ取引を、残高の記録と一緒に登録する（#2084）。取引は手入力と同じ扱い */
export async function saveStatementImportAction(records: BalanceRecordInput[], entries: EntryInput[]): Promise<LedgerActionResult> {
    return run("saveStatementImport", async (userId) => {
        if (!Array.isArray(entries) || entries.length === 0) throw new Error("登録する取引を選んでください")
        if (entries.length > MAX_STATEMENT_ENTRIES) throw new Error(`一度に登録できる取引は${MAX_STATEMENT_ENTRIES}件までです`)
        const today = getCalendarDayKey(new Date())
        const parsedRecords = Array.isArray(records) && records.length === 0 ? [] : unwrap(parseBalanceRecords(records, today))
        await saveStatementImport(userId, parsedRecords, parseStatementEntries(entries, today))
        revalidateUserDashboard(userId)
    })
}

/** 画像の読み取り（`readBalanceImageAction`）を使えるか。画面のボタンの出し分けに使う */
export async function canReadBalanceImageAction(): Promise<boolean> {
    const user = await getCurrentUser()
    return !!user && isZaimAllowedEmail(user.email)
}

/** 銀行・カードなどの画面の画像から残高と明細を読み取る。画像も読み取り結果も保存しない。AIの料金がかかるのでレシートと同じく管理者だけ */
export async function readBalanceImageAction(formData: FormData): Promise<{ success: true; data: ReadBalances } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser()
        if (!user) return { success: false, error: "ログインが必要です" }
        if (!isZaimAllowedEmail(user.email)) return { success: false, error: "画像の読み取りは管理者のアカウントでのみ利用できます" }
        if (!isLlmConfigured("receipt")) return { success: false, error: `AIのAPIキー（${llmCredentialName("receipt")}）が設定されていません` }
        const file = formData.get("image")
        if (!(file instanceof File) || file.size === 0) return { success: false, error: "画像を選んでください" }
        if (file.size > MAX_IMAGE_BYTES) return { success: false, error: "画像が大きすぎます（5MBまで）" }
        if (!isSupportedImageMimeType(file.type)) return { success: false, error: "この形式の画像は読めません。JPEG・PNG・WebP・GIFを選んでください" }
        const accounts = await loadRecordableAccountChoices(user.id)
        if (accounts.length === 0) return { success: false, error: "残高を記録できる口座がありません" }
        const base64 = Buffer.from(await file.arrayBuffer()).toString("base64")
        const choices = await loadCategoryChoicesByKind(user.id)
        const categories = (["EXPENSE", "INCOME"] as const).flatMap((kind) => choices[kind].map((c) => ({ ...c, kind })))
        const data = await analyzeBalanceImage({ base64, mimeType: file.type, accounts, categories, today: getCalendarDayKey(new Date()) })
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:readBalanceImage]", error)
        return { success: false, error: error instanceof BalanceImageError ? error.message : "画像を読み取れませんでした" }
    }
}

/** 銀行の入出金明細CSVから、日付ごとの最後の残高を読む。CSVの明細は取引として登録しない */
export async function readBalanceCsvAction(formData: FormData): Promise<{ success: true; data: ReadBalances } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const { bytes, fileName } = await readCsvFile(formData)
        const { rows, entries, skipped } = readBalanceCsv(bytes)
        const today = getCalendarDayKey(new Date())
        const usable = rows.filter((r) => r.date <= today)
        const group = { accountId: null, label: fileName, rows: usable, entries: entries.filter((e) => e.date <= today) }
        return { success: true, data: { groups: [group], skipped: skipped + rows.length - usable.length } }
    } catch (error) {
        console.error("[ledger:readBalanceCsv]", error)
        return { success: false, error: error instanceof Error ? error.message : "CSVを読めませんでした" }
    }
}

/**
 * 明細が届く口座の、Zaimの現在の残高（#881）。Zaimのデータを読むので、取り込みと同じく管理者のアカウントだけ。
 * 使えないときは null（画面は家計簿の計算の残高だけを出す）
 */
export async function getExternalBalancesAction(): Promise<
    { success: true; data: ExternalBalancesView } | { success: false; error: string } | null
> {
    try {
        const user = await getCurrentUser()
        if (!user || !isZaimAllowedEmail(user.email)) return null
        return { success: true, data: await loadExternalBalances(user.id, { includePoints: true }) }
    } catch (error) {
        console.error("[ledger:externalBalances]", error)
        return { success: false, error: error instanceof Error ? error.message : "Zaimの残高を読めませんでした" }
    }
}

/**
 * 選んだ口座の残高（家計簿の計算）を、Zaimの現在の残高に合わせる。
 * 既定は差を初期残高へ足す。`adjustment` を選ぶと今日の残高調整の取引として残す。
 * 合わせる先の金額は画面から受け取らず、ここでZaimの残高を読み直して使う（画面を開いたあとに変わっていても今の値に合う）。
 */
export async function reconcileExternalBalancesAction(
    accountIds: number[],
    mode: ReconcileMode = "opening"
): Promise<{ success: true; adjusted: number; skipped: number; zaimError: string | null } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser()
        if (!user) return { success: false, error: "ログインが必要です" }
        if (!isZaimAllowedEmail(user.email)) return { success: false, error: "Zaimの残高は管理者のアカウントでのみ利用できます" }
        const wanted = new Set((Array.isArray(accountIds) ? accountIds : []).map(Number).filter(Number.isInteger))
        if (wanted.size === 0) return { success: false, error: "口座を選んでください" }
        const { balances, zaimError } = await loadExternalBalances(user.id)
        const targets = balances
            .filter((b) => wanted.has(b.accountId))
            .map((b) => ({ accountId: b.accountId, target: b.amount, zaimName: b.zaimName, provider: b.provider }))
        // Zaimを読めなくてもMEの口座は合わせる。合わせられる口座が無ければZaimの失敗を理由にする（#2192）
        if (targets.length === 0) return { success: false, error: zaimError ?? "残高が見つかる口座がありません" }
        const result = await reconcileAccountBalances(user.id, targets, getCalendarDayKey(new Date()), parseReconcileMode(mode))
        revalidatePath(LEDGER_PATH, "layout")
        return { success: true, adjusted: result.adjusted.length, skipped: result.skipped.length, zaimError }
    } catch (error) {
        console.error("[ledger:reconcileExternalBalances]", error)
        return { success: false, error: error instanceof Error ? error.message : "残高を合わせられませんでした" }
    }
}

export async function suggestOpeningBalanceAction(
    assetCategoryIds: number[],
    openingDate: string
): Promise<OpeningBalanceSuggestion | null> {
    const userId = await getCurrentUserId()
    if (!userId || !isValidIsoDate(openingDate)) return null
    return suggestOpeningBalance(userId, parseIdList(assetCategoryIds), openingDate)
}

/* カテゴリ */

export async function createCategoryAction(input: CategoryInput): Promise<LedgerActionResult> {
    return run("createCategory", (userId) => createCategory(userId, unwrap(parseCategoryInput(input))))
}

export async function updateCategoryAction(id: number, input: CategoryInput): Promise<LedgerActionResult> {
    return run("updateCategory", (userId) => updateCategory(userId, id, unwrap(parseCategoryInput(input))))
}

export async function setCategoryHiddenAction(id: number, hidden: boolean): Promise<LedgerActionResult> {
    return run("setCategoryHidden", (userId) => setCategoryHidden(userId, id, hidden))
}

export async function setCategoryWorkRelatedAction(id: number, workRelated: boolean): Promise<LedgerActionResult> {
    return run("setCategoryWorkRelated", (userId) => setCategoryWorkRelated(userId, id, workRelated === true))
}

export async function setCategoryStatGroupAction(id: number, statGroup: string | null): Promise<LedgerActionResult> {
    return run("setCategoryStatGroup", (userId) => setCategoryStatGroup(userId, id, statGroup))
}

export async function setHouseholdProfileAction(profile: string): Promise<LedgerActionResult> {
    return run("setHouseholdProfile", (userId) => setHouseholdProfile(userId, profile))
}

export async function reorderLedgerCategoriesAction(
    kind: "EXPENSE" | "INCOME",
    parentId: number | null,
    orderedIds: number[]
): Promise<LedgerActionResult> {
    return run("reorderLedgerCategories", (userId) =>
        reorderLedgerCategories(
            userId,
            kind === "INCOME" ? "INCOME" : "EXPENSE",
            parentId == null ? null : Number(parentId),
            Array.isArray(orderedIds) ? orderedIds.map(Number) : []
        )
    )
}

/** 「ポイント」区画の並びを保存する（Zaim由来のポイントも含む。#1579） */
export async function saveLedgerPointOrderAction(itemKeys: string[]): Promise<LedgerActionResult> {
    return run("saveLedgerPointOrder", (userId) => saveLedgerPointOrder(userId, Array.isArray(itemKeys) ? itemKeys.map(String) : []))
}

/** Zaimのポイント・マイルを家計簿のポイントの口座へ移す（#2195）。Zaimのポイントを見せる経路と同じく管理者のみ */
export async function migrateZaimPointsAction(items: { name: string; accountId: number | null }[]): Promise<LedgerActionResult> {
    const user = await getCurrentUser()
    if (!user || !isZaimAllowedEmail(user.email)) return { success: false, error: "Zaimのポイントは管理者のアカウントでのみ移せます" }
    const parsed = (Array.isArray(items) ? items : []).map((i) => ({
        name: String(i?.name ?? ""),
        accountId: i?.accountId == null ? null : Number(i.accountId),
    }))
    return run("migrateZaimPoints", async (userId) => {
        await migrateZaimPoints(userId, parsed)
    })
}

/** Zaim由来のポイントの表示名・色・非表示を保存する（#1603）。Zaimのポイントを見せる経路と同じく管理者のみ */
export async function saveLedgerPointSettingAction(input: {
    itemKey: string
    displayName: string | null
    color: string | null
    hidden: boolean
}): Promise<LedgerActionResult> {
    const user = await getCurrentUser()
    if (!user || !isZaimAllowedEmail(user.email)) return { success: false, error: "Zaimのポイントは管理者のアカウントでのみ設定できます" }
    return run("saveLedgerPointSetting", (userId) =>
        saveLedgerPointSetting(userId, {
            itemKey: String(input?.itemKey ?? ""),
            displayName: input?.displayName == null ? null : String(input.displayName),
            color: input?.color == null ? null : String(input.color),
            hidden: input?.hidden === true,
        })
    )
}

export async function reorderLedgerAccountsAction(orderedIds: number[]): Promise<LedgerActionResult> {
    return run("reorderLedgerAccounts", (userId) =>
        reorderLedgerAccounts(userId, Array.isArray(orderedIds) ? orderedIds.map(Number) : [])
    )
}

export async function deleteCategoryAction(id: number): Promise<LedgerActionResult> {
    return run("deleteCategory", (userId) => deleteCategory(userId, id))
}

export async function mergeCategoryAction(sourceId: number, targetId: number): Promise<LedgerActionResult> {
    return run("mergeCategory", async (userId) => {
        await mergeCategory(userId, sourceId, targetId)
    })
}

/* 取り込み元の名前の対応（Issue #816） */

export async function getMappingOverview(): Promise<MappingOverview | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadMappingOverview(userId)
}

export async function setAccountMappingAction(
    provider: string,
    externalName: string,
    value: string
): Promise<LedgerActionResult> {
    // value: "unset" / "info" / 口座id
    return run("setAccountMapping", async (userId) => {
        if (value === "unset") await setAccountMapping(userId, provider, externalName, null, null)
        else if (value === "info") await setAccountMapping(userId, provider, externalName, "INFO_SOURCE", null)
        else await setAccountMapping(userId, provider, externalName, "ACCOUNT", Number(value))
        await applySourceMappings(userId, provider)
    })
}

export async function setAccountMappingRetiredAction(provider: string, externalName: string, retired: boolean): Promise<LedgerActionResult> {
    return run("setAccountMappingRetired", (userId) => setAccountMappingRetired(userId, provider, externalName, retired === true))
}

/** 口座の明細の取得元（取らない / Zaim / ME）と切り替え日を保存する（#2130・#2193） */
export async function setAccountImportSourceAction(accountId: number, provider: string, switchDate: string | null): Promise<LedgerActionResult> {
    return run("setAccountImportSource", (userId) => setAccountImportSource(userId, accountId, provider, switchDate))
}

export async function setAccountBalanceSourceAction(accountId: number, provider: string | null): Promise<LedgerActionResult> {
    return run("setAccountBalanceSource", (userId) => setAccountBalanceSource(userId, accountId, provider))
}

export async function createAccountsForUnmappedAction(provider: string, names: string[]): Promise<LedgerActionResult> {
    return run("createAccountsForUnmapped", async (userId) => {
        await createAccountsForUnmapped(userId, provider, names.filter((n) => typeof n === "string" && n.trim()))
        await applySourceMappings(userId, provider)
    })
}

export async function setCategoryMappingAction(
    provider: string,
    externalCategory: string,
    externalGenre: string,
    value: string
): Promise<LedgerActionResult> {
    return run("setCategoryMapping", async (userId) => {
        await setCategoryMapping(userId, provider, externalCategory, externalGenre, value === "unset" ? null : Number(value))
        await applySourceMappings(userId, provider)
    })
}

export async function applySourceMappingsAction(provider: string): Promise<LedgerActionResult> {
    return run("applySourceMappings", async (userId) => {
        await applySourceMappings(userId, provider)
    })
}

/* カテゴリ体系と対応表の一括読み込み（Issue #833） */

/** 読み込むファイルの中身。null なら「おすすめの体系」（`lib/ledger-category-presets/zaim.json`） */
function categoryImportText(text: string | null): string {
    if (text === null) return presetCategoryImportText()
    if (typeof text !== "string" || !text.trim()) throw new Error("ファイルが空です")
    if (text.length > 512 * 1024) throw new Error("ファイルが大きすぎます（512KBまで）")
    return text
}

export async function previewCategoryImportAction(
    text: string | null
): Promise<{ success: true; data: CategoryImportPreview } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, data: await previewCategoryImport(userId, categoryImportText(text)) }
    } catch (error) {
        console.error("[ledger:previewCategoryImport]", error)
        return { success: false, error: error instanceof Error ? error.message : "ファイルを読めませんでした" }
    }
}

export async function applyCategoryImportAction(
    text: string | null
): Promise<{ success: true; data: CategoryImportResult } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const data = await applyCategoryImport(userId, categoryImportText(text))
        revalidatePath(LEDGER_PATH)
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:applyCategoryImport]", error)
        return { success: false, error: error instanceof Error ? error.message : "読み込みに失敗しました" }
    }
}

/* 分類ルール（Issue #834） */

export type RuleActionResult = { success: true; data: ApplyRulesResult } | { success: false; error: string }

/** ルールを変えたら、取り込み済みの取引へすぐ当て直す */
async function runRule(label: string, fn: (userId: string) => Promise<void>): Promise<RuleActionResult> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        await fn(userId)
        const data = await applyClassificationRules(userId)
        revalidatePath(LEDGER_PATH)
        return { success: true, data }
    } catch (error) {
        console.error(`[ledger:${label}]`, error)
        const message = error instanceof Error ? error.message : ""
        return { success: false, error: message || "保存に失敗しました" }
    }
}

export async function getRuleOverview(): Promise<RuleOverview | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadRuleOverview(userId)
}

export async function createRuleAction(input: RuleInput): Promise<RuleActionResult> {
    return runRule("createRule", async (userId) => {
        await createRule(userId, unwrapRule(input))
    })
}

export async function updateRuleAction(id: number, input: RuleInput): Promise<RuleActionResult> {
    return runRule("updateRule", async (userId) => {
        await updateRule(userId, id, unwrapRule(input))
    })
}

export async function deleteRuleAction(id: number): Promise<RuleActionResult> {
    return runRule("deleteRule", async (userId) => {
        await deleteRule(userId, id)
    })
}

export async function moveRuleAction(id: number, direction: "up" | "down"): Promise<RuleActionResult> {
    return runRule("moveRule", async (userId) => {
        await moveRule(userId, id, direction === "up" ? "up" : "down")
    })
}

/** 未分類の品目をAI（Jev）で分類する（#841）。分類ルールの画面のボタンから */
export async function classifyWithAiAction(): Promise<{ success: true; data: AiClassifyResult } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const data = await classifyUnclassifiedWithAi(userId)
        if (data.skipped) return { success: false, error: `AIのAPIキー（${llmCredentialName("classify")}）が設定されていません` }
        revalidatePath(LEDGER_PATH)
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:classifyWithAi]", error)
        return { success: false, error: error instanceof Error ? error.message : "AIでの分類に失敗しました" }
    }
}

/** 未分類の品目から、AI（Claude）に分類ルールを提案させる（#1123）。保存はせず、採用は `createRuleAction` で行う */
export async function suggestRulesAction(): Promise<{ success: true; data: RuleSuggestResult } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, data: await suggestClassificationRules(userId) }
    } catch (error) {
        console.error("[ledger:suggestRules]", error)
        return { success: false, error: error instanceof RuleSuggestError ? error.message : "ルールの提案に失敗しました" }
    }
}

/** AIの候補をまとめて採用する（#848）。候補の確認画面で選んだ品目だけを渡す */
export async function adoptAiSuggestionsAction(
    lineIds: number[]
): Promise<{ success: true; data: { adopted: number } } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Array.isArray(lineIds) || !lineIds.every((id) => Number.isInteger(id))) return { success: false, error: "品目の指定が正しくありません" }
        const data = await adoptAiSuggestions(userId, lineIds)
        revalidatePath(LEDGER_PATH)
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:adoptAiSuggestions]", error)
        return { success: false, error: error instanceof Error ? error.message : "候補の採用に失敗しました" }
    }
}

/** 取引編集で開いた未分類の品目に、Jevの候補を1件返す（#932）。保存はしない */
export async function suggestCategoryAction(
    input: DraftSubject
): Promise<{ success: true; data: { categoryId: number; label: string } | null } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 191) : null)
        if (input?.kind !== "EXPENSE" && input?.kind !== "INCOME") return { success: false, error: "種別が正しくありません" }
        if (!Number.isFinite(input.amount)) return { success: false, error: "金額が正しくありません" }
        const picked = await suggestCategoryForDraft(userId, {
            kind: input.kind,
            place: text(input.place),
            name: text(input.name),
            memo: text(input.memo),
            amount: Math.trunc(input.amount),
            accountId: Number.isInteger(input.accountId) ? input.accountId : null,
        })
        return { success: true, data: picked ? { categoryId: picked.id, label: picked.label } : null }
    } catch (error) {
        console.error("[ledger:suggestCategory]", error)
        return { success: false, error: error instanceof Error ? error.message : "候補の取得に失敗しました" }
    }
}

/** 手入力の「自動分類」ボタン（#2248）。ルール → 履歴 → Jev で品目ごとに決める。保存はしない */
export async function classifyDraftLinesAction(
    inputs: (DraftSubject & { singleLine: boolean })[]
): Promise<{ success: true; data: (number | null)[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > DRAFT_CLASSIFY_MAX) return { success: false, error: "品目の指定が正しくありません" }
        const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 191) : null)
        if (!inputs.every((i) => i?.kind === "EXPENSE" || i?.kind === "INCOME")) return { success: false, error: "種別が正しくありません" }
        if (!inputs.every((i) => Number.isFinite(i.amount))) return { success: false, error: "金額が正しくありません" }
        const data = await classifyDraftLines(
            userId,
            inputs.map((input) => ({
                kind: input.kind,
                place: text(input.place),
                name: text(input.name),
                memo: text(input.memo),
                amount: Math.trunc(input.amount),
                accountId: Number.isInteger(input.accountId) ? input.accountId : null,
                singleLine: input.singleLine === true,
            }))
        )
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:classifyDraftLines]", error)
        return { success: false, error: error instanceof Error ? error.message : "自動分類に失敗しました" }
    }
}

/** 「お店・相手」の候補。本人が以前登録したお店を、最近使った順に返す（#2112） */
export async function listPlaceSuggestionsAction(
    kind: "EXPENSE" | "INCOME"
): Promise<{ success: true; data: PlaceSuggestion[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (kind !== "EXPENSE" && kind !== "INCOME") return { success: false, error: "種別が正しくありません" }
        const rows = await prisma.ledgerEntry.groupBy({
            by: ["place"],
            // 照合待ちは反映待ちの取引と同じ支払いのことがあり、数えると回数が二重になる。残高の修正はお店ではない
            where: { userId, kind, place: { not: null }, status: { not: "MATCH_PENDING" }, origin: { not: "BALANCE_EDIT" } },
            _count: { _all: true },
            _max: { date: true },
        })
        return { success: true, data: mergePlaceRows(rows.map((r) => ({ place: r.place, count: r._count._all, lastDate: r._max.date }))) }
    } catch (error) {
        console.error("[ledger:listPlaceSuggestions]", error)
        return { success: false, error: "お店の候補の取得に失敗しました" }
    }
}

/** 保存する前の下見（#822） */
export async function previewRuleAction(
    input: RuleInput
): Promise<{ success: true; data: RulePreview } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, data: await previewRule(userId, unwrapRule(input)) }
    } catch (error) {
        console.error("[ledger:previewRule]", error)
        return { success: false, error: error instanceof Error ? error.message : "下見に失敗しました" }
    }
}

/** 「取り込み済みに当て直す」の確認用。何が変わるかを返すだけでDBは変えない（#1122） */
export async function previewApplyRulesAction(): Promise<{ success: true; data: ApplyRulesPreview } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, data: await previewApplyClassificationRules(userId) }
    } catch (error) {
        console.error("[ledger:previewApplyRules]", error)
        return { success: false, error: "変更内容の確認に失敗しました" }
    }
}

/** 「未分類をAIで分類」の確認用。AIで試す品目を返すだけで、AIは呼ばない（#1122） */
export async function previewAiTargetsAction(): Promise<{ success: true; data: AiClassifyTarget[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        // 確認したあとで失敗しないよう、実行と同じくキーが無ければここで止める
        if (!isLlmConfigured("classify")) return { success: false, error: `AIのAPIキー（${llmCredentialName("classify")}）が設定されていません` }
        return { success: true, data: await listAiClassifyTargets(userId) }
    } catch (error) {
        console.error("[ledger:previewAiTargets]", error)
        return { success: false, error: "対象の確認に失敗しました" }
    }
}

export async function applyRulesAction(): Promise<RuleActionResult> {
    return runRule("applyRules", async () => {})
}

function unwrapRule(input: RuleInput) {
    const parsed = parseRuleInput(input)
    if (!parsed.ok) throw new Error(parsed.error)
    return parsed.value
}

/* Zaim明細の取り込み（Issue #817） */

export async function getLedgerSyncStatus(): Promise<LedgerSyncStatusView | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadLedgerSyncStatus(userId)
}

/** カードの引き落とし予定と、引き落とし口座の残高の判定（#1141）。ホームの案内に使う */
export async function getCardWithdrawals(): Promise<CardWithdrawalView | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadCardWithdrawals(userId)
}

/** カード引き落としの確定額（#1446）を取り消し、推計の見込みへ戻す。ホームの案内の「見込みに戻す」（ホームと家計簿の口座タブ） */
export async function revertCardWithdrawalConfirmationAction(confirmationId: number): Promise<void> {
    const userId = await getCurrentUserId()
    if (!userId || !Number.isInteger(confirmationId)) return
    await deleteCardWithdrawalConfirmation(userId, { id: confirmationId })
    revalidatePath("/")
    revalidatePath(LEDGER_PATH)
}

/** カードの引き落とし日・引き落とし口座を、振替履歴から提案する（#1157）。保存はしない */
export async function suggestCardWithdrawalAction(cardId: number): Promise<CardWithdrawalSuggestionView | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    if (!Number.isInteger(cardId)) return { ok: false, reason: "notCard" }
    return loadCardWithdrawalSuggestion(userId, cardId)
}

/** 確認待ちの画面（/ledger/review）で口座を選ぶための、表示中の口座（#859） */
export async function getSelectableLedgerAccounts(): Promise<{ id: number; name: string; kind: string }[] | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    const state = await loadReceiptLedgerAccounts(userId)
    return state
}

export async function setSourceStartDateAction(date: string): Promise<LedgerActionResult> {
    return run("setSourceStartDate", async (userId) => {
        if (date !== "" && !isValidIsoDate(date)) throw new Error("日付が正しくありません")
        await setSourceStartDate(userId, date === "" ? null : date)
    })
}

type LedgerSyncCoreResult =
    | { success: true; message: string; status: string; added: number; updated: number; fetchedAt: string | null }
    | { success: false; error: string }

/** 「最初の取り込みをする」と「最新を取得」の共通の実体（Zaim → MEの順に両方を取り込む。Zaimを使う口座が無ければMEだけ。#2192）。Zaimの明細を読むので、Zaim連携を許可した利用者だけが使える（`lib/zaim-access.ts`） */
async function runLedgerSyncCore(options: { includeMf: boolean } = { includeMf: true }): Promise<LedgerSyncCoreResult> {
    try {
        const user = await getCurrentUser()
        if (!user) return { success: false, error: "ログインが必要です" }
        if (!isZaimAllowedEmail(user.email)) return { success: false, error: "Zaimからの取り込みは管理者のアカウントでのみ利用できます" }
        const usesZaim = await loadUsesZaimForLedger(user.id)
        if (!usesZaim && !options.includeMf) return { success: false, error: "Zaimから取り込む口座がありません" }
        const result = usesZaim ? await syncZaimLedger(user.id, { trigger: "MANUAL" }) : null
        revalidatePath(LEDGER_PATH)
        revalidatePath(DATA_FETCH_PATH)
        revalidatePath(ZAIM_REVIEW_PATH)
        // MEを取り込み元にした口座があれば続けて取り込む（#2130）。失敗してもZaimの取り込みは成功のまま返す
        let mf: Awaited<ReturnType<typeof syncMfLedger>> = null
        let mfError: string | null = null
        try {
            if (options.includeMf) mf = await syncMfLedger(user.id, { trigger: "MANUAL" })
        } catch (error) {
            console.error("[ledger:runLedgerSync] MEの取り込みに失敗しました", error)
            mfError = error instanceof Error ? error.message : "理由不明"
        }
        const mfMessage = mf ? ` / ME: ${mf.message}` : mfError ? ` / MEの取り込みに失敗しました（${mfError}）` : ""
        if (!result) {
            if (!mf) return { success: false, error: mfError ? `MEの取り込みに失敗しました（${mfError}）` : "取り込む口座がありません" }
            if (mf.status === "FAILED") return { success: false, error: mf.message }
            return { success: true, message: `ME: ${mf.message}`, status: mf.status, added: mf.added, updated: mf.updated, fetchedAt: null }
        }
        if (result.status === "FAILED") return { success: false, error: `${result.message}${mfMessage}` }
        // 続けてスマートレシート・Amazonの明細を取り込む（#1005）。失敗しても家計簿の取り込みは成功のまま返す
        let linked: string
        try {
            linked = describeLinkedReceiptSync(await syncLinkedReceipts(user.id, { aidePayload: result.aidePayload ?? undefined }))
        } catch (error) {
            console.error("[ledger:runLedgerSync] スマートレシート・Amazonの取り込みに失敗しました", error)
            linked = `スマートレシート・Amazonの取り込みに失敗しました（${error instanceof Error ? error.message : "理由不明"}）`
        }
        revalidatePath("/receipts")
        return {
            success: true,
            message: `${result.message}${mfMessage} / ${linked}`,
            status: result.status,
            added: result.added + (mf?.added ?? 0),
            updated: result.updated + (mf?.updated ?? 0),
            fetchedAt: pickAideFetchedAt(result.aidePayload?.body),
        }
    } catch (error) {
        console.error("[ledger:runLedgerSync]", error)
        return { success: false, error: error instanceof Error ? error.message : "取り込みに失敗しました" }
    }
}

export type LedgerSourceSyncResult =
    /** `skipped` は、取り込み元の明細が古いなどで何も取り込まなかったとき */
    { success: true; message: string; skipped: boolean } | { success: false; error: string }

/** 「明細の取り込み」の「最初の取り込みをする」。Zaim・MEの両方を取り込む */
export async function runLedgerSyncAction(): Promise<LedgerSourceSyncResult> {
    const result = await runLedgerSyncCore()
    return result.success ? { success: true, message: result.message, skipped: result.status === "SKIPPED" } : result
}

/** データ取得画面の「Zaimを取り込む」の家計簿ぶん。MEは取り込まない */
export async function runZaimLedgerSyncAction(): Promise<LedgerSourceSyncResult> {
    const result = await runLedgerSyncCore({ includeMf: false })
    return result.success ? { success: true, message: result.message, skipped: result.status === "SKIPPED" } : result
}

/** データ取得画面の「MEを取り込む」の家計簿ぶん。Zaimとスマートレシート・Amazonは取り込まない */
export async function runMfLedgerSyncAction(): Promise<LedgerSourceSyncResult> {
    try {
        const user = await getCurrentUser()
        if (!user) return { success: false, error: "ログインが必要です" }
        if (!isZaimAllowedEmail(user.email)) return { success: false, error: "MEからの取り込みは管理者のアカウントでのみ利用できます" }
        const result = await syncMfLedger(user.id, { trigger: "MANUAL" })
        if (!result) return { success: false, error: "MEを取り込み元にした口座がありません" }
        revalidatePath(LEDGER_PATH)
        revalidatePath(DATA_FETCH_PATH)
        revalidatePath(ZAIM_REVIEW_PATH)
        if (result.status === "FAILED") return { success: false, error: result.message }
        return { success: true, message: result.message, skipped: result.status === "SKIPPED" }
    } catch (error) {
        console.error("[ledger:runMfLedgerSync]", error)
        return { success: false, error: error instanceof Error ? error.message : "取り込みに失敗しました" }
    }
}

/** Zaim新着の確認画面の「最新を取得」（#1468）。件数・AIDEの巡回時刻も返す */
export async function fetchLatestZaimAction(): Promise<LedgerSyncCoreResult> {
    return runLedgerSyncCore()
}

/** Zaim新着の確認画面の表示用。ボタンを出してよいかと、最後の取り込み時刻・そのときAIDEがZaimを読んだ時刻（DBのみ。AIDEへは通信しない） */
export async function getZaimReviewMeta(): Promise<{ canFetch: boolean; lastSyncAt: string | null; lastAideFetchedAt: string | null }> {
    const user = await getCurrentUser()
    if (!user) return { canFetch: false, lastSyncAt: null, lastAideFetchedAt: null }
    const last = await loadLastLedgerSync(user.id)
    return { canFetch: isZaimAllowedEmail(user.email), lastSyncAt: last.at, lastAideFetchedAt: last.aideFetchedAt }
}

export type ZaimRefetchJobResult =
    | { success: true; jobId: string; status: "running" | "succeeded"; fetchedAt: string | null }
    | { success: false; error: string }

/** 取り直し（#1668）の利用者の確認。Zaimの明細を読むので、Zaim連携を許可した利用者だけが使える */
async function checkZaimRefetchUser(): Promise<string | null> {
    const user = await getCurrentUser()
    if (!user) return "ログインが必要です"
    if (!isZaimAllowedEmail(user.email)) return "Zaimからの取り込みは管理者のアカウントでのみ利用できます"
    return null
}

function toRefetchResult(job: ZaimMoneyListRefreshJob): ZaimRefetchJobResult {
    if (job.status === "failed") return { success: false, error: job.failure?.message ?? "Zaimからの取り直しに失敗しました" }
    return { success: true, jobId: job.jobId, status: job.status, fetchedAt: job.fetchedAt }
}

function refetchError(error: unknown): ZaimRefetchJobResult {
    if (error instanceof ZaimRefreshError) return { success: false, error: error.failure.message }
    console.error("[ledger:zaimRefetch]", error)
    return { success: false, error: error instanceof Error ? error.message : "Zaimからの取り直しに失敗しました" }
}

/**
 * Zaim新着の確認画面の「Zaimから取り直す」（#1668）。AIDEへZaimの明細一覧をその場で読み直させる（aide#863）。
 * **受け付けただけで、読み直しも取り込みもまだ。** 画面は `getZaimRefetchJobAction` で状態を読み、成功したら
 * `fetchLatestZaimAction` で取り込む（1〜3分かかるため、1つのリクエストで待ち切らない）。
 * 依頼には `AIDE_ZAIM_WRITE_SECRET`、そのあとの取り込みには `AIDE_READ_SECRET` が要るので、両方そろっていなければ依頼しない
 */
export async function startZaimRefetchAction(): Promise<ZaimRefetchJobResult> {
    try {
        const denied = await checkZaimRefetchUser()
        if (denied) return { success: false, error: denied }
        if (!(await getZaimWebWriteConfig())) return { success: false, error: "AIDEへの依頼が設定されていません（AIDE_ZAIM_WRITE_SECRET）" }
        if (!(await isZaimAideConfigured())) return { success: false, error: "AIDEから明細を読む設定がありません（AIDE_READ_SECRET）" }
        return toRefetchResult(await requestMoneyListRefresh())
    } catch (error) {
        return refetchError(error)
    }
}

/** 「Zaimから取り直す」の状態を読む。`succeeded` ならAIDEのキャッシュは書き換わっている（取り込みはまだ） */
export async function getZaimRefetchJobAction(jobId: string): Promise<ZaimRefetchJobResult> {
    try {
        const denied = await checkZaimRefetchUser()
        if (denied) return { success: false, error: denied }
        if (typeof jobId !== "string" || !/^[\w-]{1,100}$/.test(jobId)) return { success: false, error: "指定が正しくありません" }
        return toRefetchResult(await fetchMoneyListRefreshJob(jobId))
    } catch (error) {
        return refetchError(error)
    }
}

export async function resolveChangedRecordAction(recordId: number, choice: string): Promise<LedgerActionResult> {
    return run("resolveChangedRecord", (userId) => resolveChangedRecord(userId, recordId, choice === "source" ? "source" : "keep"))
}

export async function resolveDuplicateRecordAction(recordId: number, choice: string): Promise<LedgerActionResult> {
    return run("resolveDuplicateRecord", (userId) => resolveDuplicateRecord(userId, recordId, choice === "separate" ? "separate" : "same"))
}

export async function resolveMissingRecordAction(recordId: number, choice: string): Promise<LedgerActionResult> {
    return run("resolveMissingRecord", (userId) =>
        resolveMissingRecord(userId, recordId, choice === "delete" ? "delete" : choice === "exclude" ? "exclude" : "keep")
    )
}

/* 家計の分析（Issue #821） */

export async function getHouseholdAnalysis(
    offset = 0,
    excludeWork = false,
    unit: AnalysisUnit = "month"
): Promise<HouseholdAnalysis | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadHouseholdAnalysis(userId, offset, excludeWork === true, unit)
}

/** 家計簿「見直し」タブの支出の見直し（#2028） */
export async function getSpendingReview(): Promise<SpendingReviewData | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadSpendingReview(userId)
}

/** 家計簿「見直し」タブの詳細（#1757）。`topKey` は大分類の id か未分類の "none" */
export async function getCategoryDetail(topKey: string, kind: "expense" | "income"): Promise<CategoryDetail | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    if (typeof topKey !== "string" || !/^(\d+|none)$/.test(topKey)) return null
    return loadCategoryDetail(userId, topKey, kind === "income" ? "income" : "expense")
}

/* レシート・メールを家計簿へ（Issue #818） */

/** 付けるときの画面からの指定（#947）。項目ごとの「変更する」と、プレビューを開いた時点の取引の更新時刻 */
export type AttachRequest = { select?: Partial<AttachSelection>; expectedUpdatedAt?: string }

function parseAttachRequest(value: AttachRequest | undefined): AttachOptions {
    if (!value || typeof value !== "object") return {}
    const expected = typeof value.expectedUpdatedAt === "string" && Number.isFinite(new Date(value.expectedUpdatedAt).getTime()) ? value.expectedUpdatedAt : undefined
    return { select: parseSelection(value.select), ...(expected ? { expectedUpdatedAt: expected } : {}) }
}

/** 付ける前の変更プレビュー。付けられない組なら理由を返す。`accountId` はレシート詳細から付けるときの支払い口座 */
export async function getAttachPreviewAction(
    entryId: number,
    receiptId: number,
    accountId: number | null = null
): Promise<{ success: true; data: AttachPreviewView } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Number.isInteger(entryId) || !Number.isInteger(receiptId)) return { success: false, error: "指定が正しくありません" }
        return { success: true, data: await loadAttachPreview(userId, entryId, receiptId, Number.isInteger(accountId) ? accountId : null) }
    } catch (error) {
        console.error("[ledger:attachPreview]", error)
        return { success: false, error: error instanceof Error ? error.message : "変更内容を読めませんでした" }
    }
}

/** 取引に付いているレシート・メール（取引の編集画面に出す） */
export async function getLinkedReceiptsAction(entryId: number): Promise<LinkedReceiptView[]> {
    const userId = await getCurrentUserId()
    if (!userId || !Number.isInteger(entryId)) return []
    return loadLinkedReceipts(userId, entryId)
}

export type ReceiptLedgerState = Awaited<ReturnType<typeof loadReceiptLedgerState>>

export async function getReceiptLedgerStateAction(receiptId: number): Promise<ReceiptLedgerState | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadReceiptLedgerState(userId, receiptId)
}

/** `accountId` が null なら「あとで決める（カード明細と照合）」（#859）。`split` は支払いを複数の口座に分ける指定（#1694） */
export async function registerReceiptToLedgerAction(
    receiptId: number,
    accountId: number | null,
    targetEntryId?: number,
    attach?: AttachRequest,
    split?: { payments: { accountId: number; amount: number }[]; later: boolean } | null,
    pointEarnings?: { accountId: number; points: string }[]
): Promise<{ success: true; data: RegisterResult } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const points = parsePointEarnings(pointEarnings, "EXPENSE")
        if (!points.ok) return { success: false, error: points.error }
        const data = await registerReceiptToLedger(
            userId,
            receiptId,
            accountId,
            targetEntryId,
            parseAttachRequest(attach),
            split && Array.isArray(split.payments) ? { payments: split.payments, later: split.later === true } : null,
            points.value ?? []
        )
        revalidatePath(LEDGER_PATH, "layout")
        revalidatePath("/receipts")
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:registerReceipt]", error)
        return { success: false, error: error instanceof Error ? error.message : "登録に失敗しました" }
    }
}

export async function unregisterReceiptFromLedgerAction(receiptId: number): Promise<LedgerActionResult> {
    return run("unregisterReceipt", async (userId) => {
        await unregisterReceiptFromLedger(userId, receiptId)
        revalidatePath("/receipts")
    })
}

export async function resolveMatchPendingAction(entryId: number, choice: string): Promise<LedgerActionResult> {
    return run("resolveMatchPending", (userId) =>
        resolveMatchPending(userId, entryId, choice === "separate" ? "separate" : Number(choice))
    )
}

/** 照合待ちのカード明細の候補から「違う」と言った取引を外す（#859） */
export async function rejectMatchCandidateAction(entryId: number, candidateId: number): Promise<LedgerActionResult> {
    return run("rejectMatchCandidate", (userId) => rejectMatchCandidate(userId, entryId, candidateId))
}

/** 一致の度合いが高い組をまとめて確定する（#859）。確定した件数を返す */
export async function resolveMatchPendingBulkAction(
    pairs: { entryId: number; candidateId: number }[]
): Promise<{ success: true; count: number } | { success: false; error: string }> {
    let count = 0
    const result = await run("resolveMatchPendingBulk", async (userId) => {
        count = await resolveMatchPendingBulk(
            userId,
            (Array.isArray(pairs) ? pairs : []).filter((p) => Number.isInteger(p?.entryId) && Number.isInteger(p?.candidateId))
        )
    })
    return result.success ? { success: true, count } : result
}

/** 口座未定のままカード明細が届かない反映待ちを片付ける（#859）。choice: 口座id / "cash" / "cancel" */
export async function settleUnassignedPendingAction(entryId: number, choice: string): Promise<LedgerActionResult> {
    return run("settleUnassignedPending", (userId) =>
        settleUnassignedPending(userId, entryId, choice === "cash" || choice === "cancel" ? choice : { account: Number(choice) })
    )
}

/* 確定済みのカード明細から、レシート・メールを付ける（Issue #912） */

function parseCandidateRef(ref: StatementCandidateRef): StatementCandidateRef {
    if ((ref?.type !== "receipt" && ref?.type !== "pending" && ref?.type !== "part") || !Number.isInteger(ref?.id)) throw new Error("候補の指定が正しくありません")
    return { type: ref.type, id: ref.id }
}

/** 取引の画面の「レシート・メールを付ける」。対象外のカード明細なら null。`wide` は「条件を広げて探す」 */
export async function getStatementCandidatesAction(entryId: number, wide: boolean): Promise<StatementCandidatesView | null> {
    const userId = await getCurrentUserId()
    if (!userId || !Number.isInteger(entryId)) return null
    return loadStatementCandidates(userId, entryId, wide === true)
}

/** 反映待ちの取引の画面の「この支払いに紐付ける」に出すカード明細（#1738）。対象外の取引なら null。`wide` は「条件を広げて探す」 */
export async function getPendingStatementCandidatesAction(entryId: number, wide: boolean): Promise<PendingStatementCandidateView[] | null> {
    const userId = await getCurrentUserId()
    if (!userId || !Number.isInteger(entryId)) return null
    return loadPendingStatementCandidates(userId, entryId, wide === true)
}

/** 明細一覧の「レシート候補 N」。取引の id → 候補の件数（候補の無い取引は含まない） */
export async function getStatementCandidateCounts(entryIds: number[]): Promise<Record<number, number>> {
    const userId = await getCurrentUserId()
    if (!userId) return {}
    const ids = (Array.isArray(entryIds) ? entryIds : []).filter((id) => Number.isInteger(id))
    return Object.fromEntries(await countStatementCandidates(userId, ids))
}

/** 「Zaimの確認」の紐付け候補に出す「レシートを付けられそうなカード明細」（#912・#1480） */
export async function getStatementSuggestions(): Promise<StatementCandidatesView[] | null> {
    const userId = await getCurrentUserId()
    if (!userId) return null
    return loadStatementSuggestions(userId)
}

export async function attachToStatementAction(entryId: number, ref: StatementCandidateRef, attach?: AttachRequest): Promise<LedgerActionResult> {
    return run("attachToStatement", async (userId) => {
        await attachToStatement(userId, entryId, parseCandidateRef(ref), parseAttachRequest(attach))
        revalidatePath("/receipts", "layout")
    })
}

export async function rejectStatementCandidateAction(entryId: number, ref: StatementCandidateRef): Promise<LedgerActionResult> {
    return run("rejectStatementCandidate", (userId) => rejectStatementCandidate(userId, entryId, parseCandidateRef(ref)))
}

/* 取引にサブスクを紐付ける（Issue #946）。印を付けるだけで、取引の金額・日付・品目は変えない */

function parseSubscriptionId(id: number): number {
    if (!Number.isInteger(id)) throw new Error("定期払いの指定が正しくありません")
    return id
}

/** 取引の画面の「この支払いに紐付ける」に出すサブスクの候補・紐付け済み。対象外の取引なら null */
export async function getSubscriptionLinkStateAction(entryId: number, wide: boolean): Promise<LedgerSubscriptionState | null> {
    const userId = await getCurrentUserId()
    if (!userId || !Number.isInteger(entryId)) return null
    return loadSubscriptionLinkState(userId, entryId, wide === true)
}

/** 紐付ける前の変更プレビュー（Issue #957）。何も書き換えない */
export async function getSubscriptionAttachPreviewAction(
    entryId: number,
    subscriptionId: number
): Promise<{ success: true; data: SubscriptionAttachPreviewView } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Number.isInteger(entryId) || !Number.isInteger(subscriptionId)) return { success: false, error: "指定が正しくありません" }
        return { success: true, data: await loadSubscriptionAttachPreview(userId, entryId, subscriptionId) }
    } catch (error) {
        console.error("[ledger:subscriptionAttachPreview]", error)
        return { success: false, error: error instanceof Error ? error.message : "変更内容を読めませんでした" }
    }
}

/** `request` は項目ごとの「変更する」と、プレビューを開いた時点の取引の更新時刻（無ければ既定に従う） */
export async function linkSubscriptionAction(
    entryId: number,
    subscriptionId: number,
    request?: { select?: Partial<SubscriptionAttachSelection>; expectedUpdatedAt?: string }
): Promise<LedgerActionResult> {
    const expected =
        typeof request?.expectedUpdatedAt === "string" && Number.isFinite(new Date(request.expectedUpdatedAt).getTime()) ? request.expectedUpdatedAt : undefined
    return run("linkSubscription", (userId) =>
        linkSubscriptionToEntry(userId, entryId, parseSubscriptionId(subscriptionId), {
            select: parseSubscriptionSelection(request?.select),
            ...(expected ? { expectedUpdatedAt: expected } : {}),
        })
    )
}

/** まとめて請求されたカード明細を、定期払いごとの支出に分けて紐付ける（Issue #2003） */
export async function splitEntryBySubscriptionsAction(
    entryId: number,
    parts: Array<{ subscriptionId: number; amount: number }>,
    request?: { expectedUpdatedAt?: string }
): Promise<LedgerActionResult> {
    const expected =
        typeof request?.expectedUpdatedAt === "string" && Number.isFinite(new Date(request.expectedUpdatedAt).getTime()) ? request.expectedUpdatedAt : undefined
    return run("splitEntryBySubscriptions", (userId) => {
        if (!Number.isInteger(entryId) || !Array.isArray(parts)) throw new Error("指定が正しくありません")
        const cleaned = parts.map((p) => ({ subscriptionId: parseSubscriptionId(p?.subscriptionId), amount: Number(p?.amount) }))
        return splitEntryBySubscriptions(userId, entryId, cleaned, expected ? { expectedUpdatedAt: expected } : {})
    })
}

export async function unlinkSubscriptionAction(entryId: number): Promise<LedgerActionResult> {
    return run("unlinkSubscription", (userId) => unlinkSubscriptionFromEntry(userId, entryId))
}

export async function rejectSubscriptionCandidateAction(entryId: number, subscriptionId: number): Promise<LedgerActionResult> {
    return run("rejectSubscriptionCandidate", (userId) => rejectSubscriptionCandidate(userId, entryId, parseSubscriptionId(subscriptionId)))
}

/** 返金元の候補（#1259）。何も書き換えない */
export async function getRefundCandidatesAction(input: {
    entryId: number | null
    date: string
    place: string
    amount: number
    query: string
}): Promise<{ success: true; data: RefundCandidateView[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (typeof input.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { success: false, error: "日付が正しくありません" }
        const amount = Number(input.amount)
        if (!Number.isInteger(amount) || amount <= 0) return { success: false, error: "返金額が正しくありません" }
        const entryId = input.entryId != null && Number.isInteger(input.entryId) ? input.entryId : null
        const data = await loadRefundCandidates(userId, {
            entryId,
            date: input.date,
            place: typeof input.place === "string" ? input.place : null,
            amount,
            query: typeof input.query === "string" ? input.query : "",
        })
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:refundCandidates]", error)
        return { success: false, error: "候補を読めませんでした" }
    }
}

/** 支払いへ紐づける「先に受け取った分」の候補（#1661）。何も書き換えない */
export async function getReceiptCandidatesAction(input: {
    paymentId: number
    query: string
}): Promise<{ success: true; data: ReceiptCandidateView[] } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        if (!Number.isInteger(input.paymentId) || input.paymentId <= 0) return { success: false, error: "取引の指定が正しくありません" }
        const data = await loadReceiptCandidates(userId, { paymentId: input.paymentId, query: typeof input.query === "string" ? input.query : "" })
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:receiptCandidates]", error)
        return { success: false, error: "候補を読めませんでした" }
    }
}

function parseEntryIdPair(paymentId: number, receiptId: number): void {
    if (!Number.isInteger(paymentId) || paymentId <= 0 || !Number.isInteger(receiptId) || receiptId <= 0) throw new Error("取引の指定が正しくありません")
}

/** 先に受け取った分を支払いへ紐づける（#1661） */
export async function linkReceiptToPaymentAction(paymentId: number, receiptId: number): Promise<LedgerActionResult> {
    return run("linkReceipt", (userId) => {
        parseEntryIdPair(paymentId, receiptId)
        return linkReceiptToPayment(userId, paymentId, receiptId)
    })
}

/** 支払いから受け取りの紐づけを外す（#1661） */
export async function unlinkReceiptFromPaymentAction(paymentId: number, receiptId: number): Promise<LedgerActionResult> {
    return run("unlinkReceipt", (userId) => {
        parseEntryIdPair(paymentId, receiptId)
        return unlinkReceiptFromPayment(userId, paymentId, receiptId)
    })
}

/* Zaim CSVからの移行（Issue #820） */

async function readCsvFile(formData: FormData): Promise<{ bytes: Uint8Array; fileName: string }> {
    const file = formData.get("file")
    if (!(file instanceof File) || file.size === 0) throw new Error("CSVファイルを選んでください")
    if (file.size > 7 * 1024 * 1024) throw new Error("ファイルが大きすぎます（7MBまで）。期間を分けて書き出してください")
    return { bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name }
}

export async function previewZaimCsvAction(
    formData: FormData
): Promise<{ success: true; data: CsvPreview } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const { bytes, fileName } = await readCsvFile(formData)
        return { success: true, data: await previewZaimCsv(userId, bytes, fileName) }
    } catch (error) {
        console.error("[ledger:previewCsv]", error)
        return { success: false, error: error instanceof Error ? error.message : "CSVを読めませんでした" }
    }
}

export async function importZaimCsvAction(
    formData: FormData
): Promise<{ success: true; data: CsvImportResult } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const { bytes, fileName } = await readCsvFile(formData)
        const data = await importZaimCsv(userId, bytes, fileName)
        revalidatePath(LEDGER_PATH)
        revalidatePath(DATA_FETCH_PATH)
        return { success: true, data }
    } catch (error) {
        console.error("[ledger:importCsv]", error)
        return { success: false, error: error instanceof Error ? error.message : "取り込みに失敗しました" }
    }
}

export async function getImportBatches(): Promise<ImportBatchView[]> {
    const userId = await getCurrentUserId()
    if (!userId) return []
    return listImportBatches(userId)
}

export async function undoImportBatchAction(batchId: number): Promise<LedgerActionResult> {
    return run("undoImportBatch", async (userId) => {
        await undoImportBatch(userId, batchId)
    })
}

/** 取り込み済みの、同額で増減が逆の残高調整の組（差し引きゼロ）の候補（#1028） */
export async function getOffsettingAdjustmentCandidatesAction(): Promise<
    { success: true; data: OffsettingAdjustmentCandidate[] } | { success: false; error: string }
> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        return { success: true, data: await findOffsettingAdjustmentCandidates(userId) }
    } catch (error) {
        console.error("[ledger:offsettingAdjustments]", error)
        return { success: false, error: "候補を探せませんでした" }
    }
}

export async function deleteOffsettingAdjustmentPairsAction(
    decreaseIds: number[]
): Promise<{ success: true; deleted: number } | { success: false; error: string }> {
    try {
        const userId = await getCurrentUserId()
        if (!userId) return { success: false, error: "ログインが必要です" }
        const ids = parseIdList(decreaseIds)
        const deleted = await deleteOffsettingAdjustmentPairs(userId, ids)
        revalidatePath(LEDGER_PATH, "layout")
        return { success: true, deleted }
    } catch (error) {
        console.error("[ledger:deleteOffsettingAdjustments]", error)
        return { success: false, error: error instanceof Error ? error.message : "削除に失敗しました" }
    }
}
