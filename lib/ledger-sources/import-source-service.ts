/** 口座ごとの取り込み元と切り替え日の保存、ME側の口座名の候補（Issue #2130） */
import { prisma } from "@/lib/prisma"
import { invalidateLedgerSourceEtag } from "@/lib/ledger-sources/etag"
import { baseAccountName, isLedgerProvider, MF_PROVIDER, normalizeExternalName } from "@/lib/ledger-sources/mapping"
import { AIDE_MF_TRANSACTIONS_PATH } from "@/lib/ledger-sources/mf/fetch"
import { accountNamesOf } from "@/lib/ledger-sources/routing"
import { parseMfTransactions } from "@/lib/ledger-sources/mf/adapter"
import { parseMfInstitutionBalances } from "@/lib/ledger-sources/mf/balances"
import { MONEYFORWARD_SUMMARY_PATH } from "@/lib/moneyforward-aide"
import { requestAideJson } from "@/lib/zaim-aide"

export async function setAccountImportSource(userId: string, accountId: number, provider: string, switchDate: string | null): Promise<void> {
    if (!isLedgerProvider(provider)) throw new Error("取り込み元が不正です")
    const mf = provider === MF_PROVIDER
    if (mf && !/^\d{4}-\d{2}-\d{2}$/.test(switchDate ?? "")) throw new Error("切り替え日を入力してください")
    const result = await prisma.ledgerAccount.updateMany({
        where: { id: accountId, userId },
        data: { importProvider: mf ? MF_PROVIDER : null, importSwitchDate: mf ? switchDate : null },
    })
    if (result.count === 0) throw new Error("口座が見つかりません")
    // 取り込む明細が変わるので、次の定期実行が304で見送らないようにする
    await invalidateLedgerSourceEtag(userId)
}

export interface MfAccountNames {
    /** 口座名と明細の件数 */
    counts: Map<string, number>
    /** 残高の内訳の行（`金融機関／名称`）と残高。行が2つ以上ある金融機関だけ（#2140） */
    balanceRows: Map<string, number>
}

/**
 * MEの明細と残高に出てくる口座名と、明細の件数。口座へ対応付けるまで取引を作らないため、候補はAIDEの応答から出す。
 * 片方が読めなくても、読めたぶんを返す
 */
export async function loadMfAccountNames(): Promise<MfAccountNames> {
    const names = new Map<string, number>()
    const balanceRows = new Map<string, number>()
    const [transactions, summary] = await Promise.allSettled([requestAideJson(AIDE_MF_TRANSACTIONS_PATH), requestAideJson(MONEYFORWARD_SUMMARY_PATH)])
    if (transactions.status === "fulfilled") {
        for (const record of parseMfTransactions(transactions.value).records) {
            for (const name of accountNamesOf(record)) names.set(name, (names.get(name) ?? 0) + 1)
        }
    }
    if (summary.status === "fulfilled") {
        const balances = (summary.value as { balances?: unknown } | null)?.balances
        for (const row of Array.isArray(balances) ? balances : []) {
            const name = normalizeExternalName((row as { account?: unknown })?.account)
            if (name && !names.has(name)) names.set(name, 0)
        }
        const parsed = parseMfInstitutionBalances(summary.value)
        const rows = [...parsed.depositRows, ...parsed.liabilityRows]
        const perInstitution = new Map<string, number>()
        for (const row of rows) perInstitution.set(baseAccountName(row.name), (perInstitution.get(baseAccountName(row.name)) ?? 0) + 1)
        for (const row of rows) {
            if ((perInstitution.get(baseAccountName(row.name)) ?? 0) > 1) balanceRows.set(row.name, row.amount)
        }
    }
    if (transactions.status === "rejected" && summary.status === "rejected") throw transactions.reason
    return { counts: names, balanceRows }
}
