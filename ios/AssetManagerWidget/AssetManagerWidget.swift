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

/// 環境のサイズを読んで表示のビューへ渡す
struct LedgerAddWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        LedgerAddWidgetView(family: family)
    }
}

struct LedgerAddWidget: Widget {
    let kind = "LedgerAddWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LedgerAddProvider()) { _ in
            LedgerAddWidgetEntryView()
        }
        .configurationDisplayName("明細入力")
        .description("ロック画面から、家計簿の取引追加を開きます。")
        .supportedFamilies([.accessoryCircular])
    }
}

/// ホーム画面ウィジェット「資産」（#1791）。ホームの資産カードの要約。
/// データはアプリが共有領域（App Group）へ保存した値で、更新はアプリを開いたとき（`WidgetSync.swift`）。
/// タップ先は `assetmanager://open?path=%2F`（アプリのホーム）。
struct AssetSummaryEntry: TimelineEntry {
    let date: Date
    let summary: AssetSummary?
}

struct AssetSummaryProvider: TimelineProvider {
    func placeholder(in context: Context) -> AssetSummaryEntry {
        AssetSummaryEntry(date: .now, summary: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (AssetSummaryEntry) -> Void) {
        completion(AssetSummaryEntry(date: .now, summary: context.isPreview ? .sample : AssetSummaryShared.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<AssetSummaryEntry>) -> Void) {
        let entry = AssetSummaryEntry(date: .now, summary: AssetSummaryShared.load())
        // アプリが保存し直すと `reloadTimelines` で更新される。取得時刻の橙色（24時間）の切り替えのため、1時間ごとにも読み直す
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(60 * 60))))
    }
}

struct AssetSummaryWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: AssetSummaryEntry

    var body: some View {
        AssetSummaryWidgetView(family: family, summary: entry.summary, now: entry.date)
    }
}

struct AssetSummaryWidget: Widget {
    let kind = "AssetSummaryWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: AssetSummaryProvider()) { entry in
            AssetSummaryWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("資産")
        .description("純資産・総資産・負債と損益の値動きを表示します。アプリを開いたときに更新されます。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct AssetManagerWidgetBundle: WidgetBundle {
    var body: some Widget {
        LedgerAddWidget()
        AssetSummaryWidget()
    }
}
