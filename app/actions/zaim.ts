"use server"

import { revalidatePath } from "next/cache"

import { prisma } from "@/lib/prisma"
import { getCurrentUser } from "@/lib/auth"
import { isZaimAllowedEmail } from "@/lib/zaim-access"
import { fetchZaimSnapshotFromAide, ZaimAideError } from "@/lib/zaim-aide"
import { describeMoneyForwardHealth, fetchMoneyForwardSnapshotFromAide } from "@/lib/moneyforward-aide"
import {
    buildZaimAliasTargets,
    resolveEntriesForSource,
    resolveZaimEntries,
    splitAliases,
    toMatchKey,
    type ValuationSourceKey,
    type ZaimResolvedEntry,
    type ZaimResolveResult,
} from "@/lib/zaim-match"
import {
    describeZaimFreshness,
    resolveEntryRecordDayKey,
    type ZaimFreshness,
} from "@/lib/zaim-freshness"
import { getCalendarDayKey, parseValuationDateInput } from "@/lib/valuation-day"
import { planAssetSnapshotWrite } from "@/lib/valuation-change"
import { hasMoneyForwardTargets, syncZaimValuations } from "@/lib/zaim-sync"
import {
    buildZaimHoldingCandidates,
    findAccountTotalCategories,
    type ZaimHoldingCandidate,
} from "@/lib/zaim-holding-candidates"
import { buildZaimFetchItems } from "@/lib/zaim-sync-report"
import { recordDataFetchRun } from "@/lib/data-fetch-log"
import { valuationSourceName, type DataFetchJobKey } from "@/lib/data-fetch-view"
import { revalidateUserDashboard } from "@/lib/dashboard-cache"

/** 取得元1つぶんのテスト読み込みの結果 */
export type ValuationTestResult =
    | {
          success: true
          /** 対応付けできた項目。評価額入力欄へ反映する。 */
          entries: ZaimResolvedEntry[]
          /** どの名称にも対応付かなかった項目 */
          unmatched: string[]
          /** 反映されない理由の表示に使う（#2160） */
          needsReview: ZaimResolveResult["needsReview"]
          shadowed: ZaimResolveResult["shadowed"]
          missing: ZaimResolveResult["missing"]
          /** いつ巡回した結果か。AIDEは日次のため、押した瞬間の値ではない。 */
          freshness: ZaimFreshness
          /** MEの取得が止まっている・古いときの一文 */
          warning: string | null
      }
    | { success: false; error: string }

export type ZaimFetchResult =
    | { success: true; zaim: ValuationTestResult; moneyForward: ValuationTestResult }
    | { success: false; error: string }

/** 手動取り込みの結果。画面はこの件数をそのままトーストへ出す。 */
export type ZaimSyncActionResult =
    | {
          success: true
          /** 保存できた項目数 */
          updated: number
          /** 保存を見送った項目数（既存値・鮮度・±50%の異常値など） */
          skipped: number
          /** どのカテゴリにも対応付かなかった項目数。MEはZaimで受け持つ口座も並ぶので null（#2129） */
          unmatched: number | null
          /** AIDEが巡回した日（JSTの `YYYY-MM-DD`） */
          recordDayKey: string
          freshness: ZaimFreshness
      }
    | { success: false; error: string }

/** 保存前の表示設定。テスト読み込みで編集中の値を評価するために受け取る。 */
export interface ZaimTestSetting {
    id: number
    valuationAlias: string | null
    isValuationTarget: boolean
    valuationSource: ValuationSourceKey
    moneyForwardAlias: string | null
}

const NOT_ALLOWED_ERROR =
    "この操作は許可されていません。Zaim連携は管理者のアカウントでのみ利用できます。"

/**
 * Zaim操作の認可。AIDEが持つZaimのログイン状態はサーバー上に1つしかないため、
 * 許可したユーザー以外が他人のZaimデータを取得できないようにする。
 */
async function authorizeZaimUser(): Promise<{ userId: string } | { error: string }> {
    const user = await getCurrentUser()
    if (!user) return { error: "ログインが必要です" }
    if (!isZaimAllowedEmail(user.email)) return { error: NOT_ALLOWED_ERROR }
    return { userId: user.id }
}

/** 画面でZaim連携の操作を表示してよいかを返す。 */
export async function canUseZaimAction(): Promise<boolean> {
    const user = await getCurrentUser()
    return isZaimAllowedEmail(user?.email)
}

/** AIDE側の状態（未設定・鍵違い・接続不可）は原因が分かれば直せるため、そのまま画面へ出す。 */
function describeZaimError(error: unknown, sourceName = "Zaim"): string {
    if (error instanceof ZaimAideError) {
        return `${sourceName}の取得元から受け取れません: ${error.message}`
    }
    return `${sourceName}からの取得に失敗しました`
}

/**
 * 画面（データ取得状況）からの手動取り込み。**評価額を保存する。**
 *
 * 定期実行（1・7・13・19・23時）が落ちた日・AIDEの巡回が遅れた日に、その場で取り込み直すための口。
 * 結果は定期実行と同じ形で `DataFetchRun` へ残すため、画面の実行履歴から追える
 * （`trigger` は `MANUAL`。最新カードは `SCHEDULED` しか拾わないので、手動ぶんが
 * 「今日の定期実行」として出てしまうことはない）。
 *
 * 取り込むのは指定した取得元だけ。画面のボタンがZaimとMEで分かれているため。
 *
 * 定期実行との違いは次の2点で、いずれも**結果を見ている人がいる**ことによる。
 *
 * - `overwriteExisting`: その日の値がすでにあっても上書きする。定期実行は当日ぶんに限って
 *   上書きするが、手動実行は「入っている値がおかしいので取り直す」ために押される
 * - `requireFresh`: 付けない。巡回が古いことは画面の鮮度表示で分かるうえ、
 *   古い残高そのものは `detectStaleSource` が項目ごとに弾く
 */
export async function runZaimSyncAction(source: ValuationSourceKey): Promise<ZaimSyncActionResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }
    if (source !== "ZAIM" && source !== "MONEYFORWARD") return { success: false, error: "取得元の指定が正しくありません" }
    if (source === "MONEYFORWARD" && !(await hasMoneyForwardTargets(auth.userId))) {
        return { success: false, error: "取得元をMEにした投資資産がありません" }
    }

    const { result, error } = await runSourceSync(auth.userId, source)

    // 評価額が変わるため、この画面だけでなくダッシュボード・資産の一覧も作り直す。
    // 定期実行（`scripts/zaim-sync.ts`）は別プロセスでキャッシュを持たないが、
    // ここはNext.jsのサーバー上なので、タグ付きのダッシュボードキャッシュも捨てる。
    revalidatePath("/data-fetch")
    revalidatePath("/")
    revalidatePath("/assets")
    revalidateUserDashboard(auth.userId)

    if (!result) return { success: false, error }

    return {
        success: true,
        updated: result.updated,
        skipped: result.skipped,
        unmatched: source === "ZAIM" ? result.unmatched.length : null,
        recordDayKey: result.recordDayKey,
        freshness: result.freshness,
    }
}

/** 取得元1つぶんを取り込んで記録する。例外は投げず、失敗は記録して返す */
async function runSourceSync(userId: string, source: ValuationSourceKey) {
    const job: DataFetchJobKey = source === "MONEYFORWARD" ? "MF_VALUATION" : "ZAIM_VALUATION"
    const name = valuationSourceName(job)
    const startedAt = new Date()
    try {
        const result = await syncZaimValuations(userId, {
            source,
            overwriteExisting: true,
            detectLargeDiff: true,
            detectStaleSource: true,
        })

        await recordDataFetchRun({
            userId,
            job,
            startedAt,
            trigger: "MANUAL",
            targetDay: result.recordDayKey,
            sourceLabel: describeZaimFreshness(result.freshness, name).label,
            message:
                source === "MONEYFORWARD"
                    ? describeMoneyForwardHealth({ ...result.freshness, stopped: result.stopped })
                    : null,
            items: buildZaimFetchItems(result),
        })

        return { result, error: null }
    } catch (error) {
        console.error(`${name} manual sync failed:`, error)
        await recordDataFetchRun({
            userId,
            job,
            startedAt,
            trigger: "MANUAL",
            message: `手動の${name}取り込みに失敗しました`,
            items: [
                {
                    outcome: "FAILED",
                    label: `${name}取り込み（手動）`,
                    reason: "fetchFailed",
                    detail:
                        error instanceof Error
                            ? error.message.replace(/\s+/g, " ").trim().slice(0, 300)
                            : null,
                },
            ],
        })
        return { result: null, error: describeZaimError(error, name) }
    }
}

/**
 * 表示設定のテスト読み込み。保存していない編集中の名称で対応付けを試し、
 * どの項目がどのカテゴリへいくら反映されるかを取得元ごとに返す。DBへは一切書き込まない。
 */
export async function testZaimFetchAction(
    settings: ZaimTestSetting[]
): Promise<ZaimFetchResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }

    // 名称は必ずDBから取り、クライアントからは対象IDと編集中の名称・取得元だけを受け取る。
    const categories = await prisma.category.findMany({
        where: { userId: auth.userId },
        select: { id: true, name: true, valuationAlias: true },
    })
    // 並び順は `settings` のまま保つ（同名行の割り当て順を画面の並びで決めるため）。
    const targets = buildZaimAliasTargets(settings, categories)

    const test = async (source: ValuationSourceKey): Promise<ValuationTestResult> => {
        const name = source === "MONEYFORWARD" ? "ME" : "Zaim"
        try {
            const fetched =
                source === "MONEYFORWARD"
                    ? await fetchMoneyForwardSnapshotFromAide()
                    : { ...(await fetchZaimSnapshotFromAide()), stopped: null }
            const { snapshot, stopped, ...freshness } = fetched
            const { entries, unmatched, needsReview, shadowed, missing } = resolveEntriesForSource(
                targets,
                snapshot,
                source
            )
            const warning =
                source === "MONEYFORWARD" ? describeMoneyForwardHealth({ ...freshness, stopped }) : null
            return { success: true, entries, unmatched, needsReview, shadowed, missing, freshness, warning }
        } catch (error) {
            console.error(`${name} test fetch failed:`, error)
            return { success: false, error: describeZaimError(error, name) }
        }
    }

    const [zaim, moneyForward] = await Promise.all([test("ZAIM"), test("MONEYFORWARD")])
    return { success: true, zaim, moneyForward }
}

/**
 * 画面の表示用に、いつ巡回した結果を渡せるかだけを先に返す。
 * 取得ボタンを押す前から鮮度が分かるようにするためで、対応付けは行わない。
 */
export async function getZaimFreshnessAction(): Promise<ZaimFreshness | null> {
    if (!(await canUseZaimAction())) return null

    try {
        const { snapshot, ...freshness } = await fetchZaimSnapshotFromAide()
        void snapshot
        return freshness
    } catch (error) {
        // 鮮度の表示は付随情報にすぎない。取れなくても画面自体は開けるようにする。
        console.error("Zaim freshness fetch failed:", error)
        return null
    }
}

/**
 * Zaimの残高一覧のうち、どのアセットにも対応付いていない1件（Issue #344）。
 *
 * **残高一覧だけを対象にする。** 保有銘柄は証券口座の内訳にあたり、口座の合計と
 * 二重に数えることになるため（`matchZaimSnapshot` の「5. 残高一覧」も同じ理由で
 * 反映済みの証券口座を飛ばしている）。
 */
export interface ZaimUnregisteredBalance {
    /** `valuationAlias` にそのまま貼れる表記 */
    name: string
    amount: number
    lastUpdatedAt: string | null
}

export type ZaimUnregisteredResult =
    | {
          success: true
          balances: ZaimUnregisteredBalance[]
          freshness: ZaimFreshness
          unlinkedMoneyForward: string[]
      }
    | { success: false; error: string }

/**
 * 取得元がMEで、Zaimでの名称が無い資産。同じ口座がZaimの「未登録」に出て、登録すると二重計上になるため、
 * 一括登録の画面で知らせる（#2129）
 */
async function listUnlinkedMoneyForwardAssets(userId: string): Promise<string[]> {
    const categories = await prisma.category.findMany({
        where: { userId, isValuationTarget: true, valuationSource: "MONEYFORWARD", valuationAlias: null },
        select: { name: true },
    })
    return categories.map((category) => category.name)
}

/** 一括登録の1件。名称はZaim側の表記をそのまま使うため、クライアントからは受け取らない値がない。 */
export interface ZaimRegisterDraft {
    name: string
}

export type ZaimRegisterResult =
    | { success: true; created: number; skipped: string[] }
    | { success: false; error: string }

/** 新しく作るアセットの表示色。既存のカテゴリ数から順に選ぶだけで、意味は持たせない。 */
const NEW_CATEGORY_COLORS = [
    "#3b82f6", "#22c55e", "#f59e0b", "#a855f7", "#14b8a6",
    "#ef4444", "#6366f1", "#84cc16", "#ec4899", "#0ea5e9",
]

/**
 * どのアセットにも対応付いていないZaimの残高を返す。
 *
 * 「対応付いていない」の判定には**すべてのカテゴリ**の `valuationAlias` を使う
 * （`isValuationTarget` が false のカテゴリも含める）。自動取得の対象から外しただけの
 * アセットを未登録として出すと、同じ口座をもう1件作ってしまうため。
 * 名称がカテゴリ名と一致するものも、すでに手で作られているとみなして外す。
 */
export async function getUnregisteredZaimBalancesAction(): Promise<ZaimUnregisteredResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }

    try {
        const categories = await prisma.category.findMany({
            where: { userId: auth.userId },
            select: { id: true, name: true, valuationAlias: true },
        })

        const { snapshot, ...freshness } = await fetchZaimSnapshotFromAide()
        const { unmatched } = resolveZaimEntries(categories, snapshot)
        const unmatchedNames = new Set(unmatched)
        const existingNameKeys = new Set(categories.map((category) => toMatchKey(category.name)))

        const balances = snapshot.balances
            .filter((balance) => unmatchedNames.has(balance.name))
            .filter((balance) => !existingNameKeys.has(toMatchKey(balance.name)))
            // 投資資産には負債を入れない（#1617）。マイナス残高（カード・借入）は登録の候補に出さない
            .filter((balance) => balance.amount > 0)
            .map((balance) => ({
                name: balance.name,
                amount: balance.amount,
                lastUpdatedAt: balance.lastUpdatedAt,
            }))

        return { success: true, balances, freshness, unlinkedMoneyForward: await listUnlinkedMoneyForwardAssets(auth.userId) }
    } catch (error) {
        console.error("Zaim unregistered balances fetch failed:", error)
        return { success: false, error: describeZaimError(error) }
    }
}

/**
 * 選んだZaimの残高をアセットとして作る（Issue #344）。
 *
 * 名称をそのまま `valuationAlias` に入れるので、翌日以降は定期実行が評価額を更新する。
 * いまの残高も評価額として記録するが、記録日は**その行の最終更新が属する日**にする
 * （`resolveEntryRecordDayKey`。連携が止まっている口座は巡回日へ落ちる）。
 * 資産はすべて投資資産として作り、損益0（isCash）で持つ。マイナス残高（負債）は作らない（#1617）。
 */
export async function registerZaimBalancesAction(
    drafts: ZaimRegisterDraft[]
): Promise<ZaimRegisterResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }
    if (drafts.length === 0) return { success: true, created: 0, skipped: [] }

    try {
        const { snapshot, ...freshness } = await fetchZaimSnapshotFromAide()
        const amountByName = new Map(snapshot.balances.map((b) => [b.name, b] as const))
        const crawlDayKey = getCalendarDayKey(
            freshness.fetchedAt ? new Date(freshness.fetchedAt) : new Date()
        )

        const existing = await prisma.category.findMany({
            where: { userId: auth.userId },
            select: { name: true, valuationAlias: true, order: true, valuationOrder: true },
        })
        const taken = new Set<string>()
        for (const category of existing) {
            taken.add(toMatchKey(category.name))
            for (const aliasKey of splitAliases(category.valuationAlias)) taken.add(aliasKey)
        }

        let nextOrder = existing.reduce((max, c) => Math.max(max, c.order ?? 0), -1) + 1
        let nextValuationOrder =
            existing.reduce((max, c) => Math.max(max, c.valuationOrder ?? 0), -1) + 1
        let colorIndex = existing.length

        const skipped: string[] = []
        let created = 0

        for (const draft of drafts) {
            const name = draft.name.trim()
            const balance = amountByName.get(name)
            const nameKey = toMatchKey(name)

            if (!name || name.length > 50 || !balance || balance.amount <= 0 || taken.has(nameKey)) {
                skipped.push(draft.name)
                continue
            }
            taken.add(nameKey)

            const category = await prisma.category.create({
                data: {
                    userId: auth.userId,
                    name,
                    color: NEW_CATEGORY_COLORS[colorIndex++ % NEW_CATEGORY_COLORS.length],
                    order: nextOrder++,
                    valuationOrder: nextValuationOrder++,
                    isValuationTarget: true,
                    valuationAlias: name,
                    // 資産はすべて投資資産として数える（#1617）。Zaimの残高は取得原価が分からないので、
                    // 損益0（原価＝評価額）で持つ isCash だけを立てる
                    isCash: true,
                },
            })

            const dayKey = resolveEntryRecordDayKey(balance.lastUpdatedAt, crawlDayKey)
            const planned = await planAssetSnapshotWrite({
                categoryId: category.id,
                userId: auth.userId,
                date: parseValuationDateInput(dayKey),
                value: balance.amount,
            })
            // 作ったばかりのカテゴリにその日の評価額がある状態はありえないが、
            // 万一そうなっても上書きの確認を出す相手がいないため、その1件だけ諦める。
            if ("operations" in planned) await prisma.$transaction(planned.operations)

            created++
        }

        revalidatePath("/data-fetch")
        revalidatePath("/")
        revalidatePath("/assets")
        revalidateUserDashboard(auth.userId)

        return { success: true, created, skipped }
    } catch (error) {
        console.error("Zaim bulk register failed:", error)
        return { success: false, error: describeZaimError(error) }
    }
}

export type ZaimHoldingCandidatesResult =
    | {
          success: true
          candidates: ZaimHoldingCandidate[]
          freshness: ZaimFreshness
          unlinkedMoneyForward: string[]
      }
    | { success: false; error: string }

/** 保有銘柄の一括登録の1件。中身はサーバー側で取り直すので、表記（`valuationAlias`）だけを受け取る。 */
export interface ZaimHoldingRegisterDraft {
    alias: string
}

/** `valuationAlias`（MySQLの `VARCHAR(191)`）に入る長さ */
const VALUATION_ALIAS_MAX_LENGTH = 191

/**
 * 候補を組み立てる。画面の表示と登録の両方で同じ判定を使う。
 *
 * 未対応かどうかは**すべてのカテゴリ**で判定し（自動取得から外しただけの銘柄をもう1件作らないため）、
 * 口座の合計をいま反映しているかは**自動取得の対象のカテゴリだけ**で判定する（対象外のアセットは合計を受け取っていない）。
 */
async function loadZaimHoldingCandidates(userId: string) {
    const categories = await prisma.category.findMany({
        where: { userId },
        select: { id: true, name: true, valuationAlias: true, isValuationTarget: true },
        orderBy: [{ valuationOrder: "asc" }, { id: "asc" }],
    })

    const aideSnapshot = await fetchZaimSnapshotFromAide()
    const { snapshot } = aideSnapshot
    const { unmatched } = resolveZaimEntries(categories, snapshot)
    const { entries } = resolveZaimEntries(
        categories.filter((category) => category.isValuationTarget),
        snapshot
    )
    const candidates = buildZaimHoldingCandidates(
        snapshot,
        unmatched,
        findAccountTotalCategories(snapshot, entries),
        categories.map((category) => category.name)
    )
    return { candidates, categories, aideSnapshot }
}

/**
 * どのアセットにも対応付いていない保有銘柄を、登録の候補として返す（#1726）。
 * 口座の合計をアセットとして持っている口座の銘柄も、理由を付けて返す（画面では選べない）。
 */
export async function getUnregisteredZaimHoldingsAction(): Promise<ZaimHoldingCandidatesResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }

    try {
        const { candidates, aideSnapshot } = await loadZaimHoldingCandidates(auth.userId)
        const { snapshot, ...freshness } = aideSnapshot
        void snapshot
        return { success: true, candidates, freshness, unlinkedMoneyForward: await listUnlinkedMoneyForwardAssets(auth.userId) }
    } catch (error) {
        console.error("Zaim unregistered holdings fetch failed:", error)
        return { success: false, error: describeZaimError(error) }
    }
}

/**
 * 選んだ保有銘柄をアセットとして作る（#1726）。
 *
 * `valuationAlias` に `口座名/銘柄名`（一部の行だけ残った同名銘柄は `#N` 付き）を入れるので、翌晩から定期実行が
 * 評価額を更新する。いまの評価額も、行の最終更新が属する日で記録する（`registerZaimBalancesAction` と同じ）。
 *
 * 残高一覧と違い、**損益0（isCash）にはしない。** 銘柄は取得原価が意味を持つため、手で作る資産と同じ扱いにし、
 * 取得原価は資産詳細の「入金・投資」で記録してもらう。
 * 口座の合計をアセットとして反映している口座の銘柄は、画面を経由しない呼び出しでも作らない（二重計上になる）。
 */
export async function registerZaimHoldingsAction(
    drafts: ZaimHoldingRegisterDraft[]
): Promise<ZaimRegisterResult> {
    const auth = await authorizeZaimUser()
    if ("error" in auth) return { success: false, error: auth.error }
    if (drafts.length === 0) return { success: true, created: 0, skipped: [] }

    try {
        const { candidates, categories, aideSnapshot } = await loadZaimHoldingCandidates(auth.userId)
        const candidateByKey = new Map(candidates.map((c) => [toMatchKey(c.alias), c] as const))
        const crawlDayKey = getCalendarDayKey(
            aideSnapshot.fetchedAt ? new Date(aideSnapshot.fetchedAt) : new Date()
        )

        const takenAliases = new Set<string>()
        for (const category of categories) {
            for (const aliasKey of splitAliases(category.valuationAlias)) takenAliases.add(aliasKey)
        }
        const orders = await prisma.category.aggregate({
            where: { userId: auth.userId },
            _max: { order: true, valuationOrder: true },
        })
        let nextOrder = (orders._max.order ?? -1) + 1
        let nextValuationOrder = (orders._max.valuationOrder ?? -1) + 1
        let colorIndex = categories.length

        const skipped: string[] = []
        let created = 0

        for (const draft of drafts) {
            const aliasKey = toMatchKey(draft.alias)
            const candidate = candidateByKey.get(aliasKey)
            if (
                !candidate ||
                candidate.accountTotalCategory !== null ||
                candidate.alias.length > VALUATION_ALIAS_MAX_LENGTH ||
                takenAliases.has(aliasKey)
            ) {
                skipped.push(draft.alias)
                continue
            }
            takenAliases.add(aliasKey)

            const category = await prisma.category.create({
                data: {
                    userId: auth.userId,
                    name: candidate.categoryName,
                    color: NEW_CATEGORY_COLORS[colorIndex++ % NEW_CATEGORY_COLORS.length],
                    order: nextOrder++,
                    valuationOrder: nextValuationOrder++,
                    isValuationTarget: true,
                    valuationAlias: candidate.alias,
                },
            })

            const dayKey = resolveEntryRecordDayKey(candidate.lastUpdatedAt, crawlDayKey)
            const planned = await planAssetSnapshotWrite({
                categoryId: category.id,
                userId: auth.userId,
                date: parseValuationDateInput(dayKey),
                value: candidate.amount,
            })
            if ("operations" in planned) await prisma.$transaction(planned.operations)

            created++
        }

        revalidatePath("/data-fetch")
        revalidatePath("/")
        revalidatePath("/assets")
        revalidateUserDashboard(auth.userId)

        return { success: true, created, skipped }
    } catch (error) {
        console.error("Zaim holdings bulk register failed:", error)
        return { success: false, error: describeZaimError(error) }
    }
}
