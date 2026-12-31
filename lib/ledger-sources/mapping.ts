/**
 * 取り込み元の口座名・カテゴリ名と、家計簿の口座・カテゴリの対応（Issue #816）。DBに触らない純粋な関数。
 *
 * 取り込み元に固有の名前の扱いはここと `lib/ledger-sources/<provider>/` に閉じ込め、家計簿の本体
 * （`lib/ledger-*.ts`）は対応表の結果（口座id・カテゴリid）だけを見る。
 */
import type { LedgerAccountKindValue } from "@/lib/ledger-input"

export const ZAIM_PROVIDER = "zaim"
/** マネーフォワード ME（Issue #2130） */
export const MF_PROVIDER = "mf"
/** 明細を取り込む取り込み元。画面はこの順に並べる */
export const LEDGER_PROVIDERS = [ZAIM_PROVIDER, MF_PROVIDER] as const
export type LedgerProvider = (typeof LEDGER_PROVIDERS)[number]

export function isLedgerProvider(value: unknown): value is LedgerProvider {
    return typeof value === "string" && (LEDGER_PROVIDERS as readonly string[]).includes(value)
}

/** 明細・残高を取らない口座の指定（#2193） */
export const NO_PROVIDER = "none"
/** 口座ごとに選べる取得元（#2193） */
export type SourceChoice = LedgerProvider | typeof NO_PROVIDER

export function isSourceChoice(value: unknown): value is SourceChoice {
    return value === NO_PROVIDER || isLedgerProvider(value)
}

export const SOURCE_CHOICE_LABELS: Record<SourceChoice, string> = { none: "取らない", zaim: "Zaim", mf: "マネーフォワード ME" }

/**
 * 手で作る口座の、明細の取得元の既定（#2193）。現金・ポイント・借金は外から取らない。
 * null はZaim（列の既定と同じ）
 */
export function defaultImportProvider(kind: string, purpose: string | null): typeof NO_PROVIDER | null {
    return kind === "CASH" || kind === "POINT" || purpose === "LIABILITY" ? NO_PROVIDER : null
}

/** 残高の取得元の選択肢で「指定せず、明細の取得元に合わせる」を表す値（保存するときは null。#2208） */
export const FOLLOW_STATEMENT = "follow"

/** 明細を取らなくする前の確認に出す、反映待ちの扱い（#2208） */
export function pendingConfirmNote(count: number): string {
    return `この口座の反映待ち${count}件は確定にします。まとめて反映待ちへは戻せません。`
}

/** 画面に出す取り込み元の名前 */
export function providerLabel(provider: string | null | undefined): string {
    return provider === MF_PROVIDER ? "ME" : "Zaim"
}

/** 「Zaimで非表示」の口座名か。取り込み元がZaimのときだけ、無効にした口座名の集合と照らす（#927） */
export function isZaimHiddenName(provider: string, name: string, hiddenNames: ReadonlySet<string>): boolean {
    return provider === ZAIM_PROVIDER && hiddenNames.has(name)
}

/** YYYY-MM-DD の最新日を選ぶ。どちらかが無ければもう一方 */
export function laterDate(a: string | null, b: string | null): string | null {
    if (a === null) return b
    if (b === null) return a
    return a >= b ? a : b
}

/** 連携先の名前と、その中のカード・口座の内訳の区切り（#2140。MEだけ） */
export const ACCOUNT_DETAIL_SEPARATOR = "／"

/** 内訳があれば `連携先／内訳` の口座名にする */
export function composeAccountName(name: string, detail: string | null): string {
    return detail ? `${name}${ACCOUNT_DETAIL_SEPARATOR}${detail}`.slice(0, 191) : name
}

/** `連携先／内訳` の連携先。内訳が無ければそのまま */
export function baseAccountName(name: string): string {
    const at = name.indexOf(ACCOUNT_DETAIL_SEPARATOR)
    return at > 0 ? name.slice(0, at) : name
}

/** 内訳を持つMEの口座名か。Zaimの口座名は区切りと同じ字を含んでも分けない */
export function hasAccountDetail(provider: string, name: string): boolean {
    return provider === MF_PROVIDER && baseAccountName(name) !== name
}

/** 口座名の対応を引く。内訳の名前に対応が無ければ、連携先の名前の対応に従う（#2140） */
export function findAccountMapping<T>(provider: string, name: string, byName: ReadonlyMap<string, T>): T | undefined {
    return byName.get(name) ?? (hasAccountDetail(provider, name) ? byName.get(baseAccountName(name)) : undefined)
}

export type AccountMappingTarget = "ACCOUNT" | "INFO_SOURCE" | "UNUSED"

/** 内訳の行が従う、連携先の名前の対応 */
export interface FollowedMapping {
    target: AccountMappingTarget
    accountId: number | null
}

/**
 * 対応の無いMEの内訳の行のうち、連携先の対応に従うものに `followsBase` を付ける。付いた行は「未対応」にしない。
 * - 明細の内訳（`連携先／内訳`）: 連携先が対応済みなら従う（取り込みの `findAccountMapping` と同じ。#2155）
 * - 残高の内訳（`金融機関／名称`）: 内訳の行が1つだけなら行の残高が合計と同じなので従う（#2153）。
 *   内訳の名前に対応がある金融機関は、行ごとの残高を使いうるので付けない。連携先が証券の口座のときも、
 *   行を直接対応付けないと残高が使われないので付けない（#2167）
 */
export function markFollowingRows<
    T extends { provider: string; externalName: string; target: AccountMappingTarget | null; accountId: number | null; balanceOnly: boolean },
>(
    rows: readonly T[],
    balanceRowNames: Iterable<string>,
    securitiesAccountIds: ReadonlySet<number> = new Set()
): (T & { followsBase?: FollowedMapping })[] {
    const rowCounts = new Map<string, number>()
    for (const name of balanceRowNames) rowCounts.set(baseAccountName(name), (rowCounts.get(baseAccountName(name)) ?? 0) + 1)
    const mapped = rows.filter((r) => r.provider === MF_PROVIDER && r.target !== null)
    const follow = (row: T, base: string) => {
        const followed = mapped.find((m) => m.externalName === base)
        return followed?.target ? { ...row, followsBase: { target: followed.target, accountId: followed.accountId } } : row
    }
    return rows.map((row) => {
        if (row.target !== null || !hasAccountDetail(row.provider, row.externalName)) return row
        const base = baseAccountName(row.externalName)
        if (!row.balanceOnly) return follow(row, base)
        if (rowCounts.get(base) !== 1 || mapped.some((m) => m.externalName !== base && baseAccountName(m.externalName) === base)) return row
        const followed = mapped.find((m) => m.externalName === base)
        if (followed?.accountId != null && securitiesAccountIds.has(followed.accountId)) return row
        return follow(row, base)
    })
}

/**
 * 明細も残高の合計も使わない、連携先だけの行を除く（#2155）。内訳ごとに対応付けた連携先は、連携先の名前に対応が
 * 無くても取り込めているので、「明細 0件」の未対応として重ねて出さない
 */
export function dropCoveredBaseRows<
    T extends { provider: string; externalName: string; target: AccountMappingTarget | null; entryCount: number; sourceCount?: number },
>(rows: readonly T[]): T[] {
    const covered = new Set(
        rows.filter((r) => r.target !== null && hasAccountDetail(r.provider, r.externalName)).map((r) => baseAccountName(r.externalName))
    )
    return rows.filter((r) => r.provider !== MF_PROVIDER || r.target !== null || r.entryCount > 0 || (r.sourceCount ?? 0) > 0 || !covered.has(r.externalName))
}

/** Zaimは空欄を「-」で表す。空・「-」は名前が無いものとして null にする */
export function normalizeExternalName(value: unknown): string | null {
    if (typeof value !== "string") return null
    const trimmed = value.trim()
    if (!trimmed || trimmed === "-") return null
    return trimmed.slice(0, 191)
}

export interface AccountGuess {
    target: AccountMappingTarget
    kind: LedgerAccountKindValue
    hasStatementFeed: boolean
}

/**
 * 口座名から、口座の種類と「明細が自動で届くか」を推定する。対応表をまとめて作るときの初期値で、
 * 人が設定画面で直せる。スマートレシート・Amazon・楽天市場のような連携サービスは、支払いがカード側に
 * 出るので取引にしない「情報源」とする（#814）。
 */
export function guessAccount(name: string): AccountGuess {
    const n = name.normalize("NFKC")
    // 「反映待ち」は旧運用（Zaimへの登録・置き換え）でレシートを入れていた口座。支払いはカード明細の側にあるので取引にしない
    if (/スマートレシート|amazon|楽天市場|yahoo!?ショッピング|反映待ち/i.test(n)) {
        return { target: "INFO_SOURCE", kind: "OTHER", hasStatementFeed: true }
    }
    if (/証券|nisa|ideco|確定拠出/i.test(n)) return { target: "ACCOUNT", kind: "SECURITIES", hasStatementFeed: true }
    if (/icoca|suica|pasmo|manaca|toica|sugoca|nimoca|kitaca/i.test(n)) {
        return { target: "ACCOUNT", kind: "EMONEY", hasStatementFeed: true }
    }
    if (/paypay|nanaco|waon|edy|商品券|プリペイド|ギフト/i.test(n)) {
        return { target: "ACCOUNT", kind: "EMONEY", hasStatementFeed: false }
    }
    if (/ポイント|マイル/.test(n)) return { target: "ACCOUNT", kind: "POINT", hasStatementFeed: false }
    if (/財布|現金|お財布/.test(n)) return { target: "ACCOUNT", kind: "CASH", hasStatementFeed: false }
    if (/カード|card|visa|jcb|master|amex|diners/i.test(n)) return { target: "ACCOUNT", kind: "CARD", hasStatementFeed: true }
    if (/銀行|信金|信用金庫|口座|bank|普通|定期/i.test(n)) return { target: "ACCOUNT", kind: "BANK", hasStatementFeed: true }
    return { target: "ACCOUNT", kind: "OTHER", hasStatementFeed: false }
}

/** 口座名の対応1行と、対応先の家計簿の口座の種類（`LedgerSourceAccountMapping` + `LedgerAccount.kind`）。 */
export interface ExternalAccountMappingRow {
    externalName: string
    target: string
    /** target が ACCOUNT のときの対応先の口座の種類。口座が見つからなければ null */
    accountKind: LedgerAccountKindValue | null
}

export interface ExternalAccountClass {
    target: AccountMappingTarget
    /** 家計簿での口座の種類。情報源・対応先の口座が無いときは null */
    kind: LedgerAccountKindValue | null
    /** 口座名の対応から決めたか（false なら `guessAccount` の推定） */
    mapped: boolean
}

/** 口座名の比較用キー。Web版の「(自動連携)」のような末尾の括弧書きと全角・空白の揺れを吸収する */
export function looseAccountKey(name: string): string {
    return name.normalize("NFKC").replace(/\s+/g, "").replace(/\([^()]*\)$/, "")
}

export interface BalanceOnlyAccountName {
    /** Zaimの残高一覧での口座名 */
    name: string
    /** Zaimの残高（円） */
    amount: number
}

/**
 * Zaimの残高一覧にはあるが、取り込んだ取引にも口座名の対応にも、家計簿の口座名にも出てこない口座名を選ぶ（Issue #1132）。
 *
 * 口座名の対応は取引に出てくる名前から並べるため、確定拠出年金のように取引が無く残高だけがある口座は
 * 候補に出ず、家計簿の口座を作る手段が無かった。残高が0円の口座（解約済み・使っていない口座）は並べない。
 * 名前は `looseAccountKey` で揺れを除いて比べ、残高一覧の中で同じになる名前は先頭だけを残す。
 */
export function pickBalanceOnlyAccountNames(
    knownExternalNames: readonly string[],
    ledgerAccountNames: readonly string[],
    balances: readonly BalanceOnlyAccountName[]
): BalanceOnlyAccountName[] {
    const known = new Set([...knownExternalNames, ...ledgerAccountNames].map((n) => looseAccountKey(n.trim())))
    const result: BalanceOnlyAccountName[] = []
    for (const balance of balances) {
        const name = normalizeExternalName(balance.name)
        if (name === null || balance.amount === 0) continue
        const key = looseAccountKey(name)
        if (known.has(key)) continue
        known.add(key)
        result.push({ name, amount: balance.amount })
    }
    return result
}

/**
 * 取り込み元（Zaim）の口座名が、家計簿でどの扱いの口座かを引く関数を作る（Issue #843）。
 *
 * 以前はZaim APIの口座マスタ（`ZaimAccount.kind`）で「カードの口座か」などを見ていた。マスタは更新されなく
 * なったので、家計簿の口座名の対応（人が設定画面で直せる）を正にする。対応が無い名前は `guessAccount` で推定する。
 * 名前は原文のまま一致するものを優先し、無ければ括弧書き・空白の揺れを除いて一意に引けるものを使う。
 */
export function buildExternalAccountClassifier(
    rows: readonly ExternalAccountMappingRow[]
): (name: string) => ExternalAccountClass {
    const exact = new Map<string, ExternalAccountMappingRow>()
    const loose = new Map<string, ExternalAccountMappingRow | null>()
    for (const row of rows) {
        const name = row.externalName.trim()
        exact.set(name, row)
        const key = looseAccountKey(name)
        // 揺れを除くと同じになる名前が複数あれば、どちらか決められないので引かない
        loose.set(key, loose.has(key) ? null : row)
    }
    return (raw) => {
        const name = raw.trim()
        const row = exact.get(name) ?? loose.get(looseAccountKey(name)) ?? null
        if (!row) {
            const guess = guessAccount(name)
            return { target: guess.target, kind: guess.target === "ACCOUNT" ? guess.kind : null, mapped: false }
        }
        if (row.target === "INFO_SOURCE" || row.target === "UNUSED") return { target: row.target, kind: null, mapped: true }
        return { target: "ACCOUNT", kind: row.accountKind, mapped: true }
    }
}

/** カードの口座か。カード明細起点の対応付け（`getCardReconciliationOverview`）が、どの明細をカード明細とみなすかに使う */
export function isCardAccountClass(account: ExternalAccountClass): boolean {
    return account.target === "ACCOUNT" && account.kind === "CARD"
}

export interface CategoryMappingRow {
    externalCategory: string
    /** 内訳を問わない対応は空文字 */
    externalGenre: string
    categoryId: number
}

/** 内訳まで一致する対応を優先し、無ければカテゴリだけの対応を使う。どちらも無ければ null */
export function resolveCategoryMapping(
    mappings: readonly CategoryMappingRow[],
    category: string | null,
    genre: string | null
): number | null {
    if (!category) return null
    const exact = genre ? mappings.find((m) => m.externalCategory === category && m.externalGenre === genre) : undefined
    if (exact) return exact.categoryId
    return mappings.find((m) => m.externalCategory === category && m.externalGenre === "")?.categoryId ?? null
}

/** 画面に出す取り込み元の分類名（「食費 / 飲料」） */
export function sourceCategoryLabel(category: string | null, genre: string | null): string {
    if (!category) return "（分類なし）"
    return genre ? `${category} / ${genre}` : category
}
