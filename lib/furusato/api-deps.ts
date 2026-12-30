// ふるさと納税のサーバー間APIの本物の依存（Issue #1877）。判定・組み立ては `lib/furusato/api.ts`。
import { revalidatePath } from "next/cache"

import { isAutomationAuthorizedShared, type AutomationScope } from "@/lib/automation-auth"
import { jstTodayKey } from "@/lib/date-field"
import type { FurusatoApiDeps } from "@/lib/furusato/api"
import { createDonation, findDonation } from "@/lib/furusato/service"
import { loadFurusatoYear } from "@/lib/furusato/year"
import { meisaiClosedMessage } from "@/lib/meisai-cutover"
import { findZaimSyncUser } from "@/lib/zaim-sync"

export function createFurusatoApiDeps(
    authorization: string | null,
    scope: AutomationScope,
    route: string
): FurusatoApiDeps {
    return {
        isAuthorized: () => isAutomationAuthorizedShared(authorization, scope, route),
        findUser: () => findZaimSyncUser(),
        loadYear: loadFurusatoYear,
        createDonation,
        findDonation,
        revalidate: () => revalidatePath("/furusato", "layout"),
        closedMessage: () => meisaiClosedMessage(),
        currentYear: () => Number(jstTodayKey().slice(0, 4)),
    }
}
