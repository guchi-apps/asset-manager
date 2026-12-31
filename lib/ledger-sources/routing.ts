/**
 * 口座ごとの取り込み元と切り替え日で、新しい明細を取り込むかを決める（Issue #2130）。DBに触らない純粋な関数。
 *
 * 判定するのは記録の無い新しい明細だけ。記録済みの明細は今までどおり処理する（切り替えで「見当たらない」にしない）。
 */
import { MF_PROVIDER, NO_PROVIDER, ZAIM_PROVIDER, type SourceChoice } from "@/lib/ledger-sources/mapping"
import type { SourceRecordInput } from "@/lib/ledger-sources/types"

export interface AccountImportSetting {
    id: number
    importProvider: string | null
    importSwitchDate: string | null
}

export interface AccountBalanceSetting extends AccountImportSetting {
    hasStatementFeed: boolean
    /** 残高の取得元（"none" / "zaim" / "mf"）。null・未指定は明細の取得元に合わせる（#2193） */
    balanceProvider?: string | null
}

/** その日の明細をどこから取る口座か（#2193）。対応付けの無い口座名（undefined）はZaim */
export function statementSourceAt(account: AccountImportSetting | undefined, date: string): SourceChoice {
    if (account?.importProvider === NO_PROVIDER) return NO_PROVIDER
    return isMfAccountAt(account, date) ? MF_PROVIDER : ZAIM_PROVIDER
}

/**
 * その日の残高をどこから取る口座か（#2193）。指定が無ければ、明細が届く口座は明細の取得元、
 * 届かない口座は取らない（指定を足す前の動きと同じ）
 */
export function balanceSourceAt(account: AccountBalanceSetting, date: string): SourceChoice {
    const own = account.balanceProvider
    if (own === NO_PROVIDER || own === ZAIM_PROVIDER || own === MF_PROVIDER) return own
    return account.hasStatementFeed ? statementSourceAt(account, date) : NO_PROVIDER
}

/** その日の明細をMEから取り込む口座か */
export function isMfAccountAt(account: AccountImportSetting | undefined, date: string): boolean {
    return account?.importProvider === MF_PROVIDER && account.importSwitchDate != null && date >= account.importSwitchDate
}

/** MEを取り込み元にした口座の、最も早い切り替え日。1つも無ければ null（MEは使っていない） */
export function earliestMfSwitchDate(accounts: Iterable<AccountImportSetting>): string | null {
    let earliest: string | null = null
    for (const a of accounts) {
        if (a.importProvider !== MF_PROVIDER || !a.importSwitchDate) continue
        if (earliest === null || a.importSwitchDate < earliest) earliest = a.importSwitchDate
    }
    return earliest
}

/**
 * 取り込み元をまたぐ重複判定を行うか。口座をすべてZaimへ戻しても、MEで取り込んだ取引は残り、
 * MEの間に見送ったZaimの明細が「新しい明細」として届くため、MEの記録がある間は判定を続ける。
 */
export function usesCrossSource(accounts: Iterable<AccountImportSetting>, hasMfRecords: boolean): boolean {
    return hasMfRecords || earliestMfSwitchDate(accounts) !== null
}

/** 明細が使う口座名（支出は出金元、収入は入金先、振替は両方） */
export function accountNamesOf(record: Pick<SourceRecordInput, "kind" | "fromName" | "toName">): string[] {
    const names = record.kind === "EXPENSE" ? [record.fromName] : record.kind === "INCOME" ? [record.toName] : [record.fromName, record.toName]
    return names.filter((n): n is string => !!n)
}

/**
 * 新しい明細を取り込むか。
 * - Zaim: 使う口座に、Zaimから取る口座（対応の無い名前を含む）が1つも無ければ取り込まない
 *   （片側だけMEの振替は両方から受け、重複の判定に任せる）
 * - ME: 使う口座名がすべて口座へ対応付いていて、どれかがMEへ切り替え済みのときだけ取り込む
 */
export function acceptsRecord(
    provider: string,
    record: Pick<SourceRecordInput, "kind" | "date" | "fromName" | "toName">,
    accountIdOf: (name: string) => number | null,
    accounts: ReadonlyMap<number, AccountImportSetting>
): boolean {
    const names = accountNamesOf(record)
    const ids = names.map(accountIdOf)
    const mf = ids.map((id) => (id === null ? false : isMfAccountAt(accounts.get(id), record.date)))
    if (provider === MF_PROVIDER) return names.length > 0 && ids.every((id) => id !== null) && mf.some(Boolean)
    return names.length === 0 || ids.some((id) => statementSourceAt(id === null ? undefined : accounts.get(id), record.date) === ZAIM_PROVIDER)
}
