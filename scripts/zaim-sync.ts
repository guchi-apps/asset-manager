import { prisma } from "../lib/prisma"
import {
    findZaimSyncUser,
    hasMoneyForwardTargets,
    syncZaimValuations,
    type ZaimSyncSkippedEntry,
} from "../lib/zaim-sync"
import { describeMoneyForwardHealth } from "../lib/moneyforward-aide"
import type { ValuationSourceKey } from "../lib/zaim-match"
import { isZaimAideConfigured } from "../lib/zaim-aide"
import { describeZaimFreshness, formatZaimFetchedAt } from "../lib/zaim-freshness"
import { describeZaimSkipReason } from "../lib/zaim-sync-policy"
import { hasZaimValuationTargets } from "../lib/zaim-usage"
import { loadPreviousRunMessage } from "../lib/data-fetch-stop"
import { postDiscordAlert } from "../lib/discord-alert"
import { recordDataFetchRun } from "../lib/data-fetch-log"
import { buildZaimFetchItems } from "../lib/zaim-sync-report"
import { resolveScheduledRunDayKey, valuationSourceName, type DataFetchJobKey } from "../lib/data-fetch-view"

/**
 * 評価額の自動取得の定期実行エントリ（PM2のcronから呼ぶ）。取得元ごとに、その取得元を使う資産が
 * あるときだけ読む（#2129・#2192）。**片方が失敗しても、もう片方は続ける。**
 * HTTPエンドポイントと違い ZAIM_SYNC_SECRET を必要とせず、同期処理を直接呼び出す。
 *
 * 巡回そのものはAIDEが行う。ここはAIDEのキャッシュを読んで対応付け・保存するだけなので、
 * **AIDEの巡回が終わったあとに動かす**（`ecosystem.config.js` の cron を参照）。
 *
 * 記録日は実行時刻ではなく**AIDEが巡回した時刻のJST日**を基準に決まる（#254）。PM2の
 * `cron_restart` はデプロイのたびにこのスクリプトを1回起動するため、日中のデプロイでは
 * 直前の巡回結果を読む。実行時刻で日付を決めると、その中身（前日の残高）が当日の
 * 評価額として静かに記録されてしまう。
 * さらに、巡回時刻（22:30 JSTなど）までに当日の残高が載らない連携口座があるため、
 * 記録日は**項目ごと**にその口座の最終更新日まで巻き戻す（#258）。ログの `[日付]` を見る。
 *
 * 定期実行には結果を目視で確認する人がいないため、既定では
 * 「記録日が当日のときだけ上書きする」「Zaim側の最終更新が記録日より前の項目は保存しない」
 * 「直近から±50%を超える値は保存しない」で動く。
 * 前日以前の記録も含めて必ず上書きしたい場合だけ `--overwrite` を付ける。
 */

/**
 * 通知が必要なスキップ理由。想定内の動作はログだけに出す。
 *
 * - `existing`: デプロイのたびに走る1回実行でほぼ必ず起きる
 * - `staleSource`: 連携設定が壊れた口座は何日・何ヶ月も最終更新が進まないため、
 *   個別に通知すると毎日同じ内容が飛ぶ。**1件も保存できなかった日だけ**まとめて知らせる
 * - `aliasMissing`・`breakdownUsed`: 設定の不足で毎回同じものが出る。画面で気づけるため通知しない
 * - `sourceMissing`: 売却・Zaimでの削除のあと、画面で片付けるまで毎晩出る。画面（`/data-fetch`）の
 *   「一部が未反映」で気づけるため通知しない（#1724）
 */
function needsNotification(entry: ZaimSyncSkippedEntry): boolean {
    return !["existing", "staleSource", "sourceMissing", "aliasMissing", "breakdownUsed"].includes(entry.reason)
}

/**
 * 「Zaim側の最終更新がいつか」の表示。鮮度が理由のスキップは、これが無いと
 * どの口座がいつから止まっているのかを通知だけでは追えない。
 */
function describeLastUpdatedAt(entry: ZaimSyncSkippedEntry, sourceName: string): string {
    if (entry.reason !== "staleSource" || !entry.lastUpdatedAt) return ""
    return `（${sourceName}最終更新 ${formatZaimFetchedAt(entry.lastUpdatedAt)}）`
}

/**
 * 異常をDiscordへ送る。成功した日は送らない。
 *
 * 口座名・金額は載せない（通知先は共有のチャンネルのため）。どの項目かは画面（`/data-fetch`）で見る。
 */
async function notify(title: string, lines: string[] = []) {
    await postDiscordAlert(title, lines)
}

/**
 * 実行結果を画面（`/data-fetch`）から追えるように記録する（#269）。
 *
 * 通知は異常時にしか飛ばず、うまくいった日に何が反映されたかは残らない。
 * 開始時刻は、定期実行かどうかと実行日を決めるために1回だけ取る。
 */
const startedAt = new Date()

async function main() {
    const email = process.env.ZAIM_SYNC_USER_EMAIL

    // 未設定の環境へデプロイされても失敗させず、何もせず終了する。
    if (!email || !(await isZaimAideConfigured())) {
        console.log("Zaim自動取得は未設定のためスキップします（ZAIM_SYNC_USER_EMAIL / AIDE_READ_SECRET）")
        return
    }

    const user = await findZaimSyncUser()
    if (!user) {
        console.error(`❌ 同期対象ユーザーが見つかりません: ${email}`)
        await notify("⚠️ Zaim自動取得の対象ユーザーが見つかりません")
        process.exitCode = 1
        return
    }

    if (await hasZaimValuationTargets(user.id)) await syncSourceSafely(user.id, "ZAIM")
    else console.log("Zaimを取得元にした資産が無いため、Zaimは読みません")
    if (await hasMoneyForwardTargets(user.id)) await syncSourceSafely(user.id, "MONEYFORWARD")
}

/** 取得元1つぶんを取り込んで記録する */
async function syncSource(userId: string, source: ValuationSourceKey) {
    const job: DataFetchJobKey = source === "MONEYFORWARD" ? "MF_VALUATION" : "ZAIM_VALUATION"
    const name = valuationSourceName(job)

    const dryRun = process.argv.includes("--dry-run")
    const result = await syncZaimValuations(userId, {
        source,
        dryRun,
        overwriteExisting: process.argv.includes("--overwrite"),
        // 当日ぶんは毎晩上書きして直す。デプロイ直後の1回実行は前日ぶんを書こうとするため、
        // 前日に手動で直した値は書き戻さない。
        overwriteTodayOnly: true,
        // 定期実行の起動が遅れて日付をまたいでも、その回の巡回日ぶんを「当日」として上書きする（#1232）。
        // デプロイ直後の1回（窓の外）は実時刻の日付のままにする。
        runDayKey:
            resolveScheduledRunDayKey({
                job,
                at: startedAt,
                underPm2: Boolean(process.env.pm_id),
            }) ?? undefined,
        detectLargeDiff: true,
        // 連携口座が当日の残高を持っていない日は、前日の残高がそのまま記録されてしまう。
        detectStaleSource: true,
        // 巡回が止まっていてもAIDEは前回の残高を200で返す。目視で確認する人がいないため、
        // 古い・空のまま何日も前の日付へ書き足してしまわないよう保存前に止める。
        requireFresh: true,
    })

    const freshnessLabel = describeZaimFreshness(result.freshness, name).label
    console.log(`  ${freshnessLabel}`)
    console.log(`  巡回日: ${result.recordDayKey}`)

    for (const entry of result.entries) {
        // 記録日は項目ごとに違う。巡回時刻までに当日の残高が載らない口座は前日ぶんへ書き戻す（#258）。
        console.log(
            `  [${entry.recordDayKey}] ${entry.categoryName}` +
                ` <- ${entry.sources.join(" + ")} = ${entry.amount}`
        )
    }
    if (result.unmatched.length > 0) {
        console.log(`  未対応(${result.unmatched.length}件): ${result.unmatched.join(" / ")}`)
    }

    if (dryRun) {
        console.log(`✅ dry-run: ${result.entries.length}件が対応付けされました（保存はしていません）`)
        return
    }

    // AIDEの巡回が止まっていた日。保存を見送ったことを必ず知らせる
    // （何もせず正常終了すると、巡回が何日止まっていても気付けない）。
    if (result.staleSkipped) {
        console.error(`❌ 取得結果が古い・まだ無いため保存を見送りました（${freshnessLabel}）`)
        const health = source === "MONEYFORWARD" ? describeMoneyForwardHealth({ ...result.freshness, stopped: result.stopped }) : null
        const message =
            health ??
            (result.freshness.empty
                ? `AIDEに${name}の取得結果がまだありません`
                : `AIDEの${name}巡回結果が古いため保存を見送りました`)
        // Zaimの停止は長引くので、同じ理由の通知は最初の1回だけにする（#2192）
        if (source !== "ZAIM" || (await loadPreviousRunMessage(userId, job)) !== message) {
            await notify(`⚠️ ${message}`, [
                `**取得**: ${freshnessLabel}`,
                `サブPCの \`${source === "MONEYFORWARD" ? "aide-mf-sync" : "aide-zaim-sync"}.timer\` を確認してください。`,
            ])
        }
        // 「1件も反映できなかった」ではなく「保存に進まなかった」として残す。
        await recordDataFetchRun({
            userId,
            job,
            startedAt,
            targetDay: result.recordDayKey,
            sourceLabel: freshnessLabel,
            nothingSaved: true,
            message,
            items: [],
        })
        process.exitCode = 1
        return
    }

    for (const skipped of result.skippedEntries) {
        console.log(
            `  スキップ: [${skipped.recordDayKey}] ${skipped.categoryName} = ${skipped.amount ?? "—"}` +
                `（前回 ${skipped.baselineValue ?? "なし"}）${describeLastUpdatedAt(skipped, name)}` +
                `— ${describeZaimSkipReason(skipped.reason, name)}`
        )
    }
    console.log(`✅ 更新 ${result.updated}件 / スキップ ${result.skipped}件`)

    // 反映・見送り・未対応を同じ実行の明細として残す。組み立ては画面からの手動取り込みと共通。
    await recordDataFetchRun({
        userId,
        job,
        startedAt,
        targetDay: result.recordDayKey,
        sourceLabel: freshnessLabel,
        items: buildZaimFetchItems(result),
    })

    // 連携口座の更新がまとめて当日にならない日がある（2026-08-24はサブPCのログで29口座）。
    // 常態化した数口座のために毎日鳴らすのは避けつつ、その日1件も記録できなかったことは知らせる。
    const staleSourceSkips = result.skippedEntries.filter((entry) => entry.reason === "staleSource")
    if (result.updated === 0 && staleSourceSkips.length > 0) {
        await notify(`⚠️ ${name}側の最終更新が記録日より前のため、1件も保存できませんでした`, [
            `**巡回日**: ${result.recordDayKey}`,
            `**対象**: ${staleSourceSkips.length}件`,
            `${name}の連携口座の更新が通っているかを確認してください。`,
        ])
    }

    const notable = result.skippedEntries.filter(needsNotification)
    if (notable.length > 0) {
        await notify(`⚠️ ${name}自動取得で保存を見送った項目があります`, [
            `**巡回日**: ${result.recordDayKey}`,
            `**更新**: ${result.updated}件 / **スキップ**: ${result.skipped}件`,
            `**見送り**: ${notable.length}件（${[...new Set(notable.map((entry) => describeZaimSkipReason(entry.reason, name)))].join(" / ")}）`,
            "詳細はデータ取得状況の画面で確認してください。",
        ])
    }
}

/** 失敗は通知と記録に残して、次の取得元へ進む */
async function syncSourceSafely(userId: string, source: ValuationSourceKey) {
    const job: DataFetchJobKey = source === "MONEYFORWARD" ? "MF_VALUATION" : "ZAIM_VALUATION"
    const name = valuationSourceName(job)
    try {
        await syncSource(userId, source)
    } catch (error) {
        console.error(`❌ ${name}自動取得に失敗しました`, error)
        const message = error instanceof Error ? error.message : String(error)
        const sessionExpired = message.includes("session expired")
        // スタックトレースやコードフレームで通知が埋まらないよう、1行に畳んで切り詰める。
        const summary = message.replace(/\s+/g, " ").trim().slice(0, 300)
        const title = sessionExpired
            ? `${name}のログイン状態が切れています（再ログインが必要です）`
            : `${name}自動取得に失敗しました`

        if (source !== "ZAIM" || (await loadPreviousRunMessage(userId, job)) !== title) {
            await notify(`${sessionExpired ? "🔐" : "❌"} ${title}`, [`**内容**: ${summary}`])
        }
        await recordDataFetchRun({
            userId,
            job,
            // 定期実行かどうかは起動時刻で決まる。前の取得元が長引いても変わらないよう同じ時刻にする
            startedAt,
            message: title,
            items: [{ outcome: "FAILED", label: `${name}自動取得`, reason: "fetchFailed", detail: summary }],
        })
        process.exitCode = 1
    }
}

main()
    .catch(async (error) => {
        console.error("❌ 評価額の自動取得に失敗しました", error)
        const summary = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().slice(0, 300)
        await notify("❌ 評価額の自動取得に失敗しました", [`**内容**: ${summary}`])
        process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
