/**
 * Zaimを使っている口座・資産があるかの判定（Issue #2192）。
 *
 * 1つも無ければ、定期実行と手動の取り込みはZaimを読まず、通知もしない。Zaimをやめた利用者が
 * 止まったZaimの失敗を受け取り続けないためと、MEの取り込みがZaimに左右されないため。
 */
import { prisma } from "@/lib/prisma"
import { ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { isMfAccountAt, type AccountImportSetting } from "@/lib/ledger-sources/routing"
import { getCalendarDayKey } from "@/lib/valuation-day"
import { splitAliases } from "@/lib/zaim-match"

export interface ZaimUsageAccount extends AccountImportSetting {
    hasStatementFeed: boolean
}

export interface ZaimUsageMapping {
    provider: string
    accountId: number | null
    retired: boolean
}

/**
 * 家計簿がZaimを使うか。
 * - MEへ切り替えた口座が無ければ使う（Zaimが唯一の取り込み元。最初の取り込みは口座の対応が無いまま読む）
 * - MEを使い始めたあとは、MEでない口座に「明細が届く」か「Zaimの口座名との対応」があるときだけ使う
 */
export function usesZaimForLedger(
    accounts: readonly ZaimUsageAccount[],
    mappings: readonly ZaimUsageMapping[],
    today: string
): boolean {
    if (!accounts.some((a) => isMfAccountAt(a, today))) return true
    const mapped = new Set(mappings.filter((m) => m.provider === ZAIM_PROVIDER && !m.retired).map((m) => m.accountId))
    return accounts.some((a) => !isMfAccountAt(a, today) && (a.hasStatementFeed || mapped.has(a.id)))
}

export async function loadUsesZaimForLedger(userId: string, now = new Date()): Promise<boolean> {
    const [accounts, mappings] = await Promise.all([
        prisma.ledgerAccount.findMany({
            where: { userId },
            select: { id: true, hasStatementFeed: true, importProvider: true, importSwitchDate: true },
        }),
        prisma.ledgerSourceAccountMapping.findMany({
            where: { userId, provider: ZAIM_PROVIDER, target: "ACCOUNT", accountId: { not: null } },
            select: { provider: true, accountId: true, retired: true },
        }),
    ])
    return usesZaimForLedger(accounts, mappings, getCalendarDayKey(now))
}

/** 取得元がZaimで、Zaimでの名称を持つ自動取得の対象。名称が無いカテゴリはZaimの値が反映されないので数えない */
export async function hasZaimValuationTargets(userId: string): Promise<boolean> {
    const categories = await prisma.category.findMany({
        where: { userId, isValuationTarget: true, valuationSource: "ZAIM" },
        select: { valuationAlias: true },
    })
    return categories.some((c) => splitAliases(c.valuationAlias).length > 0)
}
