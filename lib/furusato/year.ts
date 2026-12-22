// ふるさと納税の「その年の残り枠・集計・明細」の読み込み（Issue #1900）。
// `/furusato` の画面とサーバー間APIの両方がここを通るので、返す値はずれない。
// サーバー専用（`prisma` に依存する）。クライアントコンポーネントから import しないこと。
import { getFurusatoSummaries, listDonations } from "@/lib/furusato/service"
import { getTaxYearData } from "@/lib/tax/data"
import { computeQuota } from "@/lib/tax/quota"
import { uncoveredLabels } from "@/lib/tax/check"

export async function loadFurusatoYear(userId: string, year: number) {
    // 税務確認（#716）の値。年次控除の調整額（寄付明細に載せていない額）と残り枠を税務確認とそろえる
    const taxData = await getTaxYearData(userId, year)
    const adjustment = taxData.amounts.furusatoNozei ?? 0
    // 試算欄は保存されないため、税務確認を開いた直後と同じく実績＋見込み（上書きがあればそれ）で求める
    const quota = computeQuota({
        year,
        additional: taxData.additional,
        projection: taxData.projection,
        amounts: taxData.amounts,
        overrides: taxData.overrides,
        donation: taxData.donationSummary,
        grossIncome: taxData.overrides.annualGrossIncome ?? taxData.projection.estimatedGrossIncome,
        socialInsuranceTotal: taxData.overrides.socialInsuranceTotal ?? taxData.projection.estimatedSocialInsuranceTotal,
    })

    const [rows, summaries] = await Promise.all([
        listDonations(userId, year),
        getFurusatoSummaries(userId, [year], { [year]: adjustment }),
    ])

    return {
        quota,
        /** 上限額の手動上書きがあるか */
        isLimitOverridden: taxData.overrides.furusatoNozeiLimit !== undefined,
        summary: summaries[year],
        /** 年末の確認で記録された、計算に入らない控除の表示名（#2035） */
        uncovered: uncoveredLabels(taxData.checkItems),
        rows,
    }
}
