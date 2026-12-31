"use server"

import { revalidateUserDashboard } from "@/lib/dashboard-cache"
import { revalidatePath } from "next/cache"
import { getCurrentUser } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isZaimAllowedEmail } from "@/lib/zaim-access"
import { baseAccountName, guessAccount, hasAccountDetail } from "@/lib/ledger-sources/mapping"
import { applySourceMappings, writeAccountMapping } from "@/lib/ledger-sources/mapping-service"
import { invalidateLedgerSourceEtag } from "@/lib/ledger-sources/etag"
import { activeItemKeys, aliasField, aliasParts, itemKey, ledgerProvider, overlapsSourceItem } from "@/lib/source-mapping"
import { toggleAliasName } from "@/lib/valuation-test-view"
import type { ValuationSourceKey } from "@/lib/zaim-match"

type Destination = { kind: "account" | "asset"; id: number } | { kind: "unused" | "unset" | "create" | "info" }

export async function saveSourceMapping(source: ValuationSourceKey, name: string, destination: Destination, aliasName = name) {
    const user = await getCurrentUser()
    if (!user) return { success: false, error: "ログインが必要です" }
    if ((source !== "ZAIM" && source !== "MONEYFORWARD") || typeof name !== "string" || !name.trim() || [...name].length > 191) {
        return { success: false, error: "取得項目の名前を確認してください" }
    }
    if (!["account", "asset", "unused", "unset", "create", "info"].includes(destination?.kind)) {
        return { success: false, error: "行き先を選んでください" }
    }
    const canUseValuation = isZaimAllowedEmail(user.email)
    if (destination.kind === "asset" && !canUseValuation) return { success: false, error: "投資資産の連携を設定できません" }

    if (typeof aliasName !== "string" || itemKey(source, aliasName) !== itemKey(source, name)) {
        return { success: false, error: "取得項目の名前が一致しません" }
    }
    const provider = ledgerProvider(source)
    const userId = user.id
    const key = itemKey(source, name)
    const field = aliasField(source)
    try {
        const error = await prisma.$transaction(async (tx) => {
            // 評価額の詳細設定と同じ順序でロックする。
            await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`
            const assets = await tx.category.findMany({ where: { userId } })
            const destinationAsset = destination.kind === "asset" ? assets.find((asset) => asset.id === destination.id) : undefined
            if (destination.kind === "asset" && !destinationAsset?.isValuationTarget) return "投資資産が見つかりません"
            if (destinationAsset && destinationAsset.valuationSource !== source) return "投資資産の取得元を先に切り替えてください"

            const mappings = await tx.ledgerSourceAccountMapping.findMany({ where: { userId, provider } })
            const names = new Set(mappings.filter((row) => itemKey(source, row.externalName) === key).map((row) => row.externalName))
            // 明細側のME名は全角スラッシュで格納される。既存の表記を優先する。
            if (names.size === 0) names.add(name)
            const matches = assets.filter((asset) => activeItemKeys(asset).some((existing) => overlapsSourceItem(key, existing)))
            if (matches.length && !canUseValuation) return "投資資産の取得元に登録済みです"

            if (destinationAsset && !activeItemKeys(destinationAsset).includes(key)) {
                const next = toggleAliasName(destinationAsset[field], aliasName)
                if ("error" in next) return next.error
                await tx.category.update({ where: { id: destinationAsset.id }, data: { [field]: next.alias } })
            }
            for (const asset of matches) {
                if (asset.id === destinationAsset?.id) continue
                const alias = aliasParts(asset[field]).filter((part) => !overlapsSourceItem(key, itemKey(source, part))).join(",") || null
                await tx.category.update({ where: { id: asset.id }, data: { [field]: alias } })
            }

            let accountId = destination.kind === "account" ? destination.id : null
            if (destination.kind === "create") {
                const guess = guessAccount(name)
                if (guess.target !== "ACCOUNT") throw new Error("口座の種類を決められません")
                const existing = await tx.ledgerAccount.findFirst({ where: { userId, name }, select: { id: true } })
                const last = await tx.ledgerAccount.findFirst({ where: { userId }, orderBy: { order: "desc" }, select: { order: true } })
                accountId = existing?.id ?? (await tx.ledgerAccount.create({
                    data: { userId, name, kind: guess.kind, hasStatementFeed: guess.hasStatementFeed, order: (last?.order ?? -1) + 1 },
                })).id
            }
            for (const externalName of names) {
                const inherited = hasAccountDetail(provider, externalName) && mappings.some((row) => row.externalName === baseAccountName(externalName))
                const target = accountId !== null || (destination.kind === "asset" && inherited)
                    ? "ACCOUNT" : destination.kind === "unused" ? "UNUSED" : destination.kind === "info" ? "INFO_SOURCE" : null
                // 内訳の取り込み済み取引は新しい口座へ移す。口座を指さない ACCOUNT（資産へ向けるとき）は移す先が無い
                await writeAccountMapping(tx, userId, provider, externalName, target, accountId, target !== "ACCOUNT" || accountId !== null)
            }
            await invalidateLedgerSourceEtag(userId, tx)
            return null
        })
        if (error) return { success: false, error }
        // 口座が未定のまま取り込んだ取引にも反映する
        await applySourceMappings(userId, provider)
        revalidatePath("/data-fetch", "layout")
        revalidatePath("/ledger")
        revalidateUserDashboard(userId)
        return { success: true }
    } catch (error) {
        console.error("取得項目の対応を保存できませんでした", error)
        return { success: false, error: "取得項目の対応を保存できませんでした" }
    }
}
