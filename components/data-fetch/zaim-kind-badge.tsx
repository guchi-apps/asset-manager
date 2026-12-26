import { cn } from "@/lib/utils"
import { holdingAccountName } from "@/lib/data-fetch-unmatched"

/** Zaimから読む値の種類。残高は口座ごとの合計、銘柄は証券口座の中の1件ずつ */
export type ZaimKind = "balance" | "holding"

const KIND = {
    balance: { label: "残高", className: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
    holding: { label: "銘柄", className: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
}

/** Zaimの名称（`口座名` か `口座名/銘柄名`。複数指定は区切って並ぶ）に含まれる種類 */
export function zaimKindsOf(names: string): ZaimKind[] {
    const kinds = names
        .split(/[,、|]| \+ /)
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name): ZaimKind => (holdingAccountName(name) === null ? "balance" : "holding"))
    return [...new Set(kinds)]
}

export function ZaimKindBadge({ kind, className }: { kind: ZaimKind; className?: string }) {
    return (
        <span
            className={cn(
                "inline-block shrink-0 rounded border px-1 text-[10px] font-semibold leading-4",
                KIND[kind].className,
                className
            )}
        >
            {KIND[kind].label}
        </span>
    )
}

/** 名称に含まれる種類の印を並べる */
export function ZaimKindBadges({ names, className }: { names: string; className?: string }) {
    return zaimKindsOf(names).map((kind) => <ZaimKindBadge key={kind} kind={kind} className={className} />)
}
