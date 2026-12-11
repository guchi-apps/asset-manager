import { NextRequest, NextResponse } from "next/server"
import { createProxyClient } from "@/lib/supabase/proxy"
import { isPublicPath, isSalaryAgentPath } from "@/lib/public-paths"
import { isAuthUnreachable } from "@/lib/auth-errors"
import { decideAccess, isAccessUnavailable, toAccessSubject } from "@/lib/access/client"
import { isMeisaiCutoverComplete, isMeisaiGatedPath } from "@/lib/meisai-cutover"
import { DEV_AUTH_COOKIE_NAME, hasSupabaseAuthConfig, isDevAuthRequest } from "@/lib/dev-auth"

// 開発用Cookieの比較で標準の timingSafeEqual を使うため、Node.js runtimeで実行する。
export const runtime = "nodejs"

function attachPathHeader(response: NextResponse, pathname: string): NextResponse {
    response.headers.set("x-pathname", pathname)
    return response
}

// sessionResponseには、getUser()がセッションの更新に失敗したときのCookie削除が載っている。
// 載せ替えずにリダイレクトすると、無効なrefresh tokenのCookieがブラウザに残り続け、
// 以降のリクエストのたびにSupabaseへ更新を試みて400 refresh_token_not_foundを繰り返す（Issue #641）。
function redirectToLogin(request: NextRequest, sessionResponse?: NextResponse): NextResponse {
    // 公開にしていない給与APIのパス（形式の違うIDなど）は、公開範囲を広げずに404で返す
    if (isSalaryAgentPath(request.nextUrl.pathname)) {
        return NextResponse.json({ status: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } })
    }
    const loginUrl = new URL("/login", request.url)
    loginUrl.searchParams.set("callbackUrl", request.nextUrl.pathname + request.nextUrl.search)
    const response = NextResponse.redirect(loginUrl)
    sessionResponse?.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
    return response
}

function serviceUnavailable(): NextResponse {
    return new NextResponse(
        `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Asset Manager</title>
  </head>
  <body style="font-family: system-ui, sans-serif; display: grid; place-items: center; height: 100dvh; margin: 0; text-align: center;">
    <div>
      <p>ログイン状態を確認できませんでした。</p>
      <p>通信状況を確認して、もう一度お試しください。</p>
      <p><a href="">再読み込み</a></p>
    </div>
  </body>
</html>
`,
        {
            status: 503,
            headers: {
                "Retry-After": "5",
                "Cache-Control": "no-store",
                "Content-Type": "text/html; charset=utf-8",
            },
        }
    )
}

export default async function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl

    // 明細ラボからの切替（データ移行・旧アプリの読み取り専用化）が済むまで、移した画面・API・
    // それらへのサーバーアクション送信を閉じる（Issue #736）。認証より前に判定する。
    if (isMeisaiGatedPath(pathname) && !isMeisaiCutoverComplete()) {
        return new NextResponse("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } })
    }

    // 開発専用ログインではSupabaseクライアントを作らず、そのまま後段へ渡す。
    // isDevAuthRequestは本番環境では必ずfalseを返す。
    if (isDevAuthRequest(request.cookies.get(DEV_AUTH_COOKIE_NAME)?.value)) {
        return attachPathHeader(NextResponse.next({ request }), pathname)
    }

    // 開発用ログインAPIはSupabaseセッションを使わない。
    if (pathname === "/api/dev/login") {
        return attachPathHeader(NextResponse.next({ request }), pathname)
    }

    // Supabase設定が無い場合も公開ページへ到達できるようにし、保護ページはログインへ戻す。
    // 実値がある通常のOAuth開発では、従来どおりセッション更新とログイン済み判定を行う。
    if (!hasSupabaseAuthConfig()) {
        if (isPublicPath(pathname)) {
            return attachPathHeader(NextResponse.next({ request }), pathname)
        }
        return redirectToLogin(request)
    }

    const { supabase, getResponse } = createProxyClient(request)
    const {
        data: { user },
        error,
    } = await supabase.auth.getUser()

    if (isPublicPath(pathname)) {
        if ((pathname === "/login" || pathname === "/login/") && user) {
            return NextResponse.redirect(new URL("/", request.url))
        }
        return attachPathHeader(getResponse(), pathname)
    }

    if (!user) {
        // 通信不達・5xx・レート制限でgetUser()が失敗した場合もuser: nullになるため、
        // errorを見ずに判定すると「今は確認できない」を「未ログイン」と取り違えてしまう。
        // PWAは起動のたびにネットワークスタックがコールドスタートし、この状態に陥りやすい。
        if (isAuthUnreachable(error)) {
            return serviceUnavailable()
        }
        return redirectToLogin(request, getResponse())
    }

    // StatusHubの共通アクセス設定で取り消された利用者には、ログイン済みでも使わせない（Issue #1937）。
    // セッションを残すと/login⇄/の往復になるため、このアプリのセッションを破棄するルートへ送る。
    const access = await decideAccess(toAccessSubject(user))
    // StatusHubの一時障害（取得不能・stale切れ）では、ログイン済みの全員をログアウトさせず503で止める。
    // セッションを破棄するのは、許可なし・取り消しという明示的な拒否のときだけ。
    if (isAccessUnavailable(access)) {
        return serviceUnavailable()
    }
    if (!access.allowed) {
        const response = NextResponse.redirect(new URL("/auth/access-denied", request.url))
        getResponse().cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
        return response
    }

    return attachPathHeader(getResponse(), pathname)
}

export const config = {
    matcher: [
        "/((?!_next/static|_next/image|_next/webpack-hmr).*)",
    ],
}
