/**
 * 家計簿の口座タブの「ポイント」区画（Issue #1533）。純粋関数だけを置く。
 *
 * Zaimはマイルも「pt」表記で出すため、単位はAIDEの `unit` か、名前（「マイル」「マイレージ」）から決める。
 * ポイント・マイルは円ではないので、円の合計には入れない。
 */
import type { ZaimPoint, ZaimPointExpiration } from "@/lib/zaim-aide"

export type PointUnit = "point" | "mile"

export const POINT_UNIT_LABELS: Record<PointUnit, string> = { point: "pt", mile: "マイル" }

/** 単位を決める。AIDEが `unit` を付けていればそれを優先し、無ければ名前から */
export function resolvePointUnit(point: Pick<ZaimPoint, "name" | "unit">): PointUnit {
    if (point.unit) return point.unit
    return /マイル|マイレージ/.test(point.name) ? "mile" : "point"
}

/** `12,345 マイル`／`210 pt` */
export function formatPointAmount(point: Pick<ZaimPoint, "name" | "unit" | "amount">): string {
    return `${point.amount.toLocaleString("ja-JP")} ${POINT_UNIT_LABELS[resolvePointUnit(point)]}`
}

/** 口座の単位（`LedgerAccount.pointUnit`。null は pt）の表示名（#2195） */
export function pointUnitLabel(unit: string | null | undefined): string {
    return unit === "mile" ? POINT_UNIT_LABELS.mile : POINT_UNIT_LABELS.point
}

/** 種類が「ポイント」の家計簿の口座の残高。`12,345 pt`、マイナスは `−12,345 pt`（円の `¥` では出さない。PayPayポイントなど） */
export function formatLedgerPointBalance(value: number, unit: string | null = null): string {
    const text = `${Math.abs(value).toLocaleString("ja-JP")} ${pointUnitLabel(unit)}`
    return value < 0 ? `−${text}` : text
}

/** ポイント口座の表示する残高。家計簿の計算に、自動計算で付与済みになったポイントを足す（付与予定は含めない） */
export function pointBalanceOf(account: { balance: number; pointAccrual: { granted: number } | null }): number {
    return account.balance + (account.pointAccrual?.granted ?? 0)
}

/** 家計簿の口座のうち、ポイント区画へ出すもの（種類が「ポイント」）。円の口座グループ・総合計からは外す */
export function isPointAccount(account: { kind: string }): boolean {
    return account.kind === "POINT"
}

/** 口座を「円の口座」と「ポイント種類の口座」に分ける。入力の並びは保つ */
export function splitPointAccounts<T extends { kind: string }>(accounts: T[]): { yen: T[]; point: T[] } {
    const yen: T[] = []
    const point: T[] = []
    for (const a of accounts) (isPointAccount(a) ? point : yen).push(a)
    return { yen, point }
}

/** ポイント区画の並べ替え対象になる項目（Zaim由来のポイント、または種類が「ポイント」の口座。#1579） */
export type PointItemKey = `zaim:${string}` | `account:${number}` | `mileage-points:${number}`

export const zaimPointKey = (name: string): PointItemKey => `zaim:${name}`
export const accountPointKey = (id: number): PointItemKey => `account:${id}`
/** ETCマイレージのポイント数のカード。還元額のカードは口座のキー（`accountPointKey`）を使い、保存済みの位置を保つ（#2240） */
export const mileagePointsKey = (id: number): PointItemKey => `mileage-points:${id}`

/**
 * 項目を保存済みの並び（`saved`）で並べる。並びに無い項目（新しく増えた・未保存）は元の順のまま末尾へ、
 * 並びにだけあるキー（消えた項目）は無視する。同じキーが2つあっても最初の位置を使う。
 */
export function sortPointItems<T>(items: T[], keyOf: (item: T) => string, saved: string[]): T[] {
    const position = new Map<string, number>()
    saved.forEach((key, index) => {
        if (!position.has(key)) position.set(key, index)
    })
    const placed: { item: T; at: number }[] = []
    const rest: T[] = []
    for (const item of items) {
        const at = position.get(keyOf(item))
        if (at === undefined) rest.push(item)
        else placed.push({ item, at })
    }
    placed.sort((a, b) => a.at - b.at)
    return [...placed.map((p) => p.item), ...rest]
}

/** 期限が近いとして強調する日数（Issue #1580） */
export const POINT_EXPIRY_SOON_DAYS = 30

/** `YYYY-MM-DD` 同士の日数差（`to` − `from`）。UTCの0時で数えるので夏時間・時刻の影響を受けない */
function dayDiff(from: string, to: string): number {
    const [fy, fm, fd] = from.split("-").map(Number)
    const [ty, tm, td] = to.split("-").map(Number)
    return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000)
}

export interface PointExpiryRow {
    date: string
    amount: number
    /** 今日から期限までの日数。期限が過ぎていれば負 */
    daysLeft: number
    /** 「あと38日」「今日まで」「期限切れ」 */
    label: string
    /** 30日以内（期限切れを含む） */
    soon: boolean
}

/** 期限別の内訳を、期限の早い順に並べて「あと◯日」を付ける。`today` は `YYYY-MM-DD`（JST） */
export function buildPointExpiryRows(expirations: readonly ZaimPointExpiration[], today: string): PointExpiryRow[] {
    return [...expirations]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((e) => {
            const daysLeft = dayDiff(today, e.date)
            const label = daysLeft < 0 ? "期限切れ" : daysLeft === 0 ? "今日まで" : `あと${daysLeft.toLocaleString("ja-JP")}日`
            return { date: e.date, amount: e.amount, daysLeft, label, soon: daysLeft <= POINT_EXPIRY_SOON_DAYS }
        })
}

/** 期限別の合計。残高と違うとき（Zaimの更新時刻のずれなど）は注記を出すために比べる */
export function sumPointExpirations(expirations: readonly ZaimPointExpiration[]): number {
    return expirations.reduce((total, e) => total + e.amount, 0)
}

/** 内訳が1行以上あり、カードをタップできるか */
export function hasPointExpirations(point: Pick<ZaimPoint, "expirations">): boolean {
    return (point.expirations?.length ?? 0) > 0
}

/** Zaim由来のポイントごとの設定（Issue #1603）。`LedgerPointSetting` の画面向けの形 */
export interface PointSettingView {
    displayName: string | null
    color: string | null
    hidden: boolean
}

/** 未設定のポイントに当てる、従来のカードの色（紫） */
export const DEFAULT_ZAIM_POINT_COLOR = "#a78bfa"

const ZAIM_KEY_PREFIX = "zaim:"

/** カードに出す名前。設定した表示名があればそれ、無ければZaimの名前 */
export function pointDisplayName(name: string, setting: Pick<PointSettingView, "displayName"> | undefined): string {
    const custom = setting?.displayName?.trim()
    return custom ? custom : name
}

/**
 * Zaimが返さなくなったポイントを0ptで補う（Issue #1603。Zaimは0ptのポイントを一覧から外すことがある）。
 * 取得の欠けを0ptと誤認しないよう、次の3つがそろったものだけ補う:
 * ①`points` が配列で届いた ②ほかのポイントが1件以上返った ③前回の残高が0以外だった。
 */
export function fillMissingPoints(
    points: ZaimPoint[],
    known: readonly { itemKey: string; lastSeenAmount: number | null }[],
    pointsPresent: boolean
): ZaimPoint[] {
    if (!pointsPresent || points.length === 0) return points
    const returned = new Set(points.map((p) => zaimPointKey(p.name)))
    const filled: ZaimPoint[] = []
    for (const k of known) {
        if (!k.itemKey.startsWith(ZAIM_KEY_PREFIX) || returned.has(k.itemKey as PointItemKey)) continue
        if (k.lastSeenAmount === null || k.lastSeenAmount === 0) continue
        const name = k.itemKey.slice(ZAIM_KEY_PREFIX.length)
        filled.push({ name, amount: 0, unit: null, lastUpdatedAt: null, filled: true })
    }
    return [...points, ...filled]
}

/** 家計簿の口座へ移したポイントか（#2195）。移した後はZaimの値を出さない */
export function isMigratedPoint(setting: { accountId: number | null }): boolean {
    return setting.accountId !== null
}

/** Zaimを読まない・読めないときに出す、最後に見た残高のポイント（#2195）。口座へ移したもの・残高の記録が無いものは除く */
export function savedPoints(settings: readonly { itemKey: string; lastSeenAmount: number | null; accountId: number | null }[]): ZaimPoint[] {
    return settings.flatMap((s) =>
        s.lastSeenAmount === null || isMigratedPoint(s) || !s.itemKey.startsWith(ZAIM_KEY_PREFIX)
            ? []
            : [{ name: s.itemKey.slice(ZAIM_KEY_PREFIX.length), amount: s.lastSeenAmount, unit: null, lastUpdatedAt: null, saved: true }]
    )
}

/**
 * ポイントを口座へ移した後の区画の並び（#2195）。`items` は今の区画の項目（保存していない並びの元の順）、`moved` は
 * Zaimのポイントのキー → 移した先の口座のキー。移した口座は元のポイントの位置に置く。すでに区画にある口座へ移したときは
 * その口座の位置を変えない。保存済みで今は出ていない項目（非表示の口座など）の位置も残す
 */
export function movePointOrder(items: readonly string[], saved: readonly string[], moved: ReadonlyMap<string, string>): string[] {
    const present = new Set([...items, ...saved])
    const all = sortPointItems([...present], (key) => key, [...saved])
    const result = new Set<string>()
    for (const key of all) {
        const next = moved.get(key)
        if (next === undefined) result.add(key)
        else if (!present.has(next)) result.add(next)
    }
    return [...result]
}

/** 移した口座の名前。同じ名前の口座がすでにあれば区別できる名前にする（口座名は重複できない。#2195） */
export function uniquePointAccountName(name: string, used: ReadonlySet<string>): string {
    const base = name.slice(0, 180)
    if (!used.has(base)) return base
    for (let n = 1; ; n++) {
        const candidate = n === 1 ? `${base}（ポイント）` : `${base}（ポイント${n}）`
        if (!used.has(candidate)) return candidate
    }
}

/** 今回返ったポイントのうち、記録（最後に見た残高）を書く必要があるもの。残高が変わらなければ書かない */
export function pointsToRecord(
    points: ZaimPoint[],
    known: readonly { itemKey: string; lastSeenAmount: number | null }[]
): { itemKey: string; amount: number }[] {
    const seen = new Map(known.map((k) => [k.itemKey, k.lastSeenAmount]))
    return points
        .filter((p) => !p.filled)
        .map((p) => ({ itemKey: zaimPointKey(p.name) as string, amount: p.amount }))
        .filter((r) => !seen.has(r.itemKey) || seen.get(r.itemKey) !== r.amount)
}
