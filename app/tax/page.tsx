import { redirect } from "next/navigation"

import { TaxYearPicker } from "@/components/tax/year-picker"
import { TaxYearSection } from "@/components/tax/tax-year-section"
import { getCurrentUserId } from "@/lib/auth"
import { getLockedYears, getTaxYearData, getTaxYears } from "@/lib/tax/data"
import { YearSchema } from "@/lib/tax/validators"

export const dynamic = "force-dynamic"

// 税務確認（Issue #716。明細ラボの /tax-return から移管）。
// 給与・賞与は #714、寄付明細は #715 の記録を参照し、年次控除・手動上書き・確定をここで持つ。
export default async function TaxPage({
    searchParams,
}: {
    searchParams: Promise<{ year?: string; open?: string }>
}) {
    const userId = await getCurrentUserId()
    if (!userId) redirect("/login")

    const { year: yearParam, open } = await searchParams
    const currentYear = new Date().getFullYear()
    const parsedYear = YearSchema.safeParse(Number(yearParam))
    const selectedYear = parsedYear.success ? parsedYear.data : currentYear

    const [{ years: dataYears }, lockedYears, data] = await Promise.all([
        getTaxYears(userId, selectedYear),
        getLockedYears(userId),
        getTaxYearData(userId, selectedYear),
    ])
    // 記録の無い過去の年を開いても、今年へ戻れるようにする
    const years = Array.from(new Set([...dataYears, currentYear])).sort((a, b) => b - a)

    return (
        <div className="space-y-4 pt-4">
            <div className="flex items-center justify-between gap-3">
                <h1 className="text-xl font-semibold">税務確認</h1>
                <TaxYearPicker years={years} selectedYear={selectedYear} lockedYears={lockedYears} />
            </div>

            {/* 年を切り替えたら入力欄・試算値の状態も作り直す */}
            <TaxYearSection key={selectedYear} data={data} isQuotaInitiallyOpen={open === "quota"} />
        </div>
    )
}
