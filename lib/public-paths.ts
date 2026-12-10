const PUBLIC_PATH_PREFIXES = [
    "/auth/callback",
    // iOSアプリの認証シート（Cookie無し）とログイン前のWKWebViewから呼ばれる（Issue #1106）。
    "/auth/native/",
    "/auth/verify",
    "/auth/reset-password",
    "/auth/confirm-email-change",
    "/auth/confirm-password-change",
    "/terms",
    "/privacy",
    // AIDE が料金履歴を追加する動的 API。個別の Bearer 認証は route 側で行う。
    "/api/subscriptions/",
    // AIDE が給与明細を代理登録するAPI（Issue #791）。給与専用のBearer認証は route 側で行う。
    "/api/salaries/agent/",
    // AIDE がふるさと納税の寄付を登録するAPI（Issue #1877）。Bearer認証は route 側で行う。
    "/api/furusato/",
]

const PUBLIC_PATHS = new Set([
    "/login",
    // cron等から呼ぶ同期API。セッションではなく ZAIM_SYNC_SECRET のBearer認証で保護する。
    "/api/zaim/sync",
    // ChatGPT/AIDEから呼ぶ請求情報取込API。同じ自動実行用Bearer認証で保護する。
    "/api/receipts/import",
    // AIDEからサブスクの内容を読むAPI。同じ自動実行用Bearer認証で保護する（Issue #491）。
    "/api/subscriptions",
    // AIDEがカードの引き落とし予定を読み、メールの確定額で上書きするAPI。同じ自動実行用Bearer認証で保護する（Issue #1446）。
    "/api/card-withdrawals",
    // AIDEがふるさと納税の残り枠・寄付を読むAPI。同じ自動実行用Bearer認証で保護する（Issue #1877）。
    "/api/furusato",
    // ops-dashboardがAIの使用量を読むAPI。OPS_API_TOKENのBearer認証をroute側で行う（Issue #535）。
    "/api/ai-usage",
    // 稼働中のバージョンとコミットSHAだけを返す。deploy.yml のヘルスチェックが未ログインで
    // 127.0.0.1 から読み、今回のコミットが動いているかを照合する（Issue #754）。
    "/api/app-version",
    // Supabaseを使わない開発専用ログイン。route側でも本番無効化を検証する。
    "/api/dev/login",
    "/icon.svg",
    "/favicon.ico",
    "/manifest.json",
    "/robots.txt",
    "/sitemap.xml",
    "/sw.js",
])

/** サイドバー不要・セッション取得を省略してよいページ（表示速度優先） */
const SESSION_SKIP_PATHS = new Set(["/login"])

const SESSION_SKIP_PREFIXES = ["/auth/"]

export function isPublicPath(pathname: string): boolean {
    if (PUBLIC_PATHS.has(pathname)) return true
    if (pathname.match(/\.(svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|eot)$/)) return true
    return PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function shouldSkipServerSession(pathname: string): boolean {
    if (SESSION_SKIP_PATHS.has(pathname)) return true
    return SESSION_SKIP_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}
