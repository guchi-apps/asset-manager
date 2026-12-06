import Foundation
import WebKit
import WidgetKit

/// ウィジェット「資産」（#1791）へ渡す集計の取得と保存。
///
/// ログインのCookieは WKWebView の中にしか無いので、WebView内で `fetch` を実行して結果を受け取る。
/// 取得できなかったとき（未ログイン・307・503・通信不達）は、保存済みの値を消さずに残す。
/// ログイン画面が表示されたとき（ログアウト・セッション失効）だけは、別アカウントの値が残らないよう消す。
/// 保存先の名前は、ウィジェット側 `AssetSummary.swift` の `AssetSummaryShared` と同じにすること
/// （`ios/scripts/check-consistency.mjs` が照合する）。
@MainActor
final class WidgetSync {
    static let appGroup = "group.com.gucchii.assetmanager"
    static let summaryKey = "assetSummary"
    static let widgetKind = "AssetSummaryWidget"
    static let endpoint = "/api/widget/asset-summary"
    /// 前回の取得からこの間隔より短いときは取得しない
    static let minimumInterval: TimeInterval = 5 * 60

    private var lastAttempt: Date?
    private var isRunning = false

    /// `force` が false のときは、前回の試行から `minimumInterval` 以内なら何もしない
    func sync(using webView: WKWebView, force: Bool = false) async {
        // ログイン画面が表示されたら（ログアウト・セッション失効）、共有領域の集計を消す。
        // 残すと、別のアカウントでログインし直すまで、前のアカウントの資産がウィジェットに出続ける
        if let url = webView.url, AppConfig.isAppURL(url), url.path == "/login" {
            clear()
            return
        }
        guard !isRunning else { return }
        if !force, let lastAttempt, Date().timeIntervalSince(lastAttempt) < Self.minimumInterval { return }
        // ログイン前の画面（/login など）では叩かない
        guard let url = webView.url, AppConfig.isAppURL(url), url.path != "/login" else { return }
        isRunning = true
        defer { isRunning = false }
        lastAttempt = Date()

        let script = """
        const response = await fetch(path, { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' });
        if (response.status !== 200) { return { status: response.status }; }
        return { status: 200, body: await response.text() };
        """
        let value = try? await webView.callAsyncJavaScript(
            script,
            arguments: ["path": Self.endpoint],
            contentWorld: .page
        )
        guard
            let dictionary = value as? [String: Any],
            dictionary["status"] as? Int == 200,
            let body = dictionary["body"] as? String,
            let data = body.data(using: .utf8),
            Self.isSummary(data)
        else { return }

        UserDefaults(suiteName: Self.appGroup)?.set(data, forKey: Self.summaryKey)
        WidgetCenter.shared.reloadTimelines(ofKind: Self.widgetKind)
    }

    /// 保存済みの集計を消してウィジェットを更新する。消す対象がないときは何もしない
    private func clear() {
        guard let defaults = UserDefaults(suiteName: Self.appGroup),
              defaults.data(forKey: Self.summaryKey) != nil else { return }
        defaults.removeObject(forKey: Self.summaryKey)
        WidgetCenter.shared.reloadTimelines(ofKind: Self.widgetKind)
    }

    /// 集計のJSONとして読めるものだけを保存する（エラー応答や別のページで上書きしない）
    private static func isSummary(_ data: Data) -> Bool {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return object["netWorth"] is NSNumber && object["ratios"] is [String: Any]
    }
}
