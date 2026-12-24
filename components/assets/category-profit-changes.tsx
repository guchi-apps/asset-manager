import Link from "next/link"
import type { CategoryProfitRow, ProfitChanges } from "@/lib/summary-from-history"

const formatter = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 })

const formatChange = (value: number | null) => {
    if (value == null) return "—"
    const rounded = Math.round(value)
    if (rounded === 0) return "±0"
    return `${rounded > 0 ? "+" : "−"}${formatter.format(Math.abs(rounded))}`
}

const changeClass = (value: number | null) =>
    value == null
        ? "font-normal text-muted-foreground"
        : value >= 0
          ? "text-green-600 dark:text-green-400"
          : "text-red-500"

/** 名前の列は残りの幅、数値の3列は固定幅にして、行をまたいで桁をそろえる */
const GRID = "grid grid-cols-[minmax(0,1fr)_4.75rem_4.75rem_4.75rem] md:grid-cols-[minmax(0,1fr)_8rem_8rem_8rem]"
const CELL = "px-1 text-right tabular-nums whitespace-nowrap"

function ChangeCells({ changes }: { changes: ProfitChanges }) {
    return (
        <>
            <span className={`${CELL} ${changeClass(changes.dailyChange)}`}>{formatChange(changes.dailyChange)}</span>
            <span className={`${CELL} ${changeClass(changes.weeklyChange)}`}>{formatChange(changes.weeklyChange)}</span>
            <span className={`${CELL} ${changeClass(changes.monthlyChange)}`}>{formatChange(changes.monthlyChange)}</span>
        </>
    )
}

/**
 * 資産別の損益増減（1日前比・7日前比・30日前比。#1879）。投資資産のサマリーで「損益額推移」を押したときに開く。
 * 行を足すと最下段の合計（＝損益額推移）に一致する（`buildCategoryProfitRows`）。
 */
export function CategoryProfitChanges({ id, rows, total }: { id?: string; rows: CategoryProfitRow[]; total: ProfitChanges }) {
    const rowClass = `${GRID} items-center border-b py-2 pl-3 pr-2 text-xs font-semibold md:py-2.5 md:pl-6 md:pr-5 md:text-base`

    return (
        <div id={id} className="border-t">
            <div className="flex items-baseline justify-between gap-2 px-3 pt-2.5 pb-1 md:px-6 md:pt-4">
                <span className="text-sm font-bold md:text-base">資産別の損益増減</span>
                <span className="text-[10px] text-muted-foreground md:text-xs"><span className="mr-2">単位：円</span>入出金を除く</span>
            </div>
            <div className={`${GRID} border-b py-1 pl-3 pr-2 text-[10px] text-muted-foreground md:pl-6 md:pr-5 md:text-xs`}>
                <span>資産</span>
                <span className="px-1 text-right">1日前比</span>
                <span className="px-1 text-right">7日前比</span>
                <span className="px-1 text-right">30日前比</span>
            </div>
            {rows.length === 0 ? (
                <p className="border-b px-3 py-3 text-xs text-muted-foreground md:px-6">表示できる資産がありません</p>
            ) : (
                rows.map((row) => {
                    const name = (
                        <span className="flex min-w-0 items-center gap-1.5 font-medium">
                            {row.color && (
                                <span
                                    className="size-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: row.color }}
                                    aria-hidden="true"
                                />
                            )}
                            <span className="truncate">{row.name}</span>
                        </span>
                    )
                    return row.id == null ? (
                        <div key="others" className={rowClass}>
                            {name}
                            <ChangeCells changes={row} />
                        </div>
                    ) : (
                        <Link key={row.id} href={`/assets/${row.id}`} className={`${rowClass} transition-colors hover:bg-muted/40`}>
                            {name}
                            <ChangeCells changes={row} />
                        </Link>
                    )
                })
            )}
            <div className={`${GRID} items-center bg-muted/50 py-2 pl-3 pr-2 text-xs font-bold md:py-2.5 md:pl-6 md:pr-5 md:text-base`}>
                <span>合計</span>
                <ChangeCells changes={total} />
            </div>
        </div>
    )
}
