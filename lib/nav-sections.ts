/**
 * メインメニューと、その配下のページの対応表（Issue #692）。
 * 「家計簿」は家計簿中心への再設計（親 #814）の最初の段階で足した（Issue #815）。並びの全面的な見直しは #819。
 * 「給与」は明細ラボの給与・賞与を移管したときに足した（Issue #714）。ふるさと納税・年次税務は
 * いったん給与の共通タブとして足したが、Issue #993 で新メニュー「税金」へ移した。
 * 「レシート」はメニューから外し、家計簿の配下にした（Issue #912。明細の取引・確認待ちからレシート・メールを付けられるようになったため）。
 * `/receipts` のURLと画面はそのままで、家計簿を開いているものとして扱う。
 * 「資産」は投資資産を管理する画面として「投資資産」に改め、項目の整理を共通タブへ移した（Issue #914）。
 * サイドバーの選択状態・共通タブ・ページ見出しがここを参照する。
 */

export type MainMenuKey = "home" | "ledger" | "assets" | "creditCards" | "subscriptions" | "payroll" | "tax" | "analysis" | "dataFetch" | "integrations"

export interface SectionTab {
    title: string
    url: string
}

export const MAIN_MENU: { key: MainMenuKey; title: string; url: string }[] = [
    { key: "home", title: "ホーム", url: "/" },
    // 家計簿の操作を上に寄せる（Issue #819）
    { key: "ledger", title: "家計簿", url: "/ledger" },
    // レシート・メール・カード明細の照合・Zaimの確認をまとめた外部連携（Issue #1462）
    { key: "integrations", title: "外部連携", url: "/receipts" },
    { key: "assets", title: "投資資産", url: "/assets" },
    // 分析の初期表示は家計（Issue #821。それまでは資産の月次推移）。投資資産の下へ移した（Issue #1447）
    { key: "analysis", title: "分析", url: "/household" },
    // 支払いに使うカードの登録。家計簿の口座と紐付ける（Issue #1586）
    { key: "creditCards", title: "クレジットカード", url: "/credit-cards" },
    { key: "subscriptions", title: "定期払い", url: "/subscriptions" },
    { key: "payroll", title: "給与", url: "/salaries" },
    // データ連携は設定の配下から独立させた（Issue #997）
    { key: "dataFetch", title: "データ連携", url: "/data-fetch" },
    // ふるさと納税・税務確認を給与から切り出した（Issue #993）
    { key: "tax", title: "税金", url: "/furusato" },
]

/** 分析の共通タブ。先頭が初期表示 */
export const ANALYSIS_TABS: SectionTab[] = [
    { title: "家計", url: "/household" },
    { title: "リバランス", url: "/rebalance" },
    // 生涯の収入・支出と資産残高の試算（Issue #1758）
    { title: "ライフプラン", url: "/life-plan" },
]

/** 外部連携の切り替え（Issue #1462）。URLと画面は従来のまま、入口だけをまとめた。先頭が初期表示 */
export const INTEGRATION_TABS: SectionTab[] = [
    { title: "レシート・メール", url: "/receipts" },
    { title: "照合の確認", url: "/ledger/review" },
    { title: "Zaimの確認", url: "/ledger/zaim-review" },
]

/** 投資資産の共通タブ（Issue #914）。先頭が初期表示 */
export const ASSETS_TABS: SectionTab[] = [
    { title: "サマリー", url: "/assets" },
    { title: "推移・内訳", url: "/assets/analysis" },
    { title: "資産の設定", url: "/assets/settings" },
    { title: "分類の設定", url: "/assets/groups" },
]

/**
 * メニューの項目を長押ししたときに出す、配下の画面（Issue #1916）。どちらもサマリー以外のタブ。
 * 家計簿のタブは画面内の切り替えなので `?tab=` で指す（`parseLedgerTab`）。
 */
export const LONG_PRESS_MENUS: Partial<Record<MainMenuKey, SectionTab[]>> = {
    ledger: [
        { title: "口座", url: "/ledger?tab=accounts" },
        { title: "取引明細", url: "/ledger?tab=entries" },
        { title: "見直し", url: "/ledger?tab=categories" },
    ],
    assets: ASSETS_TABS.slice(1),
}

/** 給与の共通タブ（Issue #714・#715・#716。給与と賞与は #1182 で1つに統合）。先頭が初期表示 */
export const PAYROLL_TABS: SectionTab[] = [
    { title: "給与・賞与", url: "/salaries" },
    { title: "項目・料率", url: "/salaries/settings" },
    { title: "取込明細", url: "/salaries/agent" },
]

/** 税金の共通タブ（Issue #993。給与から移した）。先頭が初期表示 */
export const TAX_TABS: SectionTab[] = [
    { title: "ふるさと納税", url: "/furusato" },
    { title: "税務確認", url: "/tax" },
]

function matches(pathname: string, url: string): boolean {
    return pathname === url || pathname.startsWith(url + "/")
}

/** パスが属するメインメニュー。どれにも属さなければ null */
export function resolveMainMenu(pathname: string): MainMenuKey | null {
    // 資産の内訳の推移はホームの資産の欄から開く（#1708）
    if (pathname === "/" || pathname === "/asset-trend") return "home"
    // 外部連携の3画面は、`/ledger` の前方一致より先に判定する（後ろだと家計簿に含まれてしまう。Issue #1462）。
    // レシート・メールの詳細（`/receipts/<id>`）も外部連携の配下
    if (matches(pathname, "/receipts") || matches(pathname, "/ledger/review") || matches(pathname, "/ledger/zaim-review")) return "integrations"
    if (matches(pathname, "/ledger")) return "ledger"
    if (matches(pathname, "/assets")) return "assets"
    if (matches(pathname, "/credit-cards")) return "creditCards"
    if (matches(pathname, "/subscriptions")) return "subscriptions"
    // 賞与の一覧は給与に統合した（Issue #1182）ため「賞与」タブは無いが、賞与の登録・編集は給与の配下のまま
    if (PAYROLL_TABS.some((tab) => matches(pathname, tab.url)) || matches(pathname, "/bonuses")) return "payroll"
    if (TAX_TABS.some((tab) => matches(pathname, tab.url))) return "tax"
    if (ANALYSIS_TABS.some((tab) => matches(pathname, tab.url))) return "analysis"
    if (matches(pathname, "/data-fetch")) return "dataFetch"
    return null
}

/** 画面上部に共通タブを出す区分。出さないページは null */
export function resolveSectionTabs(pathname: string): SectionTab[] | null {
    const menu = resolveMainMenu(pathname)
    if (menu === "analysis") return ANALYSIS_TABS
    if (menu === "payroll") return PAYROLL_TABS
    if (menu === "tax") return TAX_TABS
    // 切り替えは3画面そのものだけに出す。`/receipts/<id>` は1件を見る画面なので出さない
    if (menu === "integrations") return INTEGRATION_TABS.some((tab) => tab.url === pathname) ? INTEGRATION_TABS : null
    // 各資産の詳細（`/assets/12`）は1件を見る画面なのでタブは出さない
    if (menu === "assets") return ASSETS_TABS.some((tab) => tab.url === pathname) ? ASSETS_TABS : null
    return null
}

/**
 * ヘッダー右上の歯車の行き先（Issue #1003）。設定メニューをなくし、設定は各ページの配下へ移した。
 * ホームのダッシュボード設定は、この歯車の設定モーダルで変更する。設定が無い区分は null（歯車を出さない）
 */
export function resolveSettingsHref(pathname: string): string | null {
    const menu = resolveMainMenu(pathname)
    if (menu === "home" || menu === "assets") return "/assets/settings"
    if (menu === "ledger" || menu === "integrations") return "/ledger/settings"
    if (menu === "payroll") return "/salaries/settings"
    return null
}

/**
 * タブの選択状態。`/salaries/settings` と `/salaries` の
 * 前方一致が重ならないよう長いURLを優先する
 */
export function resolveActiveTab(pathname: string, tabs: SectionTab[]): string | null {
    return (
        tabs
            .filter((tab) => matches(pathname, tab.url))
            .sort((a, b) => b.url.length - a.url.length)[0]?.url ?? null
    )
}
