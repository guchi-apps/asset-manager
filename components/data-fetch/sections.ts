/** データ連携の別画面（`/data-fetch/<キー>`）と、以前の `?open=` の行き先（#2171） */
export const DATA_FETCH_SECTIONS = {
    accounts: "口座の対応",
    categories: "カテゴリの対応",
    valuations: "投資資産の取得元",
    sync: "明細の取り込み",
    recurring: "積立",
    runs: "取り込みの明細",
    history: "実行履歴",
    csv: "CSVから過去分を移行",
    export: "CSVの書き出し",
    guide: "こんなときは",
} as const

export type DataFetchSection = keyof typeof DATA_FETCH_SECTIONS

export const LEGACY_OPEN_SECTIONS: Record<string, DataFetchSection> = {
    "zaim-mapping": "accounts",
    "zaim-category-mapping": "categories",
    "zaim-sync": "sync",
    "zaim-csv": "csv",
    "zaim-run": "runs",
    "mf-run": "runs",
    "zaim-guide": "guide",
    recurring: "recurring",
    history: "history",
}
