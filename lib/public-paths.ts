// 接頭辞では外さない。配下にセッション前提のルートを足したときに、黙って認証の外へ出るため（Issue #1899）。
// 公開にするルートは1本ずつ、固定のパスは PUBLIC_PATHS、IDを含むパスは PUBLIC_PATH_PATTERNS に足す。
const PUBLIC_PATH_PATTERNS = [
    // AIDE が定期払いを編集し、料金履歴を追加するAPI。個別の Bearer 認証は route 側で行う。
    /^\/api\/subscriptions\/\d+(\/prices)?$/,
    // AIDE が給与明細を代理登録するAPI（Issue #791）の、登録結果と承認状態の読み取り。IDは cuid で、
    // 形式を絞らないと同じ階層に足した別のルートまで公開になる。給与専用のBearer認証は route 側で行う。
    /^\/api\/salaries\/agent\/c[a-z0-9]{24}$/,
    /^\/api\/salaries\/agent\/approvals\/c[a-z0-9]{24}$/,
]

const PUBLIC_PATHS = new Set([
    "/login",
    "/auth/callback",
    // iOSアプリの認証シート（Cookie無し）とログイン前のWKWebViewから呼ばれる（Issue #1106）。
    "/auth/native/start",
    "/auth/native/consume",
    // StatusHubで取り消された利用者のセッションを破棄して/loginへ戻す（Issue #1937）。
    "/auth/access-denied",
    // AIDE が給与明細を代理登録するAPI（Issue #791）。給与専用のBearer認証は route 側で行う。
    "/api/salaries/agent/preview",
    "/api/salaries/agent/commit",
    // AIDE がふるさと納税の寄付を登録するAPI（Issue #1877）。Bearer認証は route 側で行う。
    "/api/furusato/donations",
    // cron等から呼ぶ同期API。セッションではなく自動実行用のBearer認証（lib/automation-auth.ts）で保護する。
    "/api/zaim/sync",
    // ChatGPT/AIDEから呼ぶ請求情報取込API。同じ自動実行用Bearer認証で保護する。
    "/api/receipts/import",
    // AIDEからサブスクの内容を読むAPI。同じ自動実行用Bearer認証で保護する（Issue #491）。
    "/api/subscriptions",
    // AIDEがカードの引き落とし予定を読み、メールの確定額で上書きするAPI。同じ自動実行用Bearer認証で保護する（Issue #1446）。
    "/api/card-withdrawals",
    // AIDEがふるさと納税の残り枠・寄付を読むAPI。同じ自動実行用Bearer認証で保護する（Issue #1877）。
    "/api/furusato",
    // モローのチャットがAIDE経由で口座・投資・定期払い・カードの情報を読むAPI。同じ自動実行用Bearer認証で保護する（Issue #1960）。
    "/api/finance/accounts",
    "/api/finance/investments",
    "/api/finance/subscriptions/breakdown",
    "/api/finance/credit-cards",
    // AIDEの汎用の読み取り道具が中継する目録と取得の口（Issue #1968）。専用の共有トークンのBearer認証をroute側で行う。
    "/api/aide-data/catalog",
    "/api/aide-data/query",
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

/**
 * AIDE が呼ぶ給与APIの配下か。未ログインでもログイン画面へリダイレクトせず404を返す。
 * 呼び出し側はリダイレクトを追い、ログイン画面の200を成功と取り違えるため（Issue #1924）。
 */
export function isSalaryAgentPath(pathname: string): boolean {
    return pathname.startsWith("/api/salaries/agent/")
}

/** サイドバー不要・セッション取得を省略してよいページ（表示速度優先） */
const SESSION_SKIP_PATHS = new Set(["/login"])

const SESSION_SKIP_PREFIXES = ["/auth/"]

export function isPublicPath(pathname: string): boolean {
    if (PUBLIC_PATHS.has(pathname)) return true
    if (pathname.match(/\.(svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|eot)$/)) return true
    return PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
}

export function shouldSkipServerSession(pathname: string): boolean {
    if (SESSION_SKIP_PATHS.has(pathname)) return true
    return SESSION_SKIP_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}
