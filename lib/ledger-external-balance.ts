/**
 * 明細が届く口座の残高を、Zaimの現在の残高で出す（Issue #881）。DBに触らない純粋な関数。
 * 読み込みは `lib/ledger-external-balance-service.ts`。
 *
 * 家計簿の計算の残高（`lib/ledger-balance.ts`）は、遅れて届く明細や取り込み漏れですぐずれる。
 * カード・銀行のようにZaimが金融機関から残高を取っている口座は、その値をそのまま口座の残高として出し、
 * 家計簿の計算は差を見るためだけに並べる。表示のために残高調整の取引は作らない（収支・履歴に触らない）。
 * 差を消したいときは、利用者が「Zaimの残高に合わせる」を押したときだけ直す
 * （`planExternalReconciliation`・`lib/ledger-service.ts` の `reconcileAccountBalances`）。
 * 差の多くは、取り込みを始めた日（初期残高の基準日）より前の残高が初期残高に入っていないことによるので、
 * 既定では差を初期残高へ足す。今日の残高調整の取引として残すこともできる。
 */
import { isExcludedFromReconcile } from "@/lib/ledger-account-holdings"
import { baseAccountName, hasAccountDetail, MF_PROVIDER, NO_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { balanceSourceAt, type AccountBalanceSetting } from "@/lib/ledger-sources/routing"
import { getCalendarDayKey } from "@/lib/valuation-day"

export interface ExternalBalanceAccount {
    id: number
    name: string
    hasStatementFeed: boolean
    /** 残高の取得元の指定（#2193）。指定があれば、明細が届かない口座も対象にする */
    balanceProvider?: string | null
}

/** 取得した残高を使う口座か（#2193）。「取らない」は使わない。指定が無ければ明細が届く口座だけ */
export function takesExternalBalance(account: Pick<ExternalBalanceAccount, "hasStatementFeed" | "balanceProvider">): boolean {
    if (account.balanceProvider === NO_PROVIDER) return false
    return hasBalanceProvider(account) || account.hasStatementFeed
}

/** 残高の取得元にZaimかMEを指定した口座か */
function hasBalanceProvider(account: { balanceProvider?: string | null }): boolean {
    return account.balanceProvider === ZAIM_PROVIDER || account.balanceProvider === MF_PROVIDER
}

/** カード・ローンのように、残高がマイナス（負債）の側にある口座か */
export function isDebtAccount(account: { kind: string; purpose: string | null }): boolean {
    return account.kind === "CARD" || account.purpose === "CREDIT_CARD" || account.purpose === "LIABILITY"
}

export interface ExternalBalanceMapping {
    /** Zaimでの口座名（取り込みの「口座名の対応」） */
    externalName: string
    accountId: number | null
    /** 旧口座の名前（#2104）。残高の照合には使わない */
    retired?: boolean
}

export interface ExternalBalanceSource {
    name: string
    amount: number
    /** Zaimが金融機関から残高を取得した時刻（ISO8601）。連携していない口座は null */
    lastUpdatedAt: string | null
}

export interface ExternalBalance {
    accountId: number
    /** 使ったZaimの口座名（MEの口座はMEの金融機関名） */
    zaimName: string
    /** MEの残高なら "mf"（#2130） */
    provider?: string
    amount: number
    lastUpdatedAt: string | null
}

/**
 * 口座ごとにZaimの残高を1つ選ぶ。
 *
 * - 対象は `takesExternalBalance` の口座だけ（指定の無い現金・PayPayは家計簿の計算を正とする）
 * - 候補の名前は「口座名の対応」でその口座に対応付けたZaimの口座名と、口座そのものの名前
 * - 「旧口座」にした名前は候補から除く（口座そのものの名前と同じでも除く。#2104）
 * - 候補に当たる残高がちょうど1つのときだけ使う。2つ以上なら決められないので使わない
 * - 1つの残高が2つ以上の口座の候補になったときも、どれに付けるか決められないので使わない
 */
export function matchExternalBalances(
    accounts: readonly ExternalBalanceAccount[],
    mappings: readonly ExternalBalanceMapping[],
    balances: readonly ExternalBalanceSource[]
): Map<number, ExternalBalance> {
    const hitsById = balanceCandidates(accounts, mappings, balances)
    const claims = balanceClaims(hitsById)
    const result = new Map<number, ExternalBalance>()
    for (const [accountId, hits] of hitsById) {
        const [source] = hits
        if (hits.length !== 1 || (claims.get(source)?.length ?? 0) > 1) continue
        result.set(accountId, { accountId, zaimName: source.name, amount: source.amount, lastUpdatedAt: source.lastUpdatedAt })
    }
    return result
}

/**
 * 残高を使えなかった口座と、その理由（#2193）。`matchExternalBalances` と同じ入力を渡す。
 * `totals` は内訳に分ける前の金融機関ごとの合計（MEだけ）で、合計しか無いカードの理由を分けるのに使う
 */
export function explainUnmatchedBalances(
    accounts: readonly ExternalBalanceAccount[],
    mappings: readonly ExternalBalanceMapping[],
    balances: readonly ExternalBalanceSource[],
    totals: readonly ExternalBalanceSource[] = []
): Map<number, string> {
    const hitsById = balanceCandidates(accounts, mappings, balances)
    const claims = balanceClaims(hitsById)
    const names = new Map(accounts.map((a) => [a.id, a.name]))
    const totalNames = new Set(totals.map((t) => t.name.trim()))
    const result = new Map<number, string>()
    for (const [accountId, hits] of hitsById) {
        if (hits.length > 1) {
            result.set(accountId, `当てはまる残高が複数あり（${hits.map((h) => h.name).join("、")}）、どれか決められません`)
            continue
        }
        if (hits.length === 1) {
            const others = (claims.get(hits[0]) ?? []).filter((id) => id !== accountId)
            if (others.length > 0) {
                const list = others.map((id) => `「${names.get(id)}」`).join("")
                result.set(accountId, `${list}と同じ残高（${hits[0].name}）に対応しているため、どの口座の残高か決められません`)
            }
            continue
        }
        const own = mappings.filter((m) => m.accountId === accountId && !m.retired)
        const contractOnly = own.some(
            (m) => hasAccountDetail(MF_PROVIDER, m.externalName) && totalNames.has(baseAccountName(m.externalName).trim())
        )
        // 合計はあるのに候補に無いのは、内訳を別の口座へ対応付けて合計を使わなくしたとき
        const split = [names.get(accountId) ?? "", ...own.map((m) => m.externalName)].map((n) => n.trim()).find((n) => totalNames.has(n))
        result.set(
            accountId,
            contractOnly
                ? "契約全体の残高しか取れず、カード・口座ごとの残高がありません"
                : split !== undefined
                  ? `「${split}」の内訳を別の口座にも対応付けているため、合計の残高をどの口座のものか決められません`
                  : "取得した残高に、この口座に当たる名前がありません"
        )
    }
    return result
}

/** 対象の口座ごとの、名前が当たる残高 */
function balanceCandidates(
    accounts: readonly ExternalBalanceAccount[],
    mappings: readonly ExternalBalanceMapping[],
    balances: readonly ExternalBalanceSource[]
): Map<number, ExternalBalanceSource[]> {
    const byName = new Map<string, ExternalBalanceSource[]>()
    for (const b of balances) {
        const key = b.name.trim()
        byName.set(key, [...(byName.get(key) ?? []), b])
    }
    const result = new Map<number, ExternalBalanceSource[]>()
    for (const account of accounts) {
        if (!takesExternalBalance(account)) continue
        const own = mappings.filter((m) => m.accountId === account.id)
        const names = new Set([account.name.trim(), ...own.map((m) => m.externalName.trim())])
        for (const m of own) if (m.retired) names.delete(m.externalName.trim())
        result.set(account.id, [...names].flatMap((n) => byName.get(n) ?? []))
    }
    return result
}

/** 1つだけ当たった残高を、どの口座が指しているか */
function balanceClaims(hitsById: ReadonlyMap<number, ExternalBalanceSource[]>): Map<ExternalBalanceSource, number[]> {
    const claims = new Map<ExternalBalanceSource, number[]>()
    for (const [accountId, hits] of hitsById) {
        if (hits.length === 1) claims.set(hits[0], [...(claims.get(hits[0]) ?? []), accountId])
    }
    return claims
}

/** 取得元から最後に取れた残高（#2194）。取得元を読めないときに値と時点を見せるためだけに使う */
export interface SavedExternalBalance {
    accountId: number
    provider: string
    amount: number
    /** 値の時点（ISO8601）。取得元が金融機関から取った時刻、分からなければ読んだ時刻 */
    asOf: string
}

/**
 * 保存した残高のうち画面に出すもの（#2194）。今回読めた口座は今の値を使うので出さず、
 * 残高を取らない口座（明細が届かない・「取らない」）も出さない。
 * 取得元を変える前の値も出さない（保存した取り込み元が、今の残高の取得元と同じものだけ。#2208）。
 */
export function pickSavedBalances(
    accounts: readonly AccountBalanceSetting[],
    live: readonly { accountId: number }[],
    rows: readonly { accountId: number; provider: string; amount: number; sourceUpdatedAt: Date | null; fetchedAt: Date }[],
    today: string
): SavedExternalBalance[] {
    const read = new Set(live.map((b) => b.accountId))
    const sources = new Map(accounts.map((a) => [a.id, balanceSourceAt(a, today)]))
    return rows
        .filter((r) => sources.get(r.accountId) === r.provider && !read.has(r.accountId))
        .map((r) => ({ accountId: r.accountId, provider: r.provider, amount: r.amount, asOf: (r.sourceUpdatedAt ?? r.fetchedAt).toISOString() }))
}

/** 画面に出す残高の取り込み元の名前。MEへ切り替えた口座の残高だけ `provider` が "mf"（#2130） */
export function externalSourceLabel(provider: string | null | undefined): "ME" | "Zaim" {
    return provider === MF_PROVIDER ? "ME" : "Zaim"
}

/** 複数の口座をまとめて言うときの名前（「Zaim」「ME」「Zaim・ME」）。空なら「Zaim」 */
export function externalSourceLabels(providers: readonly (string | null | undefined)[]): string {
    const labels = new Set(providers.map(externalSourceLabel))
    return labels.size === 0 ? "Zaim" : (["Zaim", "ME"] as const).filter((l) => labels.has(l)).join("・")
}

/**
 * 残高を読めなかった取り込み元。`error` は読み込み全体かZaimの失敗理由で、Zaimだけの失敗は `zaimOnly`（#2167）。
 * MEの失敗は例外にならず、読んだ時刻が無く理由だけがある形で届く
 */
export function unreadExternalSources(state: {
    error: string | null
    zaimOnly: boolean
    mf: { fetchedAt: string | null; warning: string | null } | null
}): ("Zaim" | "ME")[] {
    if (state.error !== null && !state.zaimOnly) return ["Zaim", "ME"]
    const unread: ("Zaim" | "ME")[] = state.error !== null ? ["Zaim"] : []
    if (state.mf && state.mf.fetchedAt === null && state.mf.warning !== null) unread.push("ME")
    return unread
}

/** 選んでいる口座の取り込み元のうち、読めなかったものの名前（「ME」「Zaim・ME」）。無ければ null */
export function unreadSourceLabel(providers: readonly (string | null | undefined)[], unread: readonly ("Zaim" | "ME")[]): string | null {
    const failed = providers.filter((p) => unread.includes(externalSourceLabel(p)))
    return failed.length === 0 ? null : externalSourceLabels(failed)
}

/** 口座の最も新しい残高の記録（#2077） */
export interface LatestBalanceRecord {
    date: string
    balance: number
    /** 保存した時刻（ISO8601） */
    updatedAt: string
    /** 保存したときのZaimの残高。「Zaimが更新されるまでこの記録を使う」を選んでいなければ null */
    zaimAmount: number | null
}

/**
 * 口座の残高として、Zaimの残高より残高の記録（#2077）を優先するか。Zaimが更新されたら自動でZaimの残高へ戻る。
 * - Zaimの更新時刻が取れる口座: 記録の日がZaimの更新日より後なら記録。同じ日なら、保存した時刻が後のほう
 * - 更新時刻が取れない口座: 保存したときに控えたZaimの残高から変わっていなければ、まだ更新されていないとみなして記録
 */
export function prefersBalanceRecord(
    record: LatestBalanceRecord | null | undefined,
    external: Pick<ExternalBalance, "amount" | "lastUpdatedAt">
): boolean {
    if (!record) return false
    const updatedAt = external.lastUpdatedAt ? new Date(external.lastUpdatedAt) : null
    if (!updatedAt || Number.isNaN(updatedAt.getTime())) return record.zaimAmount !== null && record.zaimAmount === external.amount
    const updatedDay = getCalendarDayKey(updatedAt)
    if (record.date !== updatedDay) return record.date > updatedDay
    return new Date(record.updatedAt).getTime() > updatedAt.getTime()
}

/**
 * 残高の記録を付けられる口座か（#2077）。証券・投資の口座は評価額、ポイントの口座は付与を足した残高で出すため対象外。
 */
export function canRecordBalance(account: { kind: string; purpose: string | null }): boolean {
    return account.kind !== "POINT" && !isExcludedFromReconcile(account)
}

/**
 * 「残高を直す」を、残高調整の取引ではなく記録（#2077）として残す口座か。明細が後から届く口座は、調整の取引を作ると
 * 届いた明細と二重になる。すでに記録のある口座も、記録の日までの調整は残高に効かないので記録にそろえる。
 */
export function adjustsByRecord(
    account: { kind: string; purpose: string | null; hasStatementFeed: boolean; balanceProvider?: string | null },
    hasRecords: boolean
): boolean {
    return canRecordBalance(account) && (account.hasStatementFeed || hasBalanceProvider(account) || hasRecords)
}

/** これより古い取得時刻は、画面で目立たせる */
export const EXTERNAL_BALANCE_STALE_DAYS = 3

/** Zaimが金融機関から取った時刻が古いか。時刻が無い（連携していない）ものは古いとはしない */
export function isExternalBalanceStale(lastUpdatedAt: string | null, now: Date, staleDays = EXTERNAL_BALANCE_STALE_DAYS): boolean {
    if (!lastUpdatedAt) return false
    const at = Date.parse(lastUpdatedAt)
    if (Number.isNaN(at)) return false
    return now.getTime() - at >= staleDays * 24 * 60 * 60 * 1000
}

export interface ReconcileAccount {
    id: number
    name: string
    /** 口座の種類・用途。証券・投資の口座は合わせる対象から外す（#970。`isExcludedFromReconcile`） */
    kind: string
    purpose: string | null
    /** 家計簿の計算の残高（全期間の取引を積んだもの。画面の「家計簿の計算」と同じ） */
    balance: number
    openingBalance: number
    /** 初期残高の基準日（JSTの `YYYY-MM-DD`）。null なら全取引を積む */
    openingDate: string | null
}

export interface ReconcileItem {
    accountId: number
    name: string
    /** 家計簿の計算の残高 */
    current: number
    /** Zaimの残高（合わせる先） */
    target: number
    /** target - current。正なら残高調整で増やし、負なら減らす */
    diff: number
    openingBalance: number
    openingDate: string | null
    /** 差を初期残高へ足したときの初期残高 */
    newOpeningBalance: number
}

/** 差の直し方。`opening` は初期残高へ足す、`adjustment` は今日の残高調整の取引として残す */
export type ReconcileMode = "opening" | "adjustment"

export function parseReconcileMode(value: unknown): ReconcileMode {
    return value === "adjustment" ? "adjustment" : "opening"
}

/**
 * Zaimの残高と家計簿の計算に差がある口座と、その差。
 * Zaimの残高が無い口座・差が0の口座は含めない。並びは `accounts` の順。
 * 証券・投資の口座も含めない。評価額の差は含み損益で、残高調整・初期残高として家計簿へ入れるものではない（#970）。
 */
export function planExternalReconciliation(
    accounts: readonly ReconcileAccount[],
    external: ReadonlyMap<number, Pick<ExternalBalance, "amount">>
): ReconcileItem[] {
    const items: ReconcileItem[] = []
    for (const account of accounts) {
        if (isExcludedFromReconcile(account)) continue
        const ext = external.get(account.id)
        if (!ext) continue
        const diff = ext.amount - account.balance
        if (diff === 0) continue
        items.push({
            accountId: account.id,
            name: account.name,
            current: account.balance,
            target: ext.amount,
            diff,
            openingBalance: account.openingBalance,
            openingDate: account.openingDate,
            newOpeningBalance: account.openingBalance + diff,
        })
    }
    return items
}
