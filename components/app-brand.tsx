import Image from "next/image"
import { cn } from "@/lib/utils"

/** アイコン・アプリ名・説明文。起動画面とログイン画面で見た目をそろえるための共通部品。 */
export function AppBrandMark({ className }: { className?: string }) {
    return (
        <div className={cn("flex flex-col items-center gap-4", className)}>
            {/* アプリアイコン（public/icon.svg）をそのまま出す。ホーム画面・サイドバーと同じ絵になる */}
            <Image
                src="/icon.svg"
                alt=""
                width={76}
                height={76}
                priority
                className="h-[76px] w-[76px] rounded-[19px]"
            />
            <div className="flex flex-col items-center gap-1.5">
                <span className="text-xl font-semibold leading-none tracking-tight">
                    Asset Manager
                </span>
                <span className="text-[13px] text-muted-foreground">
                    資産の推移と構成を管理する
                </span>
            </div>
        </div>
    )
}

/** 画面下端に置くバージョン表記。起動画面とログイン画面で共通。 */
export function AppVersionFooter() {
    const version = process.env.NEXT_PUBLIC_APP_VERSION

    if (!version) return null

    return (
        <div className="absolute inset-x-0 bottom-6 text-center text-[11px] tracking-wider text-muted-foreground opacity-75">
            v{version}
        </div>
    )
}
