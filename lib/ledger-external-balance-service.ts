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
import { fetchMfInstitutionBalances, pickMfBalanceSources } from "@/lib/ledger-sources/mf/balances"
import { isMfAccountAt } from "@/lib/ledger-sources/routing"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { loadUsesZaimForLedger } from "@/lib/zaim-usage"
import { matchExternalBalances, pickSavedBalances, type ExternalBalance, type SavedExternalBalance } from "@/lib/ledger-external-balance"
import { fillMissingPoints, pointsToRecord, type PointSettingView } from "@/lib/ledger-points"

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
    /** 今回読めなかった口座の、最後に保存した残高（#2194）。`balances` と違い、口座の残高としては扱わない */
    saved: SavedExternalBalance[]
    /** Zaimのポイント・マイル（#1533）。`includePoints` を付けなければ常に空 */
    points: ZaimPoint[]
    /** Zaim由来のポイントごとの設定（表示名・色・非表示。キーは `zaim:<ポイント名>`。#1603） */
    pointSettings: Record<string, PointSettingView>
}

/**
 * `includePoints` は口座タブの表示だけが付ける。付けると明細が届く口座が無くてもAIDEを読む。
 * Zaimを使う口座が無ければZaimは読まず、Zaimのポイントも出さない（#2192）。
 * 残高合わせ（`reconcileExternalBalancesAction`）は付けないので、ポイントのためにAIDEへ依存が増えない。
 */
export async function loadExternalBalances(userId: string, options: { includePoints?: boolean } = {}): Promise<ExternalBalancesView> {
    const [accounts, mappings] = await Promise.all([
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, name: true, hasStatementFeed: true, kind: true, purpose: true, importProvider: true, importSwitchDate: true },
        }),
        prisma.ledgerSourceAccountMapping.findMany({
            where: { userId, target: "ACCOUNT", accountId: { not: null } },
            select: { provider: true, externalName: true, accountId: true, retired: true },
        }),
    ])
    const view = await readExternalBalances(userId, accounts, mappings, options.includePoints === true)
    await saveFetchedBalances(userId, view)
    return { ...view, saved: await loadSavedBalances(userId, accounts, view.balances) }
}

/** 保存に失敗しても、読めた残高は画面に出す */
async function saveFetchedBalances(userId: string, view: Omit<ExternalBalancesView, "saved">): Promise<void> {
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
    accounts: readonly { id: number; hasStatementFeed: boolean }[],
    live: readonly ExternalBalance[]
): Promise<SavedExternalBalance[]> {
    try {
        const rows = await prisma.ledgerFetchedBalance.findMany({ where: { userId } })
        return pickSavedBalances(accounts, live, rows)
    } catch (error) {
        console.error("[ledger] 保存した残高を読めませんでした", error)
        return []
    }
}

async function readExternalBalances(
    userId: string,
    accounts: { id: number; name: string; hasStatementFeed: boolean; kind: string; purpose: string | null; importProvider: string | null; importSwitchDate: string | null }[],
    mappings: { provider: string; externalName: string; accountId: number | null; retired: boolean }[],
    includePoints: boolean
): Promise<Omit<ExternalBalancesView, "saved">> {
    // MEへ切り替え済みの口座はMEの残高を使う（#2130）
    const today = getCalendarDayKey(new Date())
    const zaimAccounts = accounts.filter((a) => !isMfAccountAt(a, today))
    const mfAccounts = accounts.filter((a) => isMfAccountAt(a, today))
    if (!includePoints && !accounts.some((a) => a.hasStatementFeed)) return { fetchedAt: null, zaimError: null, mf: null, balances: [], points: [], pointSettings: {} }

    // Zaimを読めなくてもMEの残高か理由を出せるよう、別々に読む（#2159。`loadMfBalances` は例外を投げない）
    const mfLoading = loadMfBalances(mfAccounts, mappings.filter((m) => m.provider === MF_PROVIDER))
    // 残高合わせはZaimの残高を使う口座があるときだけ、口座タブはZaimを使っていればポイントのためにも読む
    const readZaim = (includePoints || zaimAccounts.some((a) => a.hasStatementFeed)) && (await loadUsesZaimForLedger(userId))
    if (!readZaim) {
        const mf = await mfLoading
        return { fetchedAt: null, zaimError: null, mf: mf.status, balances: [...mf.balances.values()], points: [], pointSettings: {} }
    }
    let snapshot
    try {
        snapshot = await fetchZaimSnapshotFromAide()
    } catch (error) {
        const reason = error instanceof ZaimAideError ? new Error(describeZaimAideError(error.reason)) : error
        console.error("[ledger] Zaimの残高を読めませんでした", error)
        const mf = await mfLoading
        const zaimError = reason instanceof Error ? reason.message : "AIDEから読めませんでした"
        return { fetchedAt: null, zaimError, mf: mf.status, balances: [...mf.balances.values()], points: [], pointSettings: {} }
    }
    const matched = zaimAccounts.some((a) => a.hasStatementFeed)
        ? matchExternalBalances(zaimAccounts, mappings.filter((m) => m.provider === ZAIM_PROVIDER), snapshot.snapshot.balances)
        : new Map<number, ExternalBalance>()
    const mf = await mfLoading
    for (const [id, balance] of mf.balances) matched.set(id, balance)
    if (!includePoints) return { fetchedAt: snapshot.fetchedAt, zaimError: null, mf: mf.status, balances: [...matched.values()], points: [], pointSettings: {} }

    // Zaimが返さなくなった（0ptで一覧から外れた）ポイントを0ptで残す。記録は残高が変わったときだけ書く（#1603）
    const settings = await prisma.ledgerPointSetting.findMany({
        where: { userId, itemKey: { startsWith: "zaim:" } },
        select: { itemKey: true, displayName: true, color: true, hidden: true, lastSeenAmount: true },
    })
    const pointsPresent = snapshot.snapshot.pointsPresent === true
    const points = fillMissingPoints(snapshot.snapshot.points, settings, pointsPresent)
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
        points,
        pointSettings: Object.fromEntries(settings.map((s) => [s.itemKey, { displayName: s.displayName, color: s.color, hidden: s.hidden }])),
    }
}

/**
 * MEへ切り替えた口座の残高。カード・負債の口座は負債、ほかは預金の合計を当てる。証券の口座は
 * 預金だけでは中身と合わないので照合しない（内訳の行を対応付けた口座は、その行の残高を当てる。#2140）。
 * MEが読めなくても、Zaimの残高は出す（理由は `status.warning` に入れる）
 */
async function loadMfBalances(
    accounts: readonly { id: number; name: string; hasStatementFeed: boolean; kind: string; purpose: string | null }[],
    mappings: readonly { externalName: string; accountId: number | null; retired: boolean }[]
): Promise<{ balances: Map<number, ExternalBalance>; status: MfReadStatus | null }> {
    const result = new Map<number, ExternalBalance>()
    const targets = accounts.filter(
        (a) => a.hasStatementFeed && (a.kind !== "SECURITIES" || mappings.some((m) => m.accountId === a.id && hasAccountDetail(MF_PROVIDER, m.externalName)))
    )
    if (targets.length === 0) return { balances: result, status: null }
    let balances
    try {
        balances = await fetchMfInstitutionBalances()
    } catch (error) {
        console.error("[ledger] MEの残高を読めませんでした", error)
        const reason = error instanceof ZaimAideError ? describeZaimAideError(error.reason) : "応答を読み取れませんでした"
        return { balances: result, status: { fetchedAt: null, warning: `マネーフォワード MEの残高を読めませんでした：${reason}` } }
    }
    const isDebt = (a: { kind: string; purpose: string | null }) => a.kind === "CARD" || a.purpose === "CREDIT_CARD" || a.purpose === "DEBT"
    const rowOnlyAccountIds = new Set(targets.filter((a) => a.kind === "SECURITIES").map((a) => a.id))
    const deposits = pickMfBalanceSources(balances.deposits, balances.depositRows, mappings, { otherRows: balances.liabilityRows, rowOnlyAccountIds })
    const liabilities = pickMfBalanceSources(balances.liabilities, balances.liabilityRows, mappings, { otherRows: balances.depositRows, rowOnlyAccountIds })
    for (const [list, source] of [
        [targets.filter((a) => !isDebt(a)), deposits],
        [targets.filter(isDebt), liabilities],
    ] as const) {
        for (const [id, balance] of matchExternalBalances(list, mappings, source)) result.set(id, { ...balance, provider: MF_PROVIDER })
    }
    return { balances: result, status: { fetchedAt: balances.fetchedAt, warning: balances.warning } }
}
