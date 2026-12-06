import SwiftUI
import WidgetKit
import XCTest

/// ウィジェット（`ios/AssetManagerWidget`）を画像へ書き出す（#1787）。
/// 対応サイズは`LedgerAddWidget`の`.supportedFamilies`と揃える
final class LedgerAddWidgetSnapshotTests: XCTestCase {
    private static let path = "ios/AssetManagerWidget/AssetManagerWidget.swift"
    private static let widget = "LedgerAddWidget"

    @MainActor
    func testWriteWidgetSnapshots() throws {
        guard var writer = try WidgetSnapshotWriter.fromEnvironment() else {
            throw XCTSkip("SNAPSHOT_OUT が無いため書き出しません")
        }
        let families: [(WidgetFamily, WidgetSnapshotSurface)] = [
            (.accessoryCircular, .accessoryCircular),
        ]
        for (family, surface) in families {
            try writer.write(path: Self.path, widget: Self.widget, surface: surface) {
                LedgerAddWidgetView(family: family)
            }
        }
        try writer.finish()
    }
}
