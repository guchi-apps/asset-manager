/** 口座ごとの明細・残高の取得元と切り替え日の保存、ME側の口座名の候補（Issue #2130） */
import { prisma } from "@/lib/prisma"
import { keepPointBaseOnUnsync } from "@/lib/ledger-point-service"
import { confirmPendingEntries } from "@/lib/ledger-pending-confirm"
import { invalidateLedgerSourceEtag } from "@/lib/ledger-sources/etag"
import { baseAccountName, isSourceChoice, MF_PROVIDER, NO_PROVIDER, normalizeExternalName } from "@/lib/ledger-sources/mapping"
import { AIDE_MF_TRANSACTIONS_PATH } from "@/lib/ledger-sources/mf/fetch"
import { accountNamesOf } from "@/lib/ledger-sources/routing"
import { parseMfTransactions } from "@/lib/ledger-sources/mf/adapter"
import { parseMfInstitutionBalances, type MfInstitutionBalances } from "@/lib/ledger-sources/mf/balances"
import { matchMfOnlineAccounts } from "@/lib/ledger-sources/mf/online-accounts"
import { MONEYFORWARD_SUMMARY_PATH } from "@/lib/moneyforward-aide"
import { requestAideJson } from "@/lib/zaim-aide"

export async function setAccountImportSource(userId: string, accountId: number, provider: string, switchDate: string | null): Promise<void> {
    if (!isSourceChoice(provider)) throw new Error("取り込み元が不正です")
    const mf = provider === MF_PROVIDER
    if (mf && !/^\d{4}-\d{2}-\d{2}$/.test(switchDate ?? "")) throw new Error("切り替え日を入力してください")
    const current = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { importProvider: true } })
    if (!current) throw new Error("口座が見つかりません")
    // 明細を取らない口座は明細が届かない（反映待ちにしない）。取り始める口座は届く口座に戻す（#2193）
    const feed = provider === NO_PROVIDER ? { hasStatementFeed: false } : current.importProvider === NO_PROVIDER ? { hasStatementFeed: true } : {}
    await prisma.$transaction(async (tx) => {
        const save = () => tx.ledgerAccount.updateMany({
            where: { id: accountId, userId },
            data: { importProvider: mf ? MF_PROVIDER : provider === NO_PROVIDER ? NO_PROVIDER : null, importSwitchDate: mf ? switchDate : null, ...feed },
        })
        await keepPointBaseOnUnsync(tx, userId, accountId, save)
        if (provider === NO_PROVIDER && current.importProvider !== NO_PROVIDER) await confirmPendingEntries(tx, userId, accountId)
    })
    // 取り込む明細が変わるので、次の定期実行が304で見送らないようにする
    await invalidateLedgerSourceEtag(userId)
}

/** 残高の取得元を保存する（#2193）。null は指定をやめて明細の取得元に合わせる（#2208） */
export async function setAccountBalanceSource(userId: string, accountId: number, provider: string | null): Promise<void> {
    if (provider !== null && !isSourceChoice(provider)) throw new Error("取得元が不正です")
    const result = await prisma.ledgerAccount.updateMany({ where: { id: accountId, userId }, data: { balanceProvider: provider } })
    if (result.count === 0) throw new Error("口座が見つかりません")
}

export interface MfAccountNames {
    /** 口座名と明細の件数 */
    counts: Map<string, number>
    /** 残高の内訳の行（`金融機関／名称`）と残高（#2140） */
    balanceRows: Map<string, number>
    /** ポイント・マイルの行（`金融機関／名称`）と数量（#2195） */
    pointRows: Map<string, number>
    /** 連携先の名前と、MEが金融機関から最後に取得した時刻（#2155） */
    updatedAt: Map<string, string | null>
    /** 金融機関ごとの合計と内訳の残高（預金と負債は別。#2171）。残高を読めなければ null */
    institutions: MfInstitutionBalances | null
}

/**
 * MEの明細・残高・連携口座の一覧に出てくる口座名と、明細の件数。口座へ対応付けるまで取引を作らないため、候補はAIDEの応答から出す。
 * 片方が読めなくても、読めたぶんを返す
 */
export async function loadMfAccountNames(): Promise<MfAccountNames> {
    const names = new Map<string, number>()
    const balanceRows = new Map<string, number>()
    const pointRows = new Map<string, number>()
    let updatedAt = new Map<string, string | null>()
    let institutions: MfInstitutionBalances | null = null
    const [transactions, summary] = await Promise.allSettled([requestAideJson(AIDE_MF_TRANSACTIONS_PATH), requestAideJson(MONEYFORWARD_SUMMARY_PATH)])
    if (transactions.status === "fulfilled") {
        for (const record of parseMfTransactions(transactions.value).records) {
            for (const name of accountNamesOf(record)) names.set(name, (names.get(name) ?? 0) + 1)
        }
    }
    if (summary.status === "fulfilled") {
        const { balances, onlineAccounts } = (summary.value ?? {}) as { balances?: unknown; onlineAccounts?: unknown }
        for (const row of Array.isArray(balances) ? balances : []) {
            const name = normalizeExternalName((row as { account?: unknown })?.account)
            if (name && !names.has(name)) names.set(name, 0)
        }
        // 明細も残高も無い連携先も、取れていないことが分かるように出す（#2155）
        const online = (Array.isArray(onlineAccounts) ? onlineAccounts : []).flatMap((row) => {
            const { name: rawName, lastUpdatedAt } = (row ?? {}) as { name?: unknown; lastUpdatedAt?: unknown }
            const name = normalizeExternalName(rawName)
            return name ? [{ name, lastUpdatedAt: typeof lastUpdatedAt === "string" ? lastUpdatedAt : null }] : []
        })
        const matched = matchMfOnlineAccounts([...names.keys()].map(baseAccountName), online)
        updatedAt = matched.updatedAt
        for (const name of matched.missing) names.set(name, 0)
        const parsed = parseMfInstitutionBalances(summary.value)
        institutions = parsed
        // 行が1つだけの金融機関も出す。明細の内訳と残高の名称が違うカードは、この行を対応付ける（#2146）
        for (const row of [...parsed.depositRows, ...parsed.liabilityRows]) balanceRows.set(row.name, row.amount)
        for (const row of parsed.pointRows) pointRows.set(row.name, row.amount)
    }
    if (transactions.status === "rejected" && summary.status === "rejected") throw transactions.reason
    return { counts: names, balanceRows, pointRows, updatedAt, institutions }
}
