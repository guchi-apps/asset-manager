/**
 * 自動取得の結果をDBへ残し、画面から読み出す（Issue #269）。
 *
 * 結果はこれまでVPSのPM2ログと、異常時だけ飛ぶ通知にしか残っておらず、
 * 「何が反映され、何が反映されなかったか」を後から画面で追えなかった。
 *
 * **記録は表示のためだけのもので、取得・保存の成否を左右しない。** 記録に失敗しても
 * 呼び出し元を止めない（毎晩の定期実行を、ログの書き込み失敗で落とさない）。
 * 表示用の整形は `lib/data-fetch-view.ts`（純粋関数）にある。
 */

import { prisma } from "@/lib/prisma"
import { hasZaimValuationTargets } from "@/lib/zaim-usage"
import {
    applySettledSkips,
    isAlreadyRecordedItem,
    isHandledSkippedItem,
    isValuationJob,
    resolveDataFetchStatus,
    resolveDataFetchTrigger,
    type DataFetchJobKey,
    type DataFetchOutcomeKey,
    type DataFetchStatusKey,
    type DataFetchTriggerKey,
} from "@/lib/data-fetch-view"
import { excludeLedgerManagedUnmatched, type LedgerAccountNameRef } from "@/lib/data-fetch-unmatched"
import { LEDGER_PROVIDERS } from "@/lib/ledger-sources/mapping"

/**
 * 記録を残す期間。毎晩2本×明細数ぶん増えるため、際限なく貯めない。
 * 画面の履歴が見るのは直近30日で、それより手前は原因を追うための余裕。
 */
export const DATA_FETCH_RUN_RETENTION_DAYS = 90

/** 画面の履歴に出す実行の件数。1日2本なので30日ぶんに少し余裕を持たせる。 */
export const DATA_FETCH_HISTORY_LIMIT = 80

export interface DataFetchItemInput {
    outcome: DataFetchOutcomeKey
    /** 反映先の名前（カテゴリ名） */
    label: string
    /** 反映元の名前（Zaimの表示名） */
    source?: string | null
    amount?: number | null
    previousValue?: number | null
    recordDay?: string | null
    reason?: string | null
    detail?: string | null
    /** 対象のカテゴリ（Zaimの反映・見送り）。画面から見送りを片付けるのに使う（#1724） */
    categoryId?: number | null
}

export interface RecordDataFetchRunInput {
    userId: string
    job: DataFetchJobKey
    startedAt: Date
    /** 何日ぶんとして取得したか（JSTの `YYYY-MM-DD`）。Zaimは巡回日。 */
    targetDay?: string | null
    /** 取得元の状態を一行で（例: AIDEの巡回時刻）。 */
    sourceLabel?: string | null
    /** 実行全体の結果。見送った・失敗した場合はその理由。 */
    message?: string | null
    /**
     * 取得元が古い・空だったため、保存に進まずに終えたか。
     * 「1件も反映できなかった」とは原因が違うため、状態を分けて残す。
     */
    nothingSaved?: boolean
    /**
     * 実行のきっかけ。省略すると起動時刻とPM2の有無から決める（#276）。
     * デプロイ直後の1回を「今日の定期実行」として画面に出さないために持つ。
     */
    trigger?: DataFetchTriggerKey
    items: DataFetchItemInput[]
}

function countItems(items: DataFetchItemInput[]) {
    return {
        reflected: items.filter((item) => item.outcome === "REFLECTED").length,
        skipped: items.filter((item) => item.outcome === "SKIPPED").length,
        unmatched: items.filter((item) => item.outcome === "UNMATCHED").length,
        failed: items.filter((item) => item.outcome === "FAILED").length,
    }
}

/**
 * 実行1回ぶんの結果を記録する。**例外を投げない。**
 *
 * 呼び出し元は毎晩の定期実行で、確認する人がいない。記録できなかったことを理由に
 * 保存済みの評価額まで失うほうが損なので、失敗はログに出して握りつぶす。
 */
export async function recordDataFetchRun(input: RecordDataFetchRunInput): Promise<void> {
    const counts = countItems(input.items)
    // MEにはZaimで受け持つ口座もすべて並ぶので、未対応は一覧に残すだけで件数・状態に数えない（#2129）
    if (input.job === "MF_VALUATION") counts.unmatched = 0
    const status: DataFetchStatusKey = resolveDataFetchStatus(counts, {
        nothingSaved: input.nothingSaved,
    })
    const trigger: DataFetchTriggerKey =
        input.trigger ??
        resolveDataFetchTrigger({
            job: input.job,
            at: input.startedAt,
            underPm2: Boolean(process.env.pm_id),
        })

    try {
        await prisma.dataFetchRun.create({
            data: {
                userId: input.userId,
                job: input.job,
                status,
                trigger,
                startedAt: input.startedAt,
                finishedAt: new Date(),
                targetDay: input.targetDay ?? null,
                sourceLabel: input.sourceLabel ?? null,
                message: input.message ?? null,
                ...counts,
                items: {
                    create: input.items.map((item, index) => ({
                        order: index,
                        outcome: item.outcome,
                        label: item.label,
                        source: item.source ?? null,
                        amount: item.amount ?? null,
                        previousValue: item.previousValue ?? null,
                        recordDay: item.recordDay ?? null,
                        reason: item.reason ?? null,
                        detail: item.detail ?? null,
                        categoryId: item.categoryId ?? null,
                    })),
                },
            },
        })

        await pruneDataFetchRuns(input.userId)
    } catch (error) {
        console.error("取得結果の記録に失敗しました（取得そのものには影響しません）", error)
    }
}

/**
 * 保持期間を過ぎた記録を消す。
 *
 * `relationMode = "prisma"` のため外部キーが張られておらず、実行を消しても明細は
 * DB側では消えない。明細を先に消してから実行を消す。
 */
export async function pruneDataFetchRuns(userId: string, now = new Date()): Promise<number> {
    const threshold = new Date(now.getTime() - DATA_FETCH_RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000)
    const expired = await prisma.dataFetchRun.findMany({
        where: { userId, startedAt: { lt: threshold } },
        select: { id: true },
    })
    if (expired.length === 0) return 0

    const ids = expired.map((run) => run.id)
    await prisma.dataFetchItem.deleteMany({ where: { runId: { in: ids } } })
    await prisma.dataFetchRun.deleteMany({ where: { id: { in: ids } } })
    return ids.length
}

/**
 * 画面へ渡す形。Dateではなく ISO8601 の文字列で持つ
 * （表示はクライアント側の純粋関数がJSTへ畳むため、Dateのまま渡す必要が無い）。
 */
export interface DataFetchItemView {
    id: number
    outcome: DataFetchOutcomeKey
    label: string
    source: string | null
    amount: number | null
    previousValue: number | null
    recordDay: string | null
    reason: string | null
    detail: string | null
    /** 対象のカテゴリ。#1724 より前の記録は null */
    categoryId: number | null
    /** 画面から記録・後始末した時刻（ISO8601）。未対応なら null */
    resolvedAt: string | null
}

export interface DataFetchRunView {
    id: number
    job: DataFetchJobKey
    status: DataFetchStatusKey
    trigger: DataFetchTriggerKey
    startedAt: string
    finishedAt: string | null
    targetDay: string | null
    sourceLabel: string | null
    message: string | null
    reflected: number
    skipped: number
    unmatched: number
    failed: number
    /**
     * 見送りのうち、同じ値がその日に記録済みだったもの（#1227）。`skipped` からは除いてある。
     * 記録には無い表示用の件数で、Zaim取得以外は常に0
     */
    alreadyRecorded: number
    /** 見送りのうち、画面の操作で片付けたもの（#1767）。`skipped` からは除いてある。Zaim取得以外は常に0 */
    resolved: number
}

export interface DataFetchRunDetail extends DataFetchRunView {
    items: DataFetchItemView[]
}

type RunRow = {
    id: number
    job: string
    status: string
    trigger: string
    startedAt: Date
    finishedAt: Date | null
    targetDay: string | null
    sourceLabel: string | null
    message: string | null
    reflected: number
    skipped: number
    unmatched: number
    failed: number
}

function toRunView(run: RunRow): DataFetchRunView {
    return {
        id: run.id,
        job: run.job as DataFetchJobKey,
        status: run.status as DataFetchStatusKey,
        trigger: run.trigger as DataFetchTriggerKey,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        targetDay: run.targetDay,
        sourceLabel: run.sourceLabel,
        message: run.message,
        reflected: run.reflected,
        skipped: run.skipped,
        unmatched: run.unmatched,
        failed: run.failed,
        alreadyRecorded: 0,
        resolved: 0,
    }
}

/** 明細つきの実行を画面の形へ。同じ値で記録済み・片付け済みの見送りを数え直す（#1227・#1767） */
function toRunDetail(run: RunRow & { items: Parameters<typeof toItemView>[0][] }): DataFetchRunDetail {
    const items = run.items.map(toItemView)
    return {
        ...applySettledSkips(toRunView(run), {
            alreadyRecorded: items.filter(isAlreadyRecordedItem).length,
            resolved: items.filter(isHandledSkippedItem).length,
        }),
        items,
    }
}

/**
 * ジョブごとの最新の実行。まだ一度も動いていないジョブは含まれない。
 *
 * **拾うのは定期実行ぶんだけ**（#276）。デプロイ直後の1回は前回の巡回結果を読むため
 * ほぼ必ず反映0件で終わり、これを最新として出すと「今日は何も反映されていない」と読める。
 * まだ定期実行が一度も走っていない場合だけ、直近の実行（デプロイ直後・手動）へ落とす。
 * 画面はそのとき `trigger` のバッジで理由を出す。
 */
export async function getLatestDataFetchRuns(userId: string): Promise<DataFetchRunDetail[]> {
    // 使う資産が無くなった取得元は、残っている過去の実行を出さない（ホームの警告も消す）
    const usesZaim = await hasZaimValuationTargets(userId)
    const usesMoneyForward =
        (await prisma.category.count({
            where: { userId, isValuationTarget: true, valuationSource: "MONEYFORWARD" },
        })) > 0
    const jobs: DataFetchJobKey[] = [
        ...(usesZaim ? (["ZAIM_VALUATION"] as const) : []),
        ...(usesMoneyForward ? (["MF_VALUATION"] as const) : []),
        "RECURRING_DEPOSIT",
    ]

    const runs = await Promise.all(
        jobs.map(async (job) => {
            const include = { items: { orderBy: { order: "asc" as const } } }
            const scheduled = await prisma.dataFetchRun.findFirst({
                where: { userId, job, trigger: "SCHEDULED" },
                orderBy: { startedAt: "desc" },
                include,
            })
            if (scheduled) return scheduled

            return prisma.dataFetchRun.findFirst({
                where: { userId, job },
                orderBy: { startedAt: "desc" },
                include,
            })
        })
    )

    const found = runs.flatMap((run) =>
        run ? [toRunDetail(run)] : []
    )
    const accounts = await loadLedgerAccountNames(userId)
    return found.map((run) =>
        excludeLedgerManagedUnmatched(
            run,
            run.items.filter((item) => item.outcome === "UNMATCHED").map((item) => item.label),
            accounts
        )
    )
}

/** 家計簿の口座ごとに、口座名の対応でその口座へ対応付けたZaimの口座名を集める（#964） */
export async function loadLedgerAccountNames(userId: string): Promise<LedgerAccountNameRef[]> {
    const [accounts, mappings] = await Promise.all([
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, name: true },
            orderBy: [{ order: "asc" }, { id: "asc" }],
        }),
        prisma.ledgerSourceAccountMapping.findMany({
            where: { userId, provider: { in: [...LEDGER_PROVIDERS] }, target: "ACCOUNT", accountId: { not: null } },
            select: { externalName: true, accountId: true },
        }),
    ])
    return accounts.map((account) => ({
        name: account.name,
        zaimNames: mappings.filter((m) => m.accountId === account.id).map((m) => m.externalName),
    }))
}

function toItemView(item: {
    id: number
    outcome: string
    label: string
    source: string | null
    amount: number | null
    previousValue: number | null
    recordDay: string | null
    reason: string | null
    detail: string | null
    categoryId: number | null
    resolvedAt: Date | null
}): DataFetchItemView {
    return {
        id: item.id,
        outcome: item.outcome as DataFetchOutcomeKey,
        label: item.label,
        source: item.source,
        amount: item.amount,
        previousValue: item.previousValue,
        recordDay: item.recordDay,
        reason: item.reason,
        detail: item.detail,
        categoryId: item.categoryId,
        resolvedAt: item.resolvedAt?.toISOString() ?? null,
    }
}

/** 実行履歴（明細は含まない）。新しい順。 */
export async function getDataFetchRunHistory(
    userId: string,
    limit = DATA_FETCH_HISTORY_LIMIT
): Promise<DataFetchRunView[]> {
    const runs = await prisma.dataFetchRun.findMany({
        // 廃止した指数の取得（#1770）の過去の記録は出さない。残りは保持期間を過ぎれば消える
        where: { userId, job: { not: "INDEX_VALUE" } },
        orderBy: { startedAt: "desc" },
        take: limit,
    })
    const valuationViews = runs.map(toRunView).filter((run) => isValuationJob(run.job))
    const zaimViews = valuationViews.filter((run) => run.job === "ZAIM_VALUATION")

    // 見送りのうち同じ値で記録済み・片付け済みのものを数え直す（#1227・#1767）。履歴は明細を持たないので、候補の明細だけ引く
    const skippedIds = valuationViews.filter((run) => run.skipped > 0).map((run) => run.id)
    const settledItems =
        skippedIds.length === 0
            ? []
            : await prisma.dataFetchItem.findMany({
                  where: {
                      runId: { in: skippedIds },
                      outcome: "SKIPPED",
                      OR: [{ reason: "existing" }, { resolvedAt: { not: null } }],
                  },
                  select: { runId: true, outcome: true, reason: true, amount: true, previousValue: true, resolvedAt: true },
              })
    const views = runs.map((row) => {
        const run = toRunView(row)
        const items = settledItems
            .filter((item) => item.runId === run.id)
            .map((item) => ({ ...item, outcome: item.outcome as DataFetchOutcomeKey }))
        return applySettledSkips(run, {
            alreadyRecorded: items.filter(isAlreadyRecordedItem).length,
            resolved: items.filter(isHandledSkippedItem).length,
        })
    })

    // Zaim取得の「未対応」から家計簿で管理中の口座を除く（#1093）。履歴は明細を持たないので、未対応の明細だけ引く
    const targetIds = zaimViews.filter((run) => run.unmatched > 0).map((run) => run.id)
    if (targetIds.length === 0) return views
    const [accounts, items] = await Promise.all([
        loadLedgerAccountNames(userId),
        prisma.dataFetchItem.findMany({
            where: { runId: { in: targetIds }, outcome: "UNMATCHED" },
            select: { runId: true, label: true },
        }),
    ])
    return views.map((run) =>
        excludeLedgerManagedUnmatched(
            run,
            items.filter((item) => item.runId === run.id).map((item) => item.label),
            accounts
        )
    )
}

/** 履歴から1件を開いたときの明細。他人の実行は返さない。 */
export async function getDataFetchRunDetail(
    userId: string,
    runId: number
): Promise<DataFetchRunDetail | null> {
    const run = await prisma.dataFetchRun.findFirst({
        where: { id: runId, userId },
        include: { items: { orderBy: { order: "asc" } } },
    })
    if (!run) return null
    return toRunDetail(run)
}

/**
 * 評価額を最後に取得できた時刻（ホームの「取得 ○時間前」。#1283）。
 *
 * 評価額の取得ジョブ（`ZAIM_VALUATION`・`MF_VALUATION`）の実行のうち、**1件以上を実際に反映した**ものだけを数える。
 * `PARTIAL` は「見送りだけ・対応付かなかっただけ」の実行も含み、評価額が1件も更新されていないのに
 * 「たった今」と出てしまうため。記録が無ければ null。
 */
export async function getLatestValuationFetchedAt(userId: string): Promise<Date | null> {
    const run = await prisma.dataFetchRun.findFirst({
        where: {
            userId,
            job: { in: ["ZAIM_VALUATION", "MF_VALUATION"] },
            status: { in: ["SUCCESS", "PARTIAL"] },
            reflected: { gt: 0 },
        },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true, finishedAt: true },
    })
    if (!run) return null
    return run.finishedAt ?? run.startedAt
}
