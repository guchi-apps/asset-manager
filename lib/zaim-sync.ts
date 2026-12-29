import { prisma } from "@/lib/prisma"
import { getCalendarDayKey, parseValuationDateInput } from "@/lib/valuation-day"
import {
    findLatestValuationBefore,
    findValuationChangeForDay,
    upsertValuationChange,
} from "@/lib/valuation-change"
import { fetchZaimSnapshotFromAide } from "@/lib/zaim-aide"
import { fetchMoneyForwardSnapshotFromAide, type MoneyForwardSnapshot } from "@/lib/moneyforward-aide"
import {
    isStaleForDay,
    resolveEntryRecordDayKey,
    resolveZaimRecordedAt,
    type ZaimFreshness,
} from "@/lib/zaim-freshness"
import {
    holdingRowName,
    resolveEntriesForSource,
    type ValuationSourceKey,
    type ZaimResolvedEntry,
} from "@/lib/zaim-match"
import { getZaimAllowedEmails } from "@/lib/zaim-access"
import {
    canOverwriteRecordDay,
    decideZaimAutoSave,
    type ZaimSkipReason,
} from "@/lib/zaim-sync-policy"

/**
 * 画面を経由しない実行（定期実行・HTTP API）の同期対象ユーザーを引く。
 *
 * `ZAIM_SYNC_USER_EMAIL` は「,」区切りで複数指定できるため、値をそのまま1件の
 * メールアドレスとして扱うと、複数指定した環境で対象が見つからず毎回失敗する。
 * 先に書かれたアドレスを優先し、大文字小文字・前後の空白は `getZaimAllowedEmails` が吸収する。
 */
export async function findZaimSyncUser(): Promise<{ id: string } | null> {
    const allowedEmails = getZaimAllowedEmails()
    if (allowedEmails.length === 0) return null

    const users = await prisma.user.findMany({
        where: { email: { in: allowedEmails } },
        select: { id: true, email: true },
    })

    for (const email of allowedEmails) {
        const user = users.find((candidate) => candidate.email?.trim().toLowerCase() === email)
        if (user) return { id: user.id }
    }

    return null
}

export type ZaimSyncEntry = ZaimResolvedEntry & {
    /**
     * この項目を「いつの評価額」として記録するか（JSTの `YYYY-MM-DD`）。
     * 反映元の最終更新が巡回日より前なら、その日へ書き戻す（#258）。
     */
    recordDayKey: string
}

export interface ZaimSyncSkippedEntry {
    categoryId: number
    categoryName: string
    /**
     * 保存しなかった金額。取得元に見当たらない（`sourceMissing`）・どの行か判別できない
     * （`needsReview`）項目は、保存しようとした金額そのものが無いため null
     */
    amount: number | null
    /** 保存しようとした記録日（JSTの `YYYY-MM-DD`）。項目ごとに違う。 */
    recordDayKey: string
    /** 比較の基準にした直近の評価額。無ければ null */
    baselineValue: number | null
    /** 反映元のZaim口座の最終更新（ISO8601）。連携していない口座は null */
    lastUpdatedAt: string | null
    reason: ZaimSkipReason
    /** 理由の補足（見当たらない表示名、判別できないまとまりの名称など） */
    detail?: string
}

/**
 * 実際に保存できた項目（Issue #269）。
 *
 * 件数だけでは「何が反映されたのか」を後から画面に出せないため、保存した行を
 * 比較の基準にした値つきで残す。**保存の可否には関与しない記録用の情報。**
 */
export interface ZaimSyncSavedEntry {
    categoryId: number
    categoryName: string
    /** 保存した金額 */
    amount: number
    /** 保存した記録日（JSTの `YYYY-MM-DD`） */
    recordDayKey: string
    /** 保存する前に記録されていた評価額。初めての記録なら null */
    baselineValue: number | null
    /** 反映元のZaim表示名 */
    sources: string[]
}

/**
 * どのカテゴリにも対応付かなかったZaim側の項目（Issue #269）。
 * 画面で「表示設定に登録すれば反映される」と案内するために金額まで持つ。
 */
export interface ZaimSyncUnmatchedEntry {
    /** `valuationAlias` にそのまま貼れる表記 */
    name: string
    /** 取得結果に載っていた金額。名称から引けなければ null */
    amount: number | null
}

export interface ZaimSyncResult {
    updated: number
    skipped: number
    /** 保存しなかった項目とその理由 */
    skippedEntries: ZaimSyncSkippedEntry[]
    /** 保存できた項目。記録・表示のためだけに返す */
    savedEntries: ZaimSyncSavedEntry[]
    unmatched: string[]
    /** `unmatched` と同じ項目に、取得結果の金額を添えたもの */
    unmatchedEntries: ZaimSyncUnmatchedEntry[]
    entries: ZaimSyncEntry[]
    dryRun: boolean
    /**
     * AIDEが巡回した日（JSTの `YYYY-MM-DD`）。**全項目の記録日ではない。**
     * 更新の遅い連携口座は前日ぶんとして書き戻すため、実際の記録日は
     * 項目ごとの `recordDayKey` を見る（#258）。
     */
    recordDayKey: string
    /** 取得結果がいつのものか。AIDEは日次で巡回するため、押した瞬間の値ではない。 */
    freshness: ZaimFreshness
    /**
     * 取得結果が古い・空だったため、何も保存せずに終えた。
     * `requireFresh` を付けた実行（定期実行）でだけ true になりうる。
     */
    staleSkipped: boolean
    /** どの取得元の実行か（#2129） */
    source: ValuationSourceKey
    /** MEの取得停止の理由。Zaimと、停止していないMEは null */
    stopped: MoneyForwardSnapshot["stopped"]
}

export interface ZaimSyncOptions {
    /** 取得元。省略時はZaim。この取得元を選んだカテゴリだけへ反映する（#2129） */
    source?: ValuationSourceKey
    /**
     * 記録日を明示する。指定した場合は**全項目をその日へ**記録し、書き戻しを行わない。
     *
     * 省略した場合の基準は**AIDEが巡回した時刻（`fetchedAt`）のJST日**で、そこから
     * 項目ごとに `resolveEntryRecordDayKey` で記録日を決める。
     * 実行時刻で決めてはいけない（#254）。PM2の `cron_restart` はデプロイのたびに
     * 定期実行を1回起動するため、夜間のデプロイでは前日22:30の巡回結果を読むことになる。
     * 実行時刻で日付を決めると、その中身（前日の残高）が当日の評価額として記録される。
     */
    recordedAt?: Date
    /** trueの場合はDBへ書き込まず、対応付け結果だけを返す */
    dryRun?: boolean
    /**
     * その日の評価額がすでにある場合に上書きするか。
     * 画面・APIからの実行は利用者が結果を確認できるためtrueで呼ぶ。
     */
    overwriteExisting?: boolean
    /**
     * 記録日が実行日（JST）と同じ場合にかぎり上書きするか。定期実行はこれをtrueで呼ぶ。
     *
     * 1日5回の本実行は当日の巡回結果を当日へ書くため上書きが効き、誤った値が入っても
     * 次の回に直る。一方デプロイ直後の1回実行は前夜の巡回結果を**前日**へ書こうとするので、
     * 前日に手動で直した値を書き戻さない。
     *
     * **書き戻し（記録日が巡回日より前）はこの制限を受けない。** その項目については
     * Zaimがその日の確定値を持っており、いま入っている値のほうが確実に古いため（#258）。
     */
    overwriteTodayOnly?: boolean
    /**
     * `overwriteTodayOnly` の「実行日」（JSTの `YYYY-MM-DD`）。省略時は実時刻の日付。
     *
     * 定期実行（23時の回など）の起動が遅れて日付をまたぐと、実時刻の日付のままではその回の巡回日ぶんが
     * 実行日に当たらず、先に入っていた値を上書きせずに見送ってしまう（#1232）。定期実行の窓に
     * 入った回は `resolveScheduledRunDayKey` で発火した日を渡す。デプロイ直後の1回は渡さない
     * （前日に手動で直した値を書き戻さないため。#254）。
     */
    runDayKey?: string
    /** 直近の評価額から大きく離れた値（±50%超）を保存せずスキップするか */
    detectLargeDiff?: boolean
    /**
     * 反映元のZaim口座の最終更新が記録日より前の項目を、保存せずスキップするか。
     *
     * 連携口座は更新ボタンを押しても金融機関側の都合で当日にならないことがある。
     * その残高を記録日の評価額として保存すると前日の値がそのまま入り、前日比の差が
     * 小さいため±50%の検知にも掛からない。定期実行では必ずtrueで呼ぶ。
     */
    detectStaleSource?: boolean
    /**
     * AIDEの巡回結果が古い（24時間超）・まだ無い場合に、何も保存せず終えるか。
     *
     * **巡回が止まっていてもAIDEは200を返す。** 中身は前回巡回時の値のままなので、
     * 記録日を巡回時刻から決めていても、何日も前の日付へ黙って書き足すことになる。
     * 目視で確認する人がいない定期実行では必ずtrueで呼ぶ。
     */
    requireFresh?: boolean
}

/** 取得元がマネーフォワード MEの、自動取得の対象があるか。無ければMEは読まない（#2129） */
export async function hasMoneyForwardTargets(userId: string): Promise<boolean> {
    const count = await prisma.category.count({
        where: { userId, isValuationTarget: true, valuationSource: "MONEYFORWARD" },
    })
    return count > 0
}

export async function syncZaimValuations(
    userId: string,
    options: ZaimSyncOptions = {}
): Promise<ZaimSyncResult> {
    const {
        source = "ZAIM",
        dryRun = false,
        overwriteExisting = true,
        overwriteTodayOnly = false,
        detectLargeDiff = false,
        detectStaleSource = false,
        requireFresh = false,
    } = options

    const fetched =
        source === "MONEYFORWARD"
            ? await fetchMoneyForwardSnapshotFromAide()
            : { ...(await fetchZaimSnapshotFromAide()), stopped: null }
    const { snapshot, stopped, ...freshness } = fetched
    const now = new Date()
    const recordedAt = options.recordedAt ?? resolveZaimRecordedAt(freshness.fetchedAt, now)
    const recordDayKey = getCalendarDayKey(recordedAt)
    // 定期実行が0時をまたいで始まった回は、発火した日を実行日として扱う（#1232）。
    const todayKey = options.runDayKey ?? getCalendarDayKey(now)
    // 記録日を明示された場合は、その日へ揃えて書き戻しを行わない。
    const pinnedDayKey = options.recordedAt ? recordDayKey : null

    const canOverwriteDay = (dayKey: string): boolean =>
        canOverwriteRecordDay({
            dayKey,
            crawlDayKey: recordDayKey,
            todayKey,
            overwriteExisting,
            overwriteTodayOnly,
        })

    // 同じZaim表示名を複数のカテゴリへ設定した場合、証券詳細ページの行は**この順番で**
    // 上から割り当てられる（旧NISA・新NISAの分割保有。docs/zaim-auto-sync.md）。
    // `valuationOrder` はそのための並び順なので、必ず明示して読む。
    // **`orderBy` を外すとDBの返す順に戻り、設定した順番が黙って効かなくなる**（#340）。
    const categories = await prisma.category.findMany({
        where: {
            userId,
            isValuationTarget: true,
        },
        select: {
            id: true,
            name: true,
            valuationAlias: true,
            valuationSource: true,
            moneyForwardAlias: true,
        },
        orderBy: [{ valuationOrder: "asc" }, { id: "asc" }],
    })

    const {
        entries: resolved,
        unmatched,
        needsReview,
        missing,
        shadowed,
        aliasMissing,
    } = resolveEntriesForSource(categories, snapshot, source)

    // 未対応の項目は名称しか返らない。画面へ金額まで出せるよう、取得結果から引き直す
    // （`matchZaimSnapshot` が報告に使う表記と同じキーで並べる）。
    const amountByName = new Map<string, number>()
    for (const holding of snapshot.holdings) amountByName.set(holdingRowName(holding), holding.amount)
    for (const balance of snapshot.balances) amountByName.set(balance.name, balance.amount)
    const unmatchedEntries: ZaimSyncUnmatchedEntry[] = unmatched.map((name) => ({
        name,
        amount: amountByName.get(name) ?? null,
    }))

    // 記録日は行ごとに決まる。巡回時刻までに当日の残高が載らない口座（SBI証券など）は、
    // その値が実際に属する日へ書き戻す（#258）。
    const entries: ZaimSyncEntry[] = resolved.map((entry) => ({
        ...entry,
        recordDayKey: pinnedDayKey ?? resolveEntryRecordDayKey(entry.lastUpdatedAt, recordDayKey),
    }))

    const nothingSaved = (staleSkipped: boolean): ZaimSyncResult => ({
        updated: 0,
        skipped: 0,
        skippedEntries: [],
        savedEntries: [],
        unmatched,
        unmatchedEntries,
        entries,
        dryRun,
        recordDayKey,
        freshness,
        staleSkipped,
        source,
        stopped,
    })

    if (dryRun) return nothingSaved(false)

    // 巡回が止まっている日に前回の残高を当日の値として書き込まないよう、保存の前に止める。
    if (requireFresh && (freshness.empty || freshness.stale)) return nothingSaved(true)

    let updated = 0
    const skippedEntries: ZaimSyncSkippedEntry[] = []
    const savedEntries: ZaimSyncSavedEntry[] = []

    // 記録日（巡回日）時点の評価額。画面の「いまの記録」と、記録ボタンが古い明細で
    // 上書きしないための照合（`app/actions/data-fetch-items.ts`）に使う。
    const currentValueOn = async (categoryId: number, dayKey: string): Promise<number | null> => {
        const date = parseValuationDateInput(dayKey)
        const existing = await findValuationChangeForDay(categoryId, date, userId)
        if (existing?.assetId) return existing.value
        return findLatestValuationBefore(categoryId, date, userId)
    }

    // 判別できないまとまり・見当たらないカテゴリは保存するものが無い。見送りとして残し、
    // 画面から片付けられるようにする（#1724）。
    for (const group of needsReview) {
        for (const category of group.categories) {
            skippedEntries.push({
                categoryId: category.categoryId,
                categoryName: category.categoryName,
                amount: null,
                recordDayKey,
                baselineValue: await currentValueOn(category.categoryId, recordDayKey),
                lastUpdatedAt: null,
                reason: "needsReview",
                detail: `${group.name}（指定 ${group.expectedRows}行・Zaimの行 ${group.foundRows}行）`,
            })
        }
    }
    // MEを選んだのに名称が無い・合計の内訳を別のアセットが使っている、は何も反映されないことを出す（#2129）
    const unreflected = [
        ...aliasMissing.map((category) => ({ ...category, reason: "aliasMissing" as const })),
        // Zaimは従来どおり黙って内訳を優先する
        ...(source === "MONEYFORWARD"
            ? shadowed.map((category) => ({ ...category, reason: "breakdownUsed" as const }))
            : []),
    ]
    for (const category of unreflected) {
        skippedEntries.push({
            categoryId: category.categoryId,
            categoryName: category.categoryName,
            amount: null,
            recordDayKey,
            baselineValue: await currentValueOn(category.categoryId, recordDayKey),
            lastUpdatedAt: null,
            reason: category.reason,
        })
    }
    // 巡回結果が古い・空の回は、取得の欠けと見分けられないため出さない。
    if (!freshness.empty && !freshness.stale) {
        for (const category of missing) {
            skippedEntries.push({
                categoryId: category.categoryId,
                categoryName: category.categoryName,
                amount: null,
                recordDayKey,
                baselineValue: await currentValueOn(category.categoryId, recordDayKey),
                lastUpdatedAt: null,
                reason: "sourceMissing",
                detail: category.aliases.join("、"),
            })
        }
    }

    for (const entry of entries) {
        const entryDate = parseValuationDateInput(entry.recordDayKey)
        const existing = await findValuationChangeForDay(entry.categoryId, entryDate, userId)
        const hasValueToday = Boolean(existing?.assetId)
        // 記録日分があればそれを、無ければそれ以前の直近を変動判定の基準にする。
        const baselineValue = hasValueToday
            ? existing!.value
            : await findLatestValuationBefore(entry.categoryId, entryDate, userId)

        const decision = decideZaimAutoSave({
            hasValueToday,
            baselineValue,
            amount: entry.amount,
            overwriteExisting: canOverwriteDay(entry.recordDayKey),
            detectLargeDiff,
            // 記録日は最終更新の日そのものなので、ここで残るのは書き戻せる範囲より
            // 古い口座（連携が止まっている）だけになる。
            sourceIsStale: isStaleForDay(entry.lastUpdatedAt, entry.recordDayKey),
            detectStaleSource,
        })

        if (decision.action === "skip") {
            skippedEntries.push({
                categoryId: entry.categoryId,
                categoryName: entry.categoryName,
                amount: entry.amount,
                recordDayKey: entry.recordDayKey,
                baselineValue,
                lastUpdatedAt: entry.lastUpdatedAt,
                reason: decision.reason,
            })
            continue
        }

        const result = await upsertValuationChange({
            categoryId: entry.categoryId,
            userId,
            date: entryDate,
            value: entry.amount,
            confirmOverwrite: true,
            createTransaction: false,
        })

        if ("needsConfirmation" in result || !result.success) {
            skippedEntries.push({
                categoryId: entry.categoryId,
                categoryName: entry.categoryName,
                amount: entry.amount,
                recordDayKey: entry.recordDayKey,
                baselineValue,
                lastUpdatedAt: entry.lastUpdatedAt,
                reason: "writeFailed",
            })
            continue
        }

        savedEntries.push({
            categoryId: entry.categoryId,
            categoryName: entry.categoryName,
            amount: entry.amount,
            recordDayKey: entry.recordDayKey,
            baselineValue,
            sources: entry.sources,
        })
        updated += 1
    }

    return {
        updated,
        skipped: skippedEntries.length,
        skippedEntries,
        savedEntries,
        unmatched,
        unmatchedEntries,
        entries,
        dryRun: false,
        recordDayKey,
        freshness,
        staleSkipped: false,
        source,
        stopped,
    }
}
