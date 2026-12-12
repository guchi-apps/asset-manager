import { test } from "node:test"
import assert from "node:assert/strict"

import { isPublicPath, isSalaryAgentPath } from "./public-paths"
import { APP_VERSION, APP_VERSION_PATH, buildAppVersionBody } from "./app-version"

test("/api/app-version は未ログインで取れる公開経路", () => {
    assert.equal(APP_VERSION_PATH, "/api/app-version")
    assert.equal(isPublicPath(APP_VERSION_PATH), true)
})

test("公開経路に足したのは /api/app-version だけで、似たパスは保護されたまま", () => {
    assert.equal(isPublicPath("/api/app-version/extra"), false)
    assert.equal(isPublicPath("/api/app"), false)
    assert.equal(isPublicPath("/"), false)
})

test("給与明細の代理登録APIの実在するルートだけをセッション検証から外す", () => {
    const id = "cmf0a1b2c0000abcd1234efgh"
    assert.equal(isPublicPath("/api/salaries/agent/preview"), true)
    assert.equal(isPublicPath("/api/salaries/agent/commit"), true)
    assert.equal(isPublicPath(`/api/salaries/agent/${id}`), true)
    assert.equal(isPublicPath(`/api/salaries/agent/approvals/${id}`), true)
    assert.equal(isPublicPath("/api/salaries/import-pdf"), false)
    assert.equal(isPublicPath("/api/salaries/agent"), false)
    assert.equal(isPublicPath("/salaries/new"), false)
})

test("定期払いのサーバー間APIは、数値IDの編集と料金追加だけを公開する", () => {
    assert.equal(isPublicPath("/api/subscriptions"), true)
    assert.equal(isPublicPath("/api/subscriptions/12"), true)
    assert.equal(isPublicPath("/api/subscriptions/12/prices"), true)
})

test("金融情報の読み取りAPIは4本だけを公開し、兄弟・配下のパスは保護したまま（#1960）", () => {
    for (const path of [
        "/api/finance/accounts",
        "/api/finance/investments",
        "/api/finance/subscriptions/breakdown",
        "/api/finance/credit-cards",
    ]) {
        assert.equal(isPublicPath(path), true, path)
    }
    for (const path of [
        "/api/finance",
        "/api/finance/export",
        "/api/finance/accounts/1",
        "/api/finance/subscriptions",
        "/api/finance/credit-cards/1",
    ]) {
        assert.equal(isPublicPath(path), false, path)
    }
})

test("公開APIの配下の未知のパスは公開にならない", () => {
    const id = "cmf0a1b2c0000abcd1234efgh"
    for (const path of [
        "/api/subscriptions/export",
        "/api/subscriptions/12/export",
        "/api/subscriptions/12/prices/3",
        "/api/salaries/agent/export",
        `/api/salaries/agent/${id}/export`,
        "/api/salaries/agent/approvals",
        `/api/salaries/agent/approvals/${id}/export`,
        "/api/salaries/agent/preview/export",
        "/api/furusato/export",
        "/api/furusato/donations/12",
        "/auth/native/export",
        "/auth/callback/export",
        "/auth/account-link",
        // 規約・プライバシーポリシーのページは削除した（Issue #1895）
        "/terms",
        "/privacy",
    ]) {
        assert.equal(isPublicPath(path), false, path)
    }
})

test("形式の違うIDの給与APIは公開にせず、リダイレクトしない対象にする", () => {
    for (const path of ["/api/salaries/agent/12", "/api/salaries/agent/approvals/abc"]) {
        assert.equal(isPublicPath(path), false, path)
        assert.equal(isSalaryAgentPath(path), true, path)
    }
    assert.equal(isSalaryAgentPath("/api/salaries/import-pdf"), false)
    assert.equal(isSalaryAgentPath("/salaries/new"), false)
})

test("APP_COMMIT_SHA があれば sha として返す", () => {
    assert.deepEqual(buildAppVersionBody({ APP_COMMIT_SHA: "abc123" }), { version: APP_VERSION, sha: "abc123" })
})

test("APP_COMMIT_SHA が未設定・空なら sha は null", () => {
    assert.deepEqual(buildAppVersionBody({}), { version: APP_VERSION, sha: null })
    assert.deepEqual(buildAppVersionBody({ APP_COMMIT_SHA: "" }), { version: APP_VERSION, sha: null })
    assert.deepEqual(buildAppVersionBody({ APP_COMMIT_SHA: "  " }), { version: APP_VERSION, sha: null })
})

test("version は package.json の値", () => {
    assert.match(APP_VERSION, /^\d+\.\d+\.\d+/)
})

test("ログインと、iOSアプリのログイン引き継ぎは未ログインで呼べる", () => {
    for (const path of ["/auth/callback", "/auth/native/start", "/auth/native/consume"]) {
        assert.equal(isPublicPath(path), true, path)
    }
    assert.equal(isPublicPath("/auth/nativex"), false)
})

test("ふるさと納税のサーバー間API（/api/furusato と寄付の登録）だけをセッション検証から外す", () => {
    assert.equal(isPublicPath("/api/furusato"), true)
    assert.equal(isPublicPath("/api/furusato/donations"), true)
    assert.equal(isPublicPath("/furusato"), false)
    assert.equal(isPublicPath("/api/furusatox"), false)
})

test("AIDEの目録と取得の口は2本だけを公開する（#1968）", () => {
    assert.equal(isPublicPath("/api/aide-data/catalog"), true)
    assert.equal(isPublicPath("/api/aide-data/query"), true)
    for (const path of ["/api/aide-data", "/api/aide-data/export", "/api/aide-data/query/1"]) {
        assert.equal(isPublicPath(path), false, path)
    }
})
