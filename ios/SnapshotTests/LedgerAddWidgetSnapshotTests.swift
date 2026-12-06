import SwiftUI
import WidgetKit
import XCTest

/// ウィジェット（`ios/AssetManagerWidget`）を画像へ書き出す（#1787）。
/// 対応サイズは各`Widget`の`.supportedFamilies`と揃える。
/// `manifest.json`は`finish()`で1つだけ書くため、すべてのウィジェットをこの1つのテストで書き出す
final class LedgerAddWidgetSnapshotTests: XCTestCase {
    private static let path = "ios/AssetManagerWidget/AssetManagerWidget.swift"

    @MainActor
    func testWriteWidgetSnapshots() throws {
        guard var writer = try WidgetSnapshotWriter.fromEnvironment() else {
            throw XCTSkip("SNAPSHOT_OUT が無いため書き出しません")
        }
        try writer.write(path: Self.path, widget: "LedgerAddWidget", surface: .accessoryCircular) {
            LedgerAddWidgetView(family: .accessoryCircular)
        }

        // 資産ウィジェット（#1791）。見本データで小・中を書き出す
        var sample = AssetSummary.sample
        sample.fetchedAt = "2026-12-06T05:20:00Z"
        let families: [(WidgetFamily, WidgetSnapshotSurface)] = [
            (.systemSmall, .systemSmall),
            (.systemMedium, .systemMedium),
        ]
        for (family, surface) in families {
            try writer.write(path: Self.path, widget: "AssetSummaryWidget", surface: surface) {
                AssetSummaryWidgetView(family: family, summary: sample, now: Date(timeIntervalSince1970: 1_796_534_400))
            }
        }
        try writer.finish()
    }
}
