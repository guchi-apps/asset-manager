/**
 * 家計簿の明細と取得元の設定をCSVにする（Issue #2211）。DBに触らない純粋な関数。
 * 取り込み元（マネーフォワード MEなど）が書き出したCSVと、行ごとに突き合わせるために使う。
 */
import { balanceSourceAt } from "@/lib/ledger-sources/routing"
import { MF_PROVIDER, NO_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"

type Cell = string | number | null | undefined

/** 表計算ソフトが数式として実行しうる文字で始まる文字列には、頭に `'` を付ける */
function escapeCell(cell: Cell): string {
    if (cell === null || cell === undefined) return ""
    if (typeof cell === "number") return String(cell)
    const text = /^([=+@\t\r]|-(?!\d))/.test(cell) ? `'${cell}` : cell
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 先頭のBOMは、Excelで文字化けさせないため */
export function toCsv(rows: readonly (readonly Cell[])[]): string {
    return "\uFEFF" + rows.map((row) => row.map(escapeCell).join(",") + "\r\n").join("")
}

const KIND_LABELS: Record<string, string> = {
    EXPENSE: "支出",
    INCOME: "収入",
    TRANSFER: "振替",
    ADJUSTMENT: "残高調整",
    SETTLEMENT: "精算",
    expense: "支出",
    income: "収入",
    transfer: "振替",
}

const STATUS_LABELS: Record<string, string> = {
    CONFIRMED: "確定",
    PENDING_STATEMENT: "反映待ち",
    MATCH_PENDING: "紐付け待ち",
}

const ORIGIN_LABELS: Record<string, string> = {
    MANUAL: "手入力",
    BALANCE_EDIT: "残高の修正",
    SOURCE: "自動取り込み",
    CSV: "CSV移行",
    RECEIPT: "レシート・メール",
}

const RECORD_STATE_LABELS: Record<string, string> = {
    ACTIVE: "一致",
    CHANGED: "取り込み元で変更あり",
    MISSING: "取り込み元で見当たらない",
    DISMISSED: "見当たらないことを確認済み",
}

const providerLabel = (provider: string | null): string =>
    provider === MF_PROVIDER ? "ME" : provider === ZAIM_PROVIDER ? "Zaim" : provider === NO_PROVIDER ? "取らない" : (provider ?? "")

export interface ExportEntry {
    id: number
    date: string
    time: string | null
    kind: string
    status: string
    amount: number
    fromAccount: string | null
    toAccount: string | null
    place: string | null
    memo: string | null
    excludeFromTotals: boolean
    origin: string
    sourceProvider: string | null
    sourceFromName: string | null
    sourceToName: string | null
}

export interface ExportRecord {
    provider: string
    externalId: string
    date: string
    amount: number
    kind: string | null
    fromName: string | null
    toName: string | null
    place: string | null
    state: string
    entryId: number | null
    duplicateOfEntryId: number | null
    ignored: boolean
}

const LEDGER_HEADER = [
    "区分",
    "取引ID",
    "日付",
    "時刻",
    "種類",
    "状態",
    "金額",
    "出金元",
    "入金先",
    "お店",
    "メモ",
    "集計に含めない",
    "登録方法",
    "取り込み元",
    "取り込み元の出金元名",
    "取り込み元の入金先名",
    "取り込み明細ID",
    "まとめた明細ID",
]

const recordKey = (r: ExportRecord) => `${providerLabel(r.provider)}:${r.externalId}`

/** 取引にしていない明細の理由 */
function recordOnlyStatus(record: ExportRecord): string {
    if (record.entryId !== null) return "期間外の取引に反映"
    if (record.duplicateOfEntryId !== null) return record.ignored ? "別の取引にまとめた（期間外）" : "重複の確認待ち"
    if (record.ignored) return "削除・対象外"
    return `取引なし（${RECORD_STATE_LABELS[record.state] ?? record.state}）`
}

/**
 * 1行が1取引。取引にしていない取り込み明細（確認待ち・対象外など）は「明細のみ」の行として足す。
 * `records` は期間内の明細と、期間内の取引に結び付く明細の両方を渡す。
 */
export function buildLedgerCsv(entries: readonly ExportEntry[], records: readonly ExportRecord[]): string {
    const entryIds = new Set(entries.map((e) => e.id))
    const linked = new Map<number, string[]>()
    const merged = new Map<number, string[]>()
    const recordOnly: ExportRecord[] = []
    const push = (map: Map<number, string[]>, id: number, value: string) => map.set(id, [...(map.get(id) ?? []), value])
    for (const record of records) {
        if (record.entryId !== null && entryIds.has(record.entryId)) push(linked, record.entryId, recordKey(record))
        else if (record.ignored && record.duplicateOfEntryId !== null && entryIds.has(record.duplicateOfEntryId)) {
            push(merged, record.duplicateOfEntryId, recordKey(record))
        } else recordOnly.push(record)
    }
    return toCsv([
        LEDGER_HEADER,
        ...entries.map((e) => [
            "取引",
            e.id,
            e.date,
            e.time,
            KIND_LABELS[e.kind] ?? e.kind,
            STATUS_LABELS[e.status] ?? e.status,
            e.amount,
            e.fromAccount,
            e.toAccount,
            e.place,
            e.memo,
            e.excludeFromTotals ? "含めない" : "",
            ORIGIN_LABELS[e.origin] ?? e.origin,
            providerLabel(e.sourceProvider),
            e.sourceFromName,
            e.sourceToName,
            linked.get(e.id)?.join(" "),
            merged.get(e.id)?.join(" "),
        ]),
        ...recordOnly.map((r) => [
            "明細のみ",
            null,
            r.date,
            null,
            r.kind ? (KIND_LABELS[r.kind] ?? r.kind) : "",
            recordOnlyStatus(r),
            r.amount,
            null,
            null,
            r.place,
            null,
            "",
            "",
            providerLabel(r.provider),
            r.fromName,
            r.toName,
            recordKey(r),
            null,
        ]),
    ])
}

export interface ExportAccount {
    id: number
    name: string
    hidden: boolean
    hasStatementFeed: boolean
    importProvider: string | null
    importSwitchDate: string | null
    balanceProvider: string | null
    /** この口座へ対応付けた取り込み元の名前 */
    mappedNames: { provider: string; name: string }[]
}

export interface ExportAsset {
    name: string
    parentName: string | null
    hidden: boolean
    isValuationTarget: boolean
    valuationSource: "ZAIM" | "MONEYFORWARD"
    zaimAlias: string | null
    moneyForwardAlias: string | null
    /** 評価額の最後の記録日（YYYY-MM-DD） */
    recordedOn: string | null
}

const SETTINGS_HEADER = [
    "区分",
    "名前",
    "親の資産",
    "非表示",
    "明細・評価額の取得元",
    "MEへの切り替え日",
    "残高の取得元",
    "Zaimの対応名",
    "MEの対応名",
    "評価額の最終記録日",
]

/** `today` は残高の取得元を決める日（JSTの `YYYY-MM-DD`） */
export function buildSettingsCsv(accounts: readonly ExportAccount[], assets: readonly ExportAsset[], today: string): string {
    const names = (account: ExportAccount, provider: string) =>
        account.mappedNames
            .filter((m) => m.provider === provider)
            .map((m) => m.name)
            .join(" | ")
    return toCsv([
        SETTINGS_HEADER,
        ...accounts.map((a) => [
            "口座",
            a.name,
            null,
            a.hidden ? "非表示" : "",
            providerLabel(a.importProvider ?? ZAIM_PROVIDER),
            a.importProvider === MF_PROVIDER ? a.importSwitchDate : null,
            providerLabel(balanceSourceAt(a, today)),
            names(a, ZAIM_PROVIDER),
            names(a, MF_PROVIDER),
            null,
        ]),
        ...assets.map((a) => [
            "投資資産",
            a.name,
            a.parentName,
            a.hidden ? "非表示" : "",
            a.isValuationTarget ? providerLabel(a.valuationSource === "MONEYFORWARD" ? MF_PROVIDER : ZAIM_PROVIDER) : "取らない",
            null,
            null,
            a.zaimAlias,
            a.moneyForwardAlias,
            a.recordedOn,
        ]),
    ])
}
