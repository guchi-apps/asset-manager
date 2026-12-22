import assert from "node:assert/strict"
import { test } from "node:test"
import { ANALYSIS_TABS, ASSETS_TABS, INTEGRATION_TABS, LONG_PRESS_MENUS,PAYROLL_TABS, TAX_TABS, resolveActiveTab, resolveMainMenu, resolveSectionTabs, resolveSettingsHref } from "./nav-sections"

test("既存URLが対応する親メニューへ解決される", () => {
    const cases: [string, string | null][] = [
        ["/", "home"],
        // 資産の内訳の推移はホームの配下（Issue #1708）
        ["/asset-trend", "home"],
        ["/ledger", "ledger"],
        ["/assets", "assets"],
        ["/assets/12", "assets"],
        ["/assets/settings", "assets"],
        ["/assets/groups", "assets"],
        ["/assets/analysis", "assets"],
        // レシート・メール・照合・Zaimの確認は外部連携（Issue #1462。#912 では家計簿の配下だった）
        ["/receipts", "integrations"],
        ["/receipts/3", "integrations"],
        ["/ledger/review", "integrations"],
        ["/ledger/zaim-review", "integrations"],
        ["/credit-cards", "creditCards"],
        ["/subscriptions", "subscriptions"],
        ["/salaries", "payroll"],
        ["/salaries/new", "payroll"],
        ["/salaries/abc/edit", "payroll"],
        ["/salaries/settings", "payroll"],
        ["/bonuses", "payroll"],
        ["/bonuses/new", "payroll"],
        // ふるさと納税・税務確認は「税金」（Issue #993）
        ["/furusato", "tax"],
        ["/furusato/new", "tax"],
        ["/furusato/abc/edit", "tax"],
        ["/tax", "tax"],
        ["/household", "analysis"],
        // 資産の月次推移は分析のタブから外した（Issue #1613）
        ["/monthly", null],
        // 基準日比較・指数は削除した（Issue #1770）
        ["/base-date", null],
        ["/rebalance", "analysis"],
        ["/indices", null],
        // ライフプラン（Issue #1758）
        ["/life-plan", "analysis"],
        ["/ledger/settings", "ledger"],
        ["/settings", null],
        ["/data-fetch", "dataFetch"],
        ["/unknown", null],
    ]
    for (const [path, expected] of cases) assert.equal(resolveMainMenu(path), expected, path)
})

test("共通タブは分析・給与・設定・投資資産の配下に出る（設定一覧・資産の詳細は除く）", () => {
    assert.equal(resolveSectionTabs("/monthly"), null)
    assert.equal(resolveSectionTabs("/household"), ANALYSIS_TABS)
    assert.equal(resolveSectionTabs("/life-plan"), ANALYSIS_TABS)
    assert.ok(ANALYSIS_TABS.some((tab) => tab.url === "/life-plan"))
    assert.equal(resolveSectionTabs("/data-fetch"), null)
    assert.equal(resolveSectionTabs("/receipts"), INTEGRATION_TABS)
    assert.equal(resolveSectionTabs("/ledger/review"), INTEGRATION_TABS)
    assert.equal(resolveSectionTabs("/ledger/zaim-review"), INTEGRATION_TABS)
    assert.equal(resolveSectionTabs("/receipts/3"), null)
    assert.equal(resolveSectionTabs("/salaries"), PAYROLL_TABS)
    assert.equal(resolveSectionTabs("/bonuses/new"), PAYROLL_TABS)
    assert.equal(resolveSectionTabs("/furusato"), TAX_TABS)
    assert.equal(resolveSectionTabs("/tax"), TAX_TABS)
    assert.equal(resolveSectionTabs("/assets"), ASSETS_TABS)
    assert.equal(resolveSectionTabs("/assets/settings"), ASSETS_TABS)
    assert.equal(resolveSectionTabs("/assets/groups"), ASSETS_TABS)
    assert.equal(resolveSectionTabs("/assets/analysis"), ASSETS_TABS)
    assert.equal(resolveSectionTabs("/assets/12"), null)
})

test("選択中のタブを返す", () => {
    assert.equal(resolveActiveTab("/rebalance", ANALYSIS_TABS), "/rebalance")
    assert.equal(resolveActiveTab("/life-plan", ANALYSIS_TABS), "/life-plan")
    assert.equal(resolveActiveTab("/salaries/settings", PAYROLL_TABS), "/salaries/settings")
    assert.equal(resolveActiveTab("/salaries/agent/abc", PAYROLL_TABS), "/salaries/agent")
    assert.equal(resolveActiveTab("/salaries/agent/approvals/abc", PAYROLL_TABS), "/salaries/agent")
    assert.equal(resolveActiveTab("/salaries/abc/edit", PAYROLL_TABS), "/salaries")
    // 賞与の登録・編集はタブに無いため、選択中のタブは無い（Issue #1182）
    assert.equal(resolveActiveTab("/bonuses/new", PAYROLL_TABS), null)
    assert.equal(resolveActiveTab("/tax", TAX_TABS), "/tax")
    assert.equal(resolveActiveTab("/furusato/new", TAX_TABS), "/furusato")
    assert.equal(resolveActiveTab("/assets", ASSETS_TABS), "/assets")
    assert.equal(resolveActiveTab("/assets/settings", ASSETS_TABS), "/assets/settings")
})

test("歯車の行き先は設定を持つ区分だけに出る（Issue #1003）", () => {
    const cases: [string, string | null][] = [
        ["/", "/assets/settings"],
        ["/assets", "/assets/settings"],
        ["/assets/12", "/assets/settings"],
        ["/ledger", "/ledger/settings"],
        ["/receipts", "/ledger/settings"],
        ["/ledger/review", "/ledger/settings"],
        ["/salaries", "/salaries/settings"],
        ["/bonuses", "/salaries/settings"],
        ["/tax", null],
        ["/household", null],
        ["/subscriptions", null],
        ["/data-fetch", null],
    ]
    for (const [path, expected] of cases) assert.equal(resolveSettingsHref(path), expected, path)
})

test("長押しメニューは家計簿と投資資産のサマリー以外の画面を指す（Issue #1916）", () => {
    assert.deepEqual(Object.keys(LONG_PRESS_MENUS).sort(), ["assets", "ledger"])
    assert.deepEqual(
        LONG_PRESS_MENUS.ledger?.map((item) => [item.title, item.url]),
        [["口座", "/ledger?tab=accounts"], ["取引明細", "/ledger?tab=entries"], ["見直し", "/ledger?tab=categories"]]
    )
    assert.deepEqual(
        LONG_PRESS_MENUS.assets?.map((item) => [item.title, item.url]),
        [["推移・内訳", "/assets/analysis"], ["資産の設定", "/assets/settings"], ["分類の設定", "/assets/groups"]]
    )
})
