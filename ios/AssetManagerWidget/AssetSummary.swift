import Foundation

/// ホームの資産カードと同じ集計（`GET /api/widget/asset-summary`。サーバー側は `lib/widget-asset-summary.ts` の
/// `WidgetAssetSummary`）。アプリが取得して共有領域（App Group）へ JSON のまま保存し、ウィジェットが読む（#1791）。
/// キー名はサーバーと揃えること。
struct AssetSummary: Codable, Equatable {
    var netWorth: Int
    var totalAssets: Int
    /// 負債の合計。正の値
    var totalLiabilities: Int
    var dailyChange: Int
    var weeklyChange: Int
    var monthlyChange: Int
    /// 通算損益（評価額 − 取得原価 ＋ 実現損益）。旧版のサーバー・保存済みJSONには無いので省略可（#2024）
    var totalProfit: Int?
    /// 総資産を100%とした割合（%）。負債は総資産に対する比で、足しても100にならない
    var ratios: Ratios
    /// 評価額を最後に取得できた時刻（ISO8601）
    var fetchedAt: String?

    struct Ratios: Codable, Equatable {
        var investment: Double
        var emergency: Double
        var savings: Double
        var living: Double
        var liability: Double
        var creditCard: Double
    }

    /// ウィジェットの見た目の確認用（ダミー）
    static let sample = AssetSummary(
        netWorth: 6_311_252, totalAssets: 7_508_724, totalLiabilities: 1_197_472,
        dailyChange: 1_989, weeklyChange: 100_583, monthlyChange: -124_420, totalProfit: 812_340,
        ratios: Ratios(investment: 65.0, emergency: 20.0, savings: 10.5, living: 4.4, liability: 10.7, creditCard: 5.3),
        fetchedAt: nil
    )

    var fetchedDate: Date? {
        guard let fetchedAt else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: fetchedAt) ?? ISO8601DateFormatter().date(from: fetchedAt)
    }
}

/// アプリとウィジェットの共有領域。アプリ側 `WidgetSync.swift` の `WidgetSync` と同じ値にすること
/// （`ios/scripts/check-consistency.mjs` が照合する）
enum AssetSummaryShared {
    static let appGroup = "group.com.gucchii.assetmanager"
    static let summaryKey = "assetSummary"

    static func load() -> AssetSummary? {
        guard
            let data = UserDefaults(suiteName: appGroup)?.data(forKey: summaryKey)
        else { return nil }
        return try? JSONDecoder().decode(AssetSummary.self, from: data)
    }
}
