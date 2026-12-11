"use client"

import * as React from "react"
import { signInWithGoogleAction } from "@/app/actions/auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { useSearchParams } from "next/navigation"
import { AppBrandBackground, AppBrandMark, AppVersionFooter } from "@/components/app-brand"

// app/auth/callback/route.ts・app/auth/account-link/route.ts が error に付ける値
const LOGIN_ERROR_MESSAGES: Record<string, string> = {
    auth: "Googleログインに失敗しました。ブラウザのCookieを有効にして、もう一度お試しください。",
    unreachable: "ログインサービスに接続できませんでした。通信状況を確認して、もう一度お試しください。",
    // 利用が許可されていない（StatusHubの共通アクセス設定。#1937）場合と、本人確認が取れず付け替えなかった場合の案内。
    // iOSアプリもこの値へ戻すため（not_allowed）、理由ごとに分けず1つの文言にしている
    account_link:
        "このGoogleアカウントでは利用が許可されていません。利用するには管理者へご連絡ください。以前から利用している場合も、データは変更していません。",
    save_failed: "ログイン情報の保存に失敗しました。データは変更していません。時間をおいてもう一度お試しください。",
    dev_auth: "開発用ログインのシークレットが正しくありません。.env.local の値を確認してください。",
}

export default function LoginPage() {
    const [isLoading, setIsLoading] = React.useState(false)
    const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
    const searchParams = useSearchParams()

    React.useEffect(() => {
        const error = searchParams.get("error")

        setErrorMessage(error && Object.hasOwn(LOGIN_ERROR_MESSAGES, error) ? LOGIN_ERROR_MESSAGES[error] : null)
    }, [searchParams])

    const handleGoogleLogin = async () => {
        setIsLoading(true)
        setErrorMessage(null)
        // signInWithGoogleAction は成功時・失敗時いずれも内部でredirect()するため、
        // ここでtry/catchはしない（redirect()の内部例外を誤って捕捉してしまうため）
        await signInWithGoogleAction(searchParams.get("callbackUrl") ?? undefined)
    }

    return (
        <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-4">
            {/* 起動画面と同じ背景。切り替わっても背景とロゴの位置が動かない */}
            <AppBrandBackground />

            <Card className="relative z-10 w-full max-w-md overflow-hidden border-border/50 bg-card/70 shadow-2xl backdrop-blur-xl">
                <CardContent className="flex flex-col items-center gap-6 px-8 py-8">
                    <AppBrandMark />

                    {errorMessage && (
                        <div className="flex w-full items-start gap-2.5 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-left text-[12.5px] leading-relaxed text-destructive animate-in fade-in slide-in-from-top-2 duration-300">
                            <span className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-destructive text-[11px] font-bold text-destructive-foreground">!</span>
                            {errorMessage}
                        </div>
                    )}

                    <Button
                        variant="outline"
                        className="h-[46px] w-full border-border bg-background/45 shadow-sm transition-all duration-300 hover:border-primary/50 hover:bg-accent/50"
                        onClick={handleGoogleLogin}
                        disabled={isLoading}
                    >
                        {isLoading ? (
                            <>
                                <div className="h-[19px] w-[19px] animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" />
                                <span className="font-medium">Googleへ移動しています…</span>
                            </>
                        ) : (
                            <>
                                <svg className="h-[19px] w-[19px]" viewBox="0 0 24 24">
                                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                                </svg>
                                <span className="font-medium">Googleでログイン</span>
                            </>
                        )}
                    </Button>

                    {process.env.NODE_ENV === "development" && (
                        <form action="/api/dev/login" method="post" className="w-full border-t border-border/60 pt-6">
                            <label htmlFor="dev-login-secret" className="mb-2 block text-left text-xs text-muted-foreground">
                                開発用ログインシークレット
                            </label>
                            <Input
                                id="dev-login-secret"
                                name="secret"
                                type="password"
                                autoComplete="off"
                                required
                                className="mb-3 h-[42px] bg-background/45"
                            />
                            <Button type="submit" variant="secondary" className="h-[46px] w-full">
                                開発用ダミーユーザーでログイン
                            </Button>
                            <p className="mt-2 text-center text-xs text-muted-foreground">
                                .env.local の CI_LOGIN_BYPASS_SECRET を入力してください。Supabaseには接続しません。
                            </p>
                        </form>
                    )}
                </CardContent>
            </Card>

            <AppVersionFooter />
        </div>
    )
}
