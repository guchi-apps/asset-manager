import SwiftUI
import WidgetKit

// 資産ウィジェット「資産」の表示部分（#1791）。ホームの資産カード（`components/dashboard/summary-cards.tsx`）の
// 赤枠の部分と同じ内容。色は Web 版の区分色（`components/dashboard/breakdown-style.ts`）に揃える。

private enum Palette {
    static let investment = Color(red: 0x03 / 255, green: 0x69 / 255, blue: 0xa1 / 255)
    static let emergency = Color(red: 0x7c / 255, green: 0x3a / 255, blue: 0xed / 255)
    static let savings = Color(red: 0x0d / 255, green: 0x94 / 255, blue: 0x88 / 255)
    static let living = Color(red: 0xf5 / 255, green: 0x9e / 255, blue: 0x0b / 255)
    static let liability = Color(red: 0xdc / 255, green: 0x26 / 255, blue: 0x26 / 255)
    static let creditCard = Color(red: 0xea / 255, green: 0x58 / 255, blue: 0x0c / 255)
    static let gain = Color(red: 0x16 / 255, green: 0xa3 / 255, blue: 0x4a / 255)
    static let loss = Color(red: 0xdc / 255, green: 0x26 / 255, blue: 0x26 / 255)
    static let stale = Color(red: 0xea / 255, green: 0x58 / 255, blue: 0x0c / 255)
}

/// 取得から24時間以上たつと橙色にする（Web版 `lib/relative-time.ts` の `isStale` と同じ）
private let staleInterval: TimeInterval = 24 * 60 * 60

private enum AmountText {
    private static let formatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.groupingSeparator = ","
        f.maximumFractionDigits = 0
        return f
    }()

    /// 3桁区切り。負は「−」（Web版と同じ全角マイナス）
    static func plain(_ value: Int) -> String {
        let text = formatter.string(from: NSNumber(value: abs(value))) ?? "\(abs(value))"
        return value < 0 ? "−\(text)" : text
    }

    /// 損益。0は「±0」、正は「+」付き
    static func signed(_ value: Int) -> String {
        if value == 0 { return "±0" }
        return value > 0 ? "+\(plain(value))" : plain(value)
    }
}

private func gainColor(_ value: Int) -> Color { value >= 0 ? Palette.gain : Palette.loss }

/// 割合の帯。上が資産（投資・生活防衛費・貯蓄・生活資金）、下が右寄せで負債（負債・クレジットカード）
private struct BreakdownBars: View {
    let ratios: AssetSummary.Ratios
    let hasLiability: Bool

    var body: some View {
        VStack(spacing: 3) {
            bar(height: 7, segments: [
                (ratios.investment, Palette.investment),
                (ratios.emergency, Palette.emergency),
                (ratios.savings, Palette.savings),
                (ratios.living, Palette.living),
            ], trailing: false)
            bar(height: 4, segments: hasLiability ? liabilitySegments : [], trailing: true)
        }
    }

    private var liabilitySegments: [(Double, Color)] {
        let liability = min(100, ratios.liability)
        return [(liability, Palette.liability), (min(100 - liability, ratios.creditCard), Palette.creditCard)]
    }

    private func bar(height: CGFloat, segments: [(Double, Color)], trailing: Bool) -> some View {
        GeometryReader { proxy in
            HStack(spacing: 0) {
                if trailing { Spacer(minLength: 0) }
                ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                    Rectangle()
                        .fill(segment.1)
                        .frame(width: proxy.size.width * max(0, segment.0) / 100)
                }
                if !trailing { Spacer(minLength: 0) }
            }
            .frame(width: proxy.size.width, height: height)
            .background(Color.secondary.opacity(0.18))
            .clipShape(RoundedRectangle(cornerRadius: height / 2, style: .continuous))
        }
        .frame(height: height)
    }
}

private struct ChangeLabel: View {
    let title: String
    let value: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.system(size: 9)).foregroundStyle(.secondary)
            Text(AmountText.signed(value))
                .font(.system(size: 12, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(gainColor(value))
                .minimumScaleFactor(0.6)
                .lineLimit(1)
        }
    }
}

private struct NetWorthText: View {
    let value: Int
    let size: CGFloat

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text("¥").font(.system(size: size * 0.5, weight: .semibold)).foregroundStyle(.secondary)
            Text(AmountText.plain(value))
                .font(.system(size: size, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(value < 0 ? Palette.loss : Color.primary)
                .minimumScaleFactor(0.5)
                .lineLimit(1)
        }
    }
}

private struct FetchedAtLabel: View {
    let summary: AssetSummary
    let now: Date

    var body: some View {
        if let date = summary.fetchedDate {
            let stale = now.timeIntervalSince(date) >= staleInterval
            Text("取得 \(date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute().locale(Locale(identifier: "ja_JP"))))")
                .font(.system(size: 9))
                .foregroundStyle(stale ? Palette.stale : Color.secondary)
                .lineLimit(1)
        }
    }
}

struct AssetSummaryWidgetView: View {
    /// `@Environment(\.widgetFamily)` は外から差し替えられないため引数で受ける（書き出しのテストが使う。#1787）
    let family: WidgetFamily
    /// まだ一度も取得できていない（アプリを開いていない・未ログイン）ときは nil
    let summary: AssetSummary?
    let now: Date

    var body: some View {
        Group {
            if let summary {
                switch family {
                case .systemMedium: medium(summary)
                default: small(summary)
                }
            } else {
                empty
            }
        }
        .widgetURL(URL(string: "assetmanager://open?path=%2F"))
        .containerBackground(for: .widget) { Color(.systemBackground) }
        .accessibilityElement(children: .combine)
    }

    private func small(_ s: AssetSummary) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("純資産").font(.system(size: 10)).foregroundStyle(.secondary)
            NetWorthText(value: s.netWorth, size: 22)
            HStack(alignment: .top, spacing: 10) {
                ChangeLabel(title: "1日前比", value: s.dailyChange)
                ChangeLabel(title: "7日前比", value: s.weeklyChange)
            }
            Spacer(minLength: 0)
            BreakdownBars(ratios: s.ratios, hasLiability: s.totalLiabilities > 0)
        }
    }

    private func medium(_ s: AssetSummary) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .bottom, spacing: 14) {
                VStack(alignment: .leading, spacing: 0) {
                    Text("純資産（総資産 − 負債）").font(.system(size: 10)).foregroundStyle(.secondary)
                    NetWorthText(value: s.netWorth, size: 26)
                }
                Spacer(minLength: 0)
                VStack(alignment: .leading, spacing: 0) {
                    Text("総資産").font(.system(size: 9)).foregroundStyle(.secondary)
                    Text(AmountText.plain(s.totalAssets)).font(.system(size: 13, weight: .semibold)).monospacedDigit()
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text("負債").font(.system(size: 9)).foregroundStyle(.secondary)
                    Text(s.totalLiabilities == 0 ? "0" : "−\(AmountText.plain(s.totalLiabilities))")
                        .font(.system(size: 13, weight: .semibold)).monospacedDigit()
                        .foregroundStyle(s.totalLiabilities == 0 ? Color.primary : Palette.loss)
                }
            }
            HStack(alignment: .top, spacing: 16) {
                ChangeLabel(title: "損益 1日前比", value: s.dailyChange)
                ChangeLabel(title: "損益 7日前比", value: s.weeklyChange)
                ChangeLabel(title: "損益 30日前比", value: s.monthlyChange)
                if let totalProfit = s.totalProfit {
                    ChangeLabel(title: "通算損益", value: totalProfit)
                }
            }
            Spacer(minLength: 0)
            BreakdownBars(ratios: s.ratios, hasLiability: s.totalLiabilities > 0)
            HStack {
                FetchedAtLabel(summary: s, now: now)
                Spacer(minLength: 0)
            }
        }
    }

    private var empty: some View {
        VStack(spacing: 4) {
            Image(systemName: "yensign.circle").font(.title2).foregroundStyle(.secondary)
            Text("アプリを開くと\n資産を表示します")
                .font(.system(size: 11))
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
