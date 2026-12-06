import SwiftUI
import WidgetKit

/// ロック画面ウィジェット「明細入力」（#1205）。データは持たず、タップで家計簿の「手入力で追加」を開くだけ。
/// タップ先のURLは、アプリ側 `AppConfig.swift` の `ledgerAddHost`（スキーム `assetmanager`）と揃えること
/// （`ios/scripts/check-consistency.mjs` が照合する）。
struct LedgerAddEntry: TimelineEntry {
    let date: Date
}

struct LedgerAddProvider: TimelineProvider {
    func placeholder(in context: Context) -> LedgerAddEntry { LedgerAddEntry(date: .now) }

    func getSnapshot(in context: Context, completion: @escaping (LedgerAddEntry) -> Void) {
        completion(LedgerAddEntry(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<LedgerAddEntry>) -> Void) {
        // 表示が変わらないので、更新は要らない
        completion(Timeline(entries: [LedgerAddEntry(date: .now)], policy: .never))
    }
}

/// アプリアイコン（重なった3枚＋チェック）の単色版（#1765）。座標は `public/icon.svg` の図形と同じ。
/// ロック画面は色が出ないため、3枚は濃さで分け、手前の図形との境目はすき間を切り抜いて表す。
struct AssetManagerMark: View {
    /// 図形のうち描画に使う正方形（マークの中心は (256, 222)）
    private static let viewBox = CGRect(x: 106, y: 72, width: 300, height: 300)
    /// 切り抜くすき間の幅（図形の座標系）
    private static let gap: CGFloat = 12

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width, size.height) / Self.viewBox.width
            context.translateBy(x: size.width / 2, y: size.height / 2)
            context.scaleBy(x: scale, y: scale)
            context.translateBy(x: -Self.viewBox.midX, y: -Self.viewBox.midY)

            var check = Path()
            check.addLines([CGPoint(x: 176, y: 144), CGPoint(x: 240, y: 168), CGPoint(x: 328, y: 96)])
            let checkStyle = StrokeStyle(lineWidth: 24, lineCap: .round, lineJoin: .round)
            let checkCut = check.strokedPath(
                StrokeStyle(lineWidth: 24 + Self.gap * 2, lineCap: .round, lineJoin: .round))

            let top = Self.layer(offsetY: 0)
            let middle = Self.layer(offsetY: 56)
            let bottom = Self.layer(offsetY: 112)

            context.fill(top.subtracting(checkCut), with: .color(.white))
            context.fill(Self.cut(middle, below: top), with: .color(.white.opacity(0.65)))
            context.fill(Self.cut(bottom, below: middle), with: .color(.white.opacity(0.4)))
            context.stroke(check, with: .color(.white), style: checkStyle)
        }
        .aspectRatio(1, contentMode: .fit)
    }

    private static func layer(offsetY: CGFloat) -> Path {
        var path = Path()
        path.addLines([
            CGPoint(x: 136, y: 192 + offsetY), CGPoint(x: 256, y: 136 + offsetY),
            CGPoint(x: 376, y: 192 + offsetY), CGPoint(x: 256, y: 248 + offsetY),
        ])
        path.closeSubpath()
        return path
    }

    /// `path` から、手前の `upper` とその周りのすき間を除く
    private static func cut(_ path: Path, below upper: Path) -> Path {
        path.subtracting(upper)
            .subtracting(upper.strokedPath(StrokeStyle(lineWidth: gap * 2, lineJoin: .miter)))
    }
}

struct LedgerAddWidgetView: View {
    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            AssetManagerMark()
                .padding(11)
        }
        .widgetURL(URL(string: "assetmanager://ledger-add"))
        .containerBackground(.clear, for: .widget)
        .accessibilityElement()
        .accessibilityLabel("明細入力")
    }
}

struct LedgerAddWidget: Widget {
    let kind = "LedgerAddWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LedgerAddProvider()) { _ in
            LedgerAddWidgetView()
        }
        .configurationDisplayName("明細入力")
        .description("ロック画面から、家計簿の取引追加を開きます。")
        .supportedFamilies([.accessoryCircular])
    }
}

@main
struct AssetManagerWidgetBundle: WidgetBundle {
    var body: some Widget {
        LedgerAddWidget()
    }
}
