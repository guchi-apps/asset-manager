# iOSアプリ（#1106）

Asset Manager を iPhone の独立したアプリとして配るための設計の判断をまとめる。ビルド・配布・実機確認の手順は
[ios/README.md](../ios/README.md)。

## 方式: WKWebView の薄い殻

Morrow（#441）・IssueDeck・YoteiFlow・kurashio と同じく、SwiftUI + `WKWebView` で本番のWeb版を開くだけにした。

- 画面・機能・データはWeb版が正本。Webの更新はアプリを出し直さなくても次の起動から反映される
- アプリの殻（`ios/`）を変えたときだけ TestFlight へ上げ直す
- Capacitor 等のハイブリッド基盤は採らない（新しい依存が要り、ほかのアプリと構成が揃わない）

## どこをネイティブにしたか

| 機能 | 実装 | 理由 |
|---|---|---|
| Googleログイン | ネイティブ（`ASWebAuthenticationSession`） | Googleは埋め込みWebViewのOAuthを `disallowed_useragent` で拒む |
| ログインの引き継ぎ | サーバー（`/auth/native/start`・`/auth/native/consume`・`NativeAuthHandoff`） | 認証シートと WKWebView は Cookie を共有しない |
| レシート撮影 | **Web版のまま**（`getUserMedia` と `<input type="file" capture>`） | 下記 |
| 外部リンク | Safariへ渡す | アプリ内に他サイトを開かない |
| 通信失敗 | ネイティブの再試行画面 | WKWebView では Service Worker のオフライン表示が効かない |

### カメラをネイティブにしなかった理由

レシート撮影（`components/receipts/receipt-camera.tsx`）は、すでに `getUserMedia` の撮影画面と、使えないときの
`<input type="file" accept="image/*" capture="environment">`（標準カメラ）・写真の選択を持っている。WKWebView は
iOS 14.3 以降 `getUserMedia` に対応しており、アプリ側で次の3点を用意すれば同じ実装がそのまま動く。

1. `NSCameraUsageDescription`（無いとカメラに触れた時点でアプリが強制終了する）
2. `allowsInlineMediaPlayback = true`（無いと映像が全画面プレーヤーになり、撮影ボタンが押せない）
3. `WKUIDelegate.requestMediaCapturePermissionFor` で、同一オリジンのカメラだけを許す（WebKitの確認を毎回出さない）。
   **`decisionHandler` 版で書く**（#1423）。`requestMediaCapturePermissionFor` の名前のまま `async -> WKPermissionDecision` に
   すると、SDKのasync版（Swift名は `decideMediaCapturePermissionsFor:initiatedBy:type:`）とも一致せず、コンパイルは通るのに
   WebKitから呼ばれない。#1106〜#1197 のあいだはこの状態で、撮影のたびに「“asset.gucchii.com”がカメラを使用することを
   許可しますか?」が出ていた（#1197 で足したログが出なかったのも同じ理由）。`ios/scripts/check-consistency.mjs` が照合する

撮った画像はWeb版と同じく縮小（`lib/receipt-image-resize.ts`）してサーバーアクションへ送るので、解析・保存の経路も変わらない。

ネイティブのカメラ画面（VisionKit の書類スキャナー等）は、撮った画像をWeb側のアップロードへ渡す橋（JSブリッジか
専用のアップロードAPI）を新しく作る必要があり、初版としては大きい。実機でWebのカメラが撮りにくいと分かったら後続Issueにする。

## 画面下端の余白をiOSに足させない（#1707）

WebViewは画面の下端まで広げる（`ContentView` の `ignoresSafeArea(edges: .bottom)`）。標準の `WKWebView` では、
iOSがホームバーぶん（iPhoneで34pt）の余白をスクロールの末尾へ足すため、最下部まで送るとWebの固定表示
（下部メニュー）がそのぶん持ち上がる。`scrollView.contentInsetAdjustmentBehavior = .never` で無効にしている。

シミュレータ（iPhone 17）の実測では、メニュー下端のCSS座標は標準で途中800→最下部766、`.never` で800のまま。
`viewport-fit=cover` を指定していないので、`env(safe-area-inset-bottom)` はどちらでも0だった。
Web側へ `viewport-fit=cover` を足すとこの前提が変わり、下部メニューの位置が上がる。

## 起動時のローディング画面（#1659）

起動直後が真っ白にならないよう、2段で出す。Web版の起動画面はサーバーの最初の応答が届くまで描けないため、
どちらもアプリ側に持つ。

1. iOSの起動画面（静止画）: `ios/Info-URLTypes.plist` の `UILaunchScreen`（背景色 `HeaderBand` と `LaunchLogo`）。
   `INFOPLIST_KEY_UILaunchScreen_Generation` は付けない（空の白い起動画面になる）
2. `LaunchLoadingView`: `WebViewModel.isLoading` のあいだ WebView に重ねる。読み込み完了・失敗で消え、描画プロセスが
   落ちて読み直すときは再び出る。画面内の遷移や再読み込みでは出さない

アイコンは両方とも画面の中央に76ptで置く（切り替わりで動かさない）。`LaunchLogo` は `public/icon.svg` の写し。
見た目を変えるときはWeb版の `components/app-startup-fallback.tsx` も合わせて見る。iOSは起動画面をキャッシュするため、
更新直後に古いものが出たら端末の再起動か入れ直しで確かめる。

## ロック画面ウィジェット「明細入力」（#1205）

iPhoneのロック画面に置ける1×1（`accessoryCircular`）のウィジェット。タップすると `assetmanager://ledger-add` で
アプリが開き、`/ledger?add=1`（家計簿の「手入力で追加」）を表示する。

- アイコンはアプリアイコン（重なった3枚＋チェック）の単色版（#1765）。`AssetManagerMark` が `public/icon.svg` と同じ座標を
  `Canvas` で描く。ロック画面は色が出ないため、3枚は濃さ（100%・65%・40%）で分け、境目はすき間を切り抜く。
  アプリアイコンの図形を変えるときはここも直す

- ウィジェット以外からも `assetmanager://open?path=<URLエンコードしたパス（クエリ含む）>` で任意の画面を開ける（#1212。
  Morrowのメール提案などから渡される）。`path` は `/` 始まりのみ許可し、`//`・`/\` 始まり・制御文字を含むものは拒否する
  （外部サイトへ出さない）。実装は `AppConfig.appPath(forDeepLink:)`
- 拡張ターゲット `AssetManagerWidget`（`ios/AssetManagerWidget/`、Bundle ID `com.gucchii.assetmanager.widget`）。
  「明細入力」は持たない静的表示。データを受け渡すのは下の「ホーム画面ウィジェット「資産」」だけ
- アプリ側は `onOpenURL` → `WebViewModel.openDeepLink`。起動前に渡されたURLは `pendingPath` に持ち、
  `startIfNeeded` が最初に開く（コールドスタートでも家計簿の入力が出る）。URLスキームは認証の戻り先と共通
- `NSExtension` は `GENERATE_INFOPLIST_FILE` では書けないため `ios/Info-Widget.plist` に置く（同期グループの外）
- 版番号（`MARKETING_VERSION`）は拡張もアプリと同じでなければならない。`sync-version.mjs` が全ターゲットを一括で書き換える
- 署名は初回のクラウド署名（`-allowProvisioningUpdates`）で拡張のApp IDも作られる想定。作られなければ
  Developerサイトの Identifiers に `com.gucchii.assetmanager.widget` を登録する
- ロック画面から開くときはFace IDでの解除が要る（iOSの仕様）。ホーム画面・ロック画面への追加は
  ロック画面を長押し → カスタマイズ → ウィジェットを追加 → 「明細入力」

同じ「取引を追加」ダイアログ（`components/ledger/entry-form-dialog.tsx`）の新規追加時には、下部タブと同じ
「レシートから読み込む」ボタンもある（管理者アカウントのみ。押すとダイアログを閉じてカメラ画面→`/receipts/<id>`）。

## ホーム画面ウィジェット「資産」（#1791）

ホームの資産カードの赤枠（純資産・総資産・負債・損益1日/7日/30日前比・割合の帯2本）を、ホーム画面に置ける小（systemSmall）・
中（systemMedium）のウィジェットにした。小は純資産・損益1日/7日前比・帯、中は赤枠の全内容と取得時刻。
マイナスは赤字、プラスの損益は緑。タップで `assetmanager://open?path=%2F`（アプリのホーム）。

- **データの渡し方**: ログインのCookieは WKWebView の中にしか無く、ウィジェット（別プロセス）は叩けない。
  そこでアプリが WebView 内で `fetch('/api/widget/asset-summary')` を実行し（`WidgetSync.swift`）、JSON のまま
  App Group `group.com.gucchii.assetmanager` の UserDefaults（キー `assetSummary`）へ保存して `reloadTimelines` する。
  ウィジェットは `AssetSummaryShared.load()` で読む。**更新はアプリを開いたとき**（画面の読み込み完了・前面復帰。前回の**成功**から5分以内は取り直さない）
- **取得中に画面が切り替わると `fetch` は中断される**（#1808）。ウィジェットのタップで前面へ戻ると、前面復帰の取得と
  ディープリンク（`/`）の読み込みが重なり、取得は `TypeError: Load failed` で落ちる。以前は「試行」から5分を数え、
  実行中に来た読み込み完了時の依頼も捨てていたため、ウィジェットからアプリを開くたびに取得が失敗し、ウィジェットは
  「アプリを開くと資産を表示します」のままだった。いまは間隔を成功から数え、実行中に来た依頼があれば失敗後に1回だけ取り直す。
  WebView内で実行する取得（`callAsyncJavaScript`）を足すときは、ページの切り替えで中断される前提で書く
- **シミュレーターでの確かめ方**（#1808）: Macで `ios/` を一時ディレクトリへ複製し、`AppConfig.baseURL` を
  `ssh -R` で転送したsubpcの開発サーバー（`http://localhost:<ポート>/`）へ、`Info-URLTypes.plist` に
  `NSAllowsArbitraryLoads` を足し、`startIfNeeded` で開発用ログインのCookie（`asset-manager-dev-auth`）を
  `httpCookieStore` へ入れてから読み込む。`CODE_SIGN_IDENTITY=-` でシミュレーター向けにビルドすれば App Group も使え、
  保存結果は `xcrun simctl get_app_container <端末> com.gucchii.assetmanager group.com.gucchii.assetmanager` 配下の
  `Library/Preferences/group.com.gucchii.assetmanager.plist` で見られる。`xcrun simctl openurl` は確認ダイアログを出し、
  閉じるまでアプリが前面（active）にならないので、前面復帰は `simctl launch` で他のアプリと行き来して作る
- **取れなかったとき**: 未ログイン・307・503・通信不達では保存済みの値を消さない。ウィジェットの「取得 12/06 14:20」は
  評価額の取得時刻で、24時間以上古いと橙色（Web版 `isStale` と同じ）
- **サーバー**: `lib/widget-asset-summary.ts` がホームと同じ入力（`homeBreakdownItems`：トップレベル＋中身の無い口座）から
  `computeAssetBreakdown`・`computePortfolioPerformanceFromHistory` で組み立てる。`DashboardContent` と同じ関数を使い、数がずれない
- キー名・保存先・APIパスは `ios/scripts/check-consistency.mjs` が照合する
- **App Group を足したので、初回のクラウド署名（`-allowProvisioningUpdates`）で本体・拡張の両方のApp IDにApp Groupが付く想定**。
  付かなければ Developer サイトの Identifiers で両方に App Group `group.com.gucchii.assetmanager` を登録する
- 確認: ホーム画面を長押し → ＋ → 「Asset Manager」→「資産」を追加。アプリを一度開いてログインしたあとホームへ戻ると値が出る
  （未取得のあいだは「アプリを開くと資産を表示します」）

## ログインの引き継ぎ

Morrow #441 と同じ「一度限りのコード + PKCE」だが、**アプリからのログインであることを `redirectTo` のクエリではなく
Cookie（`auth_native`）で運ぶ**点が違う。このリポジトリでは、クエリ付きの `redirectTo` が Supabase の Redirect URLs との
照合に失敗して Site URL へ落ちたことがあり、`next` も Cookie（`auth_next`）で運んでいる（`app/actions/auth.ts`）。
認証シートは `/auth/native/start` から `/auth/callback` までを同じブラウザコンテキストで進むので、Cookie は届く。
エフェメラルなシートなので、`auth_native` が Safari や WKWebView に残ることも無い。

- 発行: `/auth/callback` が `auth_native` を見つけたら、`linkAuthenticatedUser`（Web版と同じ）のあとにトークンを
  `lib/native-auth/cipher.ts` で暗号化して `NativeAuthHandoff` へ60秒だけ置き、コードだけを `assetmanager://auth-callback` へ返す
- 消費: WKWebView から `POST /auth/native/consume`。コードを先に使用済みにしてから verifier を照合する（不一致でもコードは燃える）
- 暗号鍵 `NATIVE_AUTH_HANDOFF_KEY` は専用のランダム値（1Password `apps/asset-manager/native-auth-handoff-key`）。
  未設定ならアプリからのログインだけが失敗し、Web・PWAのログインには影響しない

## 後続

- TestFlight 配布のCI（Morrow・IssueDeck の `ios-testflight.yml` / `ios-testflight-trigger.yml` / `ios-rebuild-notice.yml`）
- ネイティブのカメラ画面（実機でWeb版の撮影が使いにくい場合）
- 共有メニューからレシート画像・メールを渡す、プッシュ通知

## iPad対応（#1596）

アプリは iPhone / iPad の両方向けにビルドする（`TARGETED_DEVICE_FAMILY = "1,2"`）。iPhone専用だと、iPadでは
iPhone互換モード（幅約375ptの縦長ウィンドウ、左右が黒）になり、横向きでも全画面を使えない。iPad対応にすると
WKWebView が画面幅いっぱいで開き、Web版の `md` 以上（幅768px〜）の配置（サイドバー＋広い本文）がそのまま出る。
iPadは4方向すべてを許可し、iPhoneは従来どおり縦のみ。レイアウトはWeb側が正本で、`ios/` に iPad 用の画面は持たない。
