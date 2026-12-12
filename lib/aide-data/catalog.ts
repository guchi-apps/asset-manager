/**
 * AIDE の汎用の読み取り道具（`list_data_sources`・`query_data`）へ出す情報の目録（Issue #1968）。
 *
 * 契約の正本は guchi-apps/aide の `docs/app-data-contract.md`。**外へ出す情報はここに書いた項目だけ**で、
 * 取得の応答は query.ts がこの項目に合わせて組み立てる（aide-data.test.ts がキーの一致を固定する）。
 * 出すのは集計だけ。取引の明細・レシート・Zaim連携の設定・運用の記録・メールやプロフィールは出さない。
 * どのテーブルを出す・出さないかは table-exposure.ts に宣言する。
 */

import { ACCOUNT_PURPOSES, ACCOUNT_PURPOSE_LABELS } from "@/lib/account-purpose"
import { FIXED_TAG_GROUPS } from "@/lib/fixed-tag-groups"

export type ParamType = "string" | "number" | "boolean" | "date"

export type CatalogParam = {
    name: string
    type: ParamType
    description: string
    enum?: readonly string[]
}

export type CatalogSource = {
    name: string
    description: string
    params: readonly CatalogParam[]
    fields: readonly { name: string; description: string }[]
}

const PURPOSE_NAMES = ACCOUNT_PURPOSES.map((p) => ACCOUNT_PURPOSE_LABELS[p])

/** 目標配分の集計軸のうち、アセットごとに分ける軸の名前。ほかの軸は固定の分類の名前（`FIXED_TAG_GROUPS`） */
export const ASSET_AXIS_NAME = "アセット"

/** 投資の成績で、投資資産全体を表す行の名前 */
export const OVERALL_ROW_NAME = "投資資産の全体"

const purposeParam: CatalogParam = { name: "purpose", type: "string", description: "用途で絞る", enum: PURPOSE_NAMES }

export const SOURCES = [
    {
        name: "investment_performance",
        description:
            "投資資産の評価額・損益と、損益の増減（直前の記録・7日前・30日前との差）。資産が増えたか減ったか、いくら得しているかを聞かれたときに使う。先頭が全体の行で、続いてアセットごと",
        params: [],
        fields: [
            { name: "name", description: `アセット名。全体の行は「${OVERALL_ROW_NAME}」` },
            { name: "asOf", description: "集計に使った最新の記録日（YYYY-MM-DD）" },
            { name: "valueJpy", description: "評価額（円）" },
            { name: "sharePercent", description: "投資資産全体に占める割合（%）。全体の行は null" },
            { name: "costJpy", description: "取得原価（円）。全体の行だけ" },
            { name: "profitJpy", description: "評価損益（円）。全体の行だけ。アセットごとは assets を使う" },
            { name: "profitRatePercent", description: "損益率（%）。全体の行だけ" },
            { name: "changeSincePreviousJpy", description: "直前の記録との損益の差（円）。比べる記録が無ければ null" },
            { name: "change7DaysJpy", description: "7日前との損益の差（円）。比べる記録が無ければ null" },
            { name: "change30DaysJpy", description: "30日前との損益の差（円）。比べる記録が無ければ null" },
        ],
    },
    {
        name: "assets",
        description:
            "アセット（銘柄・現金・負債などの資産の区分）ごとの現在の評価額・取得原価・損益と分類。特定の資産の残高を聞かれたときに使う。画面の並び順。親の行は子の合計を含むので、足し合わせるときは parentName が null の行だけを足す。負債の評価額はマイナス",
        params: [{ name: "name", type: "string", description: "アセット名の一部" }, purposeParam],
        fields: [
            { name: "name", description: "アセット名" },
            { name: "parentName", description: "親のアセット名。最上位は null" },
            { name: "purpose", description: "用途（投資・貯蓄・生活資金など）" },
            { name: "valueJpy", description: "最新の評価額（円）。記録が無ければ 0" },
            { name: "costJpy", description: "取得原価（円）。負債は null" },
            { name: "profitJpy", description: "評価損益（円）。負債は null" },
            { name: "profitRatePercent", description: "損益率（%）。負債と原価が0以下のものは null" },
            { name: "recordedOn", description: "評価額を記録した最新の日（YYYY-MM-DD）。記録が無ければ null" },
            { name: "assetClass", description: "資産クラス。未分類は null" },
            { name: "investmentAccount", description: "投資口座。未分類は null" },
            { name: "nisa", description: "NISAの分類。未分類は null" },
            { name: "dc", description: "企業型DCの分類。未分類は null" },
            { name: "hidden", description: "画面で非表示にしているアセットなら true" },
        ],
    },
    {
        name: "accounts",
        description:
            "家計簿の口座（銀行・現金・電子マネー・証券・カード・ポイント）ごとの現在の残高。口座にいくらあるかを聞かれたときに使う。画面の並び順で、ポイントの口座は最後",
        params: [purposeParam, { name: "name", type: "string", description: "口座名の一部" }],
        fields: [
            { name: "name", description: "口座名" },
            { name: "groupName", description: "口座のグループ名。未分類は null" },
            { name: "purpose", description: "用途。ポイントの口座は null" },
            { name: "amountJpy", description: "口座の金額（円）。投資の口座は中身の評価額。ポイントの口座は null" },
            { name: "points", description: "ポイント残高（pt）。ポイントの口座だけ" },
            { name: "valuationRecordedOn", description: "評価額で出している口座の記録日（YYYY-MM-DD）。ほかは null" },
        ],
    },
    {
        name: "recurring_deposits",
        description: "毎月の積立（NISA・確定拠出年金など）の設定と、直近の月に入金が確認できたか。積立の状況を聞かれたときに使う",
        params: [{ name: "enabled", type: "boolean", description: "true なら有効な設定だけ、false なら止めている設定だけ" }],
        fields: [
            { name: "asset", description: "積立先のアセット名" },
            { name: "monthlyAmountJpy", description: "毎月の積立額（円）" },
            { name: "expectedDay", description: "およその入金日（1〜31）" },
            { name: "enabled", description: "有効なら true" },
            { name: "latestMonth", description: "判定した直近の対象月（YYYY-MM）。まだ無ければ null" },
            { name: "latestStatus", description: "直近の対象月の結果（入金あり・入金なし・登録失敗）。まだ無ければ null" },
        ],
    },
    {
        name: "allocation_targets",
        description:
            "目標の資産配分と現在の配分の差（リバランス）。目標からどれだけずれているか、いくら買い増すかを聞かれたときに使う。軸ごとに並ぶので、axis で1つに絞るとよい",
        params: [
            {
                name: "axis",
                type: "string",
                description: "集計の軸",
                enum: [ASSET_AXIS_NAME, ...FIXED_TAG_GROUPS.map((g) => g.name)],
            },
        ],
        fields: [
            { name: "axis", description: "集計の軸" },
            { name: "name", description: "アセット名か分類の選択肢名" },
            { name: "valueJpy", description: "現在の評価額（円）" },
            { name: "currentPercent", description: "現在の構成比（%）" },
            { name: "targetPercent", description: "目標の構成比（%）。未設定は null" },
            { name: "driftPoint", description: "現在 − 目標（ポイント）。目標未設定は null" },
            { name: "diffJpy", description: "目標額 − 現在額（円）。プラスなら買い増し。目標未設定は null" },
            { name: "excluded", description: "リバランスの計算から外していれば true" },
            { name: "monthlyDepositJpy", description: "毎月の積立額（円）。積立が無ければ null" },
        ],
    },
    {
        name: "asset_history",
        description: "投資資産の月ごとの推移（その月の最後の記録）。以前と比べて資産がどう変わったかを聞かれたときに使う。新しい順",
        params: [
            { name: "from", type: "date", description: "この日以降（YYYY-MM-DD）" },
            { name: "to", type: "date", description: "この日以前（YYYY-MM-DD）" },
        ],
        fields: [
            { name: "date", description: "その月の最後の記録日（YYYY-MM-DD）" },
            { name: "valueJpy", description: "評価額（円）" },
            { name: "costJpy", description: "取得原価（円）。分からなければ null" },
            { name: "profitJpy", description: "評価損益（円）。分からなければ null" },
        ],
    },
    {
        name: "indices",
        description: "比較用に記録している指数（株価指数など）の直近の値と変化率。指数の動きを聞かれたときに使う。画面の並び順",
        params: [{ name: "name", type: "string", description: "指数名かシンボルの一部" }],
        fields: [
            { name: "name", description: "指数名" },
            { name: "symbol", description: "シンボル" },
            { name: "value", description: "直近の値。記録が無ければ null" },
            { name: "recordedOn", description: "直近の値の日付（YYYY-MM-DD）" },
            { name: "changeSincePreviousPercent", description: "直前の記録からの変化率（%）" },
            { name: "change30DaysPercent", description: "30日以上前の記録からの変化率（%）。無ければ null" },
        ],
    },
] as const satisfies readonly CatalogSource[]

export type SourceName = (typeof SOURCES)[number]["name"]

export const CATALOG = { version: 1 as const, sources: SOURCES }
