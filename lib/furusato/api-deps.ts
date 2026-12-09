// ふるさと納税のサーバー間APIの本物の依存（Issue #1877）。判定・組み立ては `lib/furusato/api.ts`。
import { revalidatePath } from "next/cache"

import { isAutomationAuthorizedShared } from "@/lib/automation-auth"
import { jstTodayKey } from "@/lib/date-field"
import type { FurusatoApiDeps } from "@/lib/furusato/api"
import { createDonation, findDonation, getFurusatoSummaries, listDonations } from "@/lib/furusato/service"
import { meisaiClosedMessage } from "@/lib/meisai-cutover"
import { getTaxYearData } from "@/lib/tax/data"
import { computeQuota } from "@/lib/tax/quota"
import { findZaimSyncUser } from "@/lib/zaim-sync"

export function createFurusatoApiDeps(authorization: string | null): FurusatoApiDeps {
    return {
        isAuthorized: () => isAutomationAuthorizedShared(authorization),
        findUser: () => findZaimSyncUser(),
        // `/furusato` の画面（app/furusato/page.tsx）と同じ求め方
        loadYear: async (userId, year) => {
            const taxData = await getTaxYearData(userId, year)
            const adjustment = taxData.amounts.furusatoNozei ?? 0
            const quota = computeQuota({
                projection: taxData.projection,
                amounts: taxData.amounts,
                overrides: taxData.overrides,
                donation: taxData.donationSummary,
                grossIncome: taxData.overrides.annualGrossIncome ?? taxData.projection.estimatedGrossIncome,
                socialInsuranceTotal:
                    taxData.overrides.socialInsuranceTotal ?? taxData.projection.estimatedSocialInsuranceTotal,
            })
            const [rows, summaries] = await Promise.all([
                listDonations(userId, year),
                getFurusatoSummaries(userId, [year], { [year]: adjustment }),
            ])
            return {
                quota,
                isLimitOverridden: taxData.overrides.furusatoNozeiLimit !== undefined,
                summary: summaries[year],
                rows,
            }
        },
        createDonation,
        findDonation,
        revalidate: () => revalidatePath("/furusato", "layout"),
        closedMessage: () => meisaiClosedMessage(),
        currentYear: () => Number(jstTodayKey().slice(0, 4)),
    }
}
