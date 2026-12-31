/**
 * 明細が届く口座の、Zaimの現在の残高を読む（Issue #881）。突き合わせの決まりは `lib/ledger-external-balance.ts`。
 *
 * AIDEのキャッシュ（`/api/money/summary`）を読むだけで、Zaimへは取りに行かない・書き込まない。
 * 画面を開いたあとに別に呼ぶので、AIDEが遅くても家計簿の表示は待たせない。
 * 読めた残高は保存し、読めなかった口座には最後に保存した残高を `saved` で返す（#2194）。
 */
import { prisma } from "@/lib/prisma"
import { describeZaimAideError, fetchZaimSnapshotFromAide, ZaimAideError, type ZaimPoint } from "@/lib/zaim-aide"
import { hasAccountDetail, MF_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { fetchMfInstitutionBalances, pickMfBalanceSources, withoutPointMappings, type MfInstitutionBalances } from "@/lib/ledger-sources/mf/balances"
import { parseMfMileage } from "@/lib/etc-mileage"
import { saveMfMileage } from "@/lib/ledger-mileage-service"
import { balanceSourceAt, type AccountBalanceSetting } from "@/lib/ledger-sources/routing"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { loadUsesZaimForLedger } from "@/lib/zaim-usage"
import {
    explainUnmatchedBalances,
    isDebtAccount,
    matchExternalBalances,
    pickSavedBalances,
    takesExternalBalance,
    type ExternalBalance,
    type ExternalBalanceAccount,
    type SavedExternalBalance,
} from "@/lib/ledger-external-balance"
import { fillMissingPoints, isMigratedPoint, pointsToRecord, savedPoints, zaimPointKey, type PointSettingView } from "@/lib/ledger-points"

export interface UnmatchedBalance {
    accountId: number
    reason: string
}

/** 理由を出すのは、カード・ローンと、残高の取得元を指定した口座（#2193） */
function explains(account: { kind: string; purpose: string | null; balanceProvider?: string | null }): boolean {
    return account.kind !== "SECURITIES" && (isDebtAccount(account) || account.balanceProvider != null)
}

function toUnmatched(accounts: readonly (ExternalBalanceAccount & { kind: string; purpose: string | null })[], reasons: ReadonlyMap<number, string>): UnmatchedBalance[] {
    return accounts.flatMap((a) => {
        const reason = reasons.get(a.id)
        return reason && explains(a) ? [{ accountId: a.id, reason }] : []
    })
}

/** MEの読み取りの状態（#2159）。`warning` は停止・遅れ・失敗の理由で、問題が無ければ null */
export interface MfReadStatus {
    /** AIDEがMEを読んだ時刻（ISO8601）。MEが金融機関から取った時刻とは別 */
    fetchedAt: string | null
    warning: string | null
}

export interface ExternalBalancesView {
    /** AIDEがZaimを巡回した時刻（ISO8601） */
    fetchedAt: string | null
    /** Zaimの残高を読めなかった理由。読めなくてもMEの残高は返す（#2159・#2192） */
    zaimError: string | null
    /** MEの残高を使う口座が無ければ null */
    mf: MfReadStatus | null
    balances: ExternalBalance[]
    /** 残高を取るのに使えなかった口座と理由（#2193）。画面は家計簿の計算の残高を出す */
    unmatched: UnmatchedBalance[]
    /** 今回読めなかった口座の、最後に保存した残高（#2194）。`balances` と違い、口座の残高としては扱わない */
    saved: SavedExternalBalance[]
    /** Zaimのポイント・マイル（#1533）。`includePoints` を付けなければ常に空 */
    points: ZaimPoint[]
    /** Zaim由来のポイントごとの設定（表示名・色・非表示。キーは `zaim:<ポイント名>`。#1603） */
    pointSettings: Record<string, PointSettingView>
    /** ETCマイレージの値をMEから保存し直した（#2230）。画面はサーバーで描いた値を読み直す */
    mileageUpdated: boolean
}

/**
 * `includePoints` は口座タブの表示だけが付ける。付けると明細が届く口座が無くてもAIDEを読む。
 * Zaimを使う口座が無い・ポイントをすべて口座へ移したときは、ポイントのためにZaimを読まない（#2192・#2195）。
 * Zaimを読まない・読めないときのポイントは、最後に見た残高で返す（口座へ移せるように。#2195）。移したポイントは返さない。
 * 残高合わせ（`reconcileExternalBalancesAction`）は付けないので、ポイントのためにAIDEへ依存が増えない。
 */
export async function loadExternalBalances(userId: string, options: { includePoints?: boolean } = {}): Promise<ExternalBalancesView> {
    const [accounts, mappings] = await Promise.all([
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, name: true, hasStatementFeed: true, kind: true, purpose: true, importProvider: true, importSwitchDate: true, balanceProvider: true, mileageEnabled: true },
        }),
        prisma.ledgerSourceAccountMapping.findMany({
            where: { userId, target: "ACCOUNT", accountId: { not: null } },
            select: { provider: true, externalName: true, accountId: true, retired: true },
        }),
    ])
    // 残高の照合とETCマイレージで、AIDEを読むのは1回にする
    let mfRequest: Promise<MfInstitutionBalances> | null = null
    const readMf = () => (mfRequest ??= fetchMfInstitutionBalances())
    const [view, mileageUpdated] = await Promise.all([
        readExternalBalances(userId, accounts, mappings, options.includePoints === true, readMf),
        syncMfMileage(userId, accounts.filter((a) => a.mileageEnabled).map((a) => a.id), readMf),
    ])
    await saveFetchedBalances(userId, view)
    return { ...view, mileageUpdated, saved: await loadSavedBalances(userId, accounts, view.balances) }
}

/**
 * ETCマイレージを出す口座があれば、残高の照合対象が無くてもMEを読んで還元額・ポイント数を保存する（#2230）。
 * 読めない・保存できないときは前の値を残し、ほかの残高の表示は止めない
 */
async function syncMfMileage(userId: string, accountIds: number[], readMf: () => Promise<MfInstitutionBalances>): Promise<boolean> {
    if (accountIds.length === 0) return false
    try {
        const value = parseMfMileage((await readMf()).pointRows, getCalendarDayKey(new Date()))
        return value ? await saveMfMileage(userId, accountIds, value) : false
    } catch (error) {
        console.error("[ledger] ETCマイレージの値をMEから取り込めませんでした", error)
        return false
    }
}

/** 保存に失敗しても、読めた残高は画面に出す */
async function saveFetchedBalances(userId: string, view: Omit<ExternalBalancesView, "saved" | "mileageUpdated">): Promise<void> {
    for (const balance of view.balances) {
        const provider = balance.provider ?? ZAIM_PROVIDER
        const fetchedAt = (provider === MF_PROVIDER ? view.mf?.fetchedAt : view.fetchedAt) ?? null
        const data = {
            userId,
            provider,
            sourceName: balance.zaimName,
            amount: Math.round(balance.amount),
            sourceUpdatedAt: parseTime(balance.lastUpdatedAt),
            fetchedAt: parseTime(fetchedAt) ?? new Date(),
        }
        try {
            await prisma.ledgerFetchedBalance.upsert({
                where: { accountId: balance.accountId },
                create: { accountId: balance.accountId, ...data },
                update: data,
            })
        } catch (error) {
            console.error("[ledger] 取得した残高を保存できませんでした", error)
        }
    }
}

function parseTime(value: string | null): Date | null {
    if (!value) return null
    const time = new Date(value)
    return Number.isNaN(time.getTime()) ? null : time
}

async function loadSavedBalances(
    userId: string,
    accounts: readonly AccountBalanceSetting[],
    live: readonly ExternalBalance[]
): Promise<SavedExternalBalance[]> {
    try {
        const rows = await prisma.ledgerFetchedBalance.findMany({ where: { userId } })
        return pickSavedBalances(accounts, live, rows, getCalendarDayKey(new Date()))
    } catch (error) {
        console.error("[ledger] 保存した残高を読めませんでした", error)
        return []
    }
}

async function readExternalBalances(
    userId: string,
    accounts: readonly (ExternalBalanceAccount & { kind: string; purpose: string | null; importProvider: string | null; importSwitchDate: string | null })[],
    mappings: { provider: string; externalName: string; accountId: number | null; retired: boolean }[],
    includePoints: boolean,
    readMf: () => Promise<MfInstitutionBalances>
): Promise<Omit<ExternalBalancesView, "saved" | "mileageUpdated">> {
    // 残高の取得元ごとに分ける。「取らない」の口座はどちらにも入れない（#2193）
    const today = getCalendarDayKey(new Date())
    const zaimAccounts = accounts.filter((a) => balanceSourceAt(a, today) === ZAIM_PROVIDER)
    const mfAccounts = accounts.filter((a) => balanceSourceAt(a, today) === MF_PROVIDER)
    const settings = includePoints
        ? await prisma.ledgerPointSetting.findMany({
              where: { userId, itemKey: { startsWith: "zaim:" } },
              select: { itemKey: true, displayName: true, color: true, hidden: true, lastSeenAmount: true, accountId: true },
              orderBy: { id: "asc" },
          })
        : []
    const pointSettings = Object.fromEntries(settings.map((s) => [s.itemKey, { displayName: s.displayName, color: s.color, hidden: s.hidden }]))
    const none = { fetchedAt: null, zaimError: null, points: savedPoints(settings), pointSettings }
    if (!includePoints && !accounts.some(takesExternalBalance)) return { ...none, mf: null, balances: [], unmatched: [] }

    // Zaimを読めなくてもMEの残高か理由を出せるよう、別々に読む（#2159。`loadMfBalances` は例外を投げない）
    const mfLoading = loadMfBalances(mfAccounts, mappings.filter((m) => m.provider === MF_PROVIDER), new Set(accounts.filter((a) => a.kind === "POINT").map((a) => a.id)), readMf)
    // 残高合わせはZaimの残高を使う口座があるときだけ、口座タブはZaimを使っていて、口座へ移していないポイントがあればそのためにも読む
    const wantsPoints = includePoints && !(settings.length > 0 && settings.every(isMigratedPoint))
    const readZaim = (wantsPoints || zaimAccounts.length > 0) && (await loadUsesZaimForLedger(userId))
    if (!readZaim) {
        const mf = await mfLoading
        return { ...none, mf: mf.status, balances: [...mf.balances.values()], unmatched: mf.unmatched }
    }
    let snapshot
    try {
        snapshot = await fetchZaimSnapshotFromAide()
    } catch (error) {
        const reason = error instanceof ZaimAideError ? new Error(describeZaimAideError(error.reason)) : error
        console.error("[ledger] Zaimの残高を読めませんでした", error)
        const mf = await mfLoading
        const zaimError = reason instanceof Error ? reason.message : "AIDEから読めませんでした"
        return { ...none, zaimError, mf: mf.status, balances: [...mf.balances.values()], unmatched: mf.unmatched }
    }
    const zaimMappings = mappings.filter((m) => m.provider === ZAIM_PROVIDER)
    const matched = matchExternalBalances(zaimAccounts, zaimMappings, snapshot.snapshot.balances)
    const zaimUnmatched = toUnmatched(zaimAccounts, explainUnmatchedBalances(zaimAccounts, zaimMappings, snapshot.snapshot.balances))
    const mf = await mfLoading
    for (const [id, balance] of mf.balances) matched.set(id, balance)
    const unmatched = [...zaimUnmatched, ...mf.unmatched]
    if (!includePoints) return { ...none, fetchedAt: snapshot.fetchedAt, mf: mf.status, balances: [...matched.values()], unmatched }

    // Zaimが返さなくなった（0ptで一覧から外れた）ポイントを0ptで残す。記録は残高が変わったときだけ書く（#1603）
    const pointsPresent = snapshot.snapshot.pointsPresent === true
    // `points` の無い古いキャッシュでは、最後に見た残高を出す。口座へ移したポイントは出さない（#2195）
    const migrated = new Set(settings.filter(isMigratedPoint).map((s) => s.itemKey))
    const points = pointsPresent
        ? fillMissingPoints(snapshot.snapshot.points, settings, pointsPresent).filter((p) => !migrated.has(zaimPointKey(p.name)))
        : none.points
    if (pointsPresent) {
        for (const r of pointsToRecord(snapshot.snapshot.points, settings)) {
            await prisma.ledgerPointSetting.upsert({
                where: { userId_itemKey: { userId, itemKey: r.itemKey } },
                create: { userId, itemKey: r.itemKey, lastSeenAmount: r.amount },
                update: { lastSeenAmount: r.amount },
            })
        }
    }
    return {
        fetchedAt: snapshot.fetchedAt,
        zaimError: null,
        mf: mf.status,
        balances: [...matched.values()],
        unmatched,
        points,
        pointSettings,
    }
}

/**
 * 残高の取得元がMEの口座の残高。カード・負債の口座は負債、ほかは預金の合計を当てる。証券の口座は
 * 預金だけでは中身と合わないので照合しない（内訳の行を対応付けた口座は、その行の残高を当てる。#2140）。
 * MEが読めなくても、Zaimの残高は出す（理由は `status.warning` に入れる）
 */
async function loadMfBalances(
    accounts: readonly (ExternalBalanceAccount & { kind: string; purpose: string | null })[],
    allMappings: readonly { externalName: string; accountId: number | null; retired: boolean }[],
    pointAccountIds: ReadonlySet<number>,
    readMf: () => Promise<MfInstitutionBalances>
): Promise<{ balances: Map<number, ExternalBalance>; status: MfReadStatus | null; unmatched: UnmatchedBalance[] }> {
    const result = new Map<number, ExternalBalance>()
    const targets = accounts.filter(
        (a) => a.kind !== "SECURITIES" || allMappings.some((m) => m.accountId === a.id && hasAccountDetail(MF_PROVIDER, m.externalName))
    )
    if (targets.length === 0) return { balances: result, status: null, unmatched: [] }
    let balances
    try {
        balances = await readMf()
    } catch (error) {
        console.error("[ledger] MEの残高を読めませんでした", error)
        const reason = error instanceof ZaimAideError ? describeZaimAideError(error.reason) : "応答を読み取れませんでした"
        const failed = new Map(targets.map((a) => [a.id, "MEの残高を読めませんでした"]))
        return { balances: result, status: { fetchedAt: null, warning: `マネーフォワード MEの残高を読めませんでした：${reason}` }, unmatched: toUnmatched(targets, failed) }
    }
    const rowOnlyAccountIds = new Set(targets.filter((a) => a.kind === "SECURITIES").map((a) => a.id))
    const reasons = new Map<number, string>()
    const mappings = withoutPointMappings(allMappings, pointAccountIds, balances)
    // ポイントの口座は、対応付けたポイント・マイルの行の数量を当てる（#2195）。預金の行に対応付けた口座は今までどおり預金を使う
    const depositNames = new Set([...balances.depositRows, ...balances.deposits].map((r) => r.name))
    const usesPointRow = (id: number) => !allMappings.some((m) => m.accountId === id && !m.retired && depositNames.has(m.externalName.trim()))
    const pointTargets = targets.filter((a) => a.kind === "POINT" && usesPointRow(a.id))
    for (const [id, balance] of matchExternalBalances(pointTargets, allMappings, balances.pointRows)) result.set(id, { ...balance, provider: MF_PROVIDER })
    for (const [id, reason] of explainUnmatchedBalances(pointTargets, allMappings, balances.pointRows)) {
        reasons.set(id, allMappings.some((m) => m.accountId === id && !m.retired) ? reason : "MEのポイントと対応付けていません（データ取得の「口座の対応」で選べます）")
    }
    for (const [list, rows, totals, otherRows] of [
        [targets.filter((a) => !isDebtAccount(a) && !(a.kind === "POINT" && usesPointRow(a.id))), balances.depositRows, balances.deposits, balances.liabilityRows],
        [targets.filter(isDebtAccount), balances.liabilityRows, balances.liabilities, balances.depositRows],
    ] as const) {
        const source = pickMfBalanceSources(totals, rows, mappings, { otherRows, rowOnlyAccountIds })
        for (const [id, balance] of matchExternalBalances(list, mappings, source)) result.set(id, { ...balance, provider: MF_PROVIDER })
        for (const [id, reason] of explainUnmatchedBalances(list, mappings, source, totals)) reasons.set(id, reason)
    }
    if (balances.liabilitiesUnavailable) {
        for (const a of targets.filter(isDebtAccount)) {
            if (!result.has(a.id)) reasons.set(a.id, "MEの負債（カード・ローン）の残高を読めませんでした")
        }
    }
    return { balances: result, status: { fetchedAt: balances.fetchedAt, warning: balances.warning }, unmatched: toUnmatched(targets, reasons) }
}
