import { getLifePlanPageData } from "@/app/actions/life-plan"
import { LifePlanView } from "@/components/life-plan/life-plan-view"

export const dynamic = "force-dynamic"

/** ライフプラン（生涯収支計画。Issue #1758）。分析の共通タブの末尾 */
export default async function LifePlanPage() {
    const data = await getLifePlanPageData()
    if (!data) return null
    return <LifePlanView data={data} />
}
