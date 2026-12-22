// ふるさと納税のサーバー間API（Issue #1877。AIDEのMCPから残り枠の確認・寄付の登録をするための口）。
//
// 認証・対象ユーザーは `/api/subscriptions` と同じ。判定・組み立ては依存を注入して書き、
// `app/api/furusato/**` のルートは本物の依存（DB・Supabase非依存の認証）を渡すだけにしてある。
// 税額の計算はここでは持たず、画面（`/furusato`）と同じ `getTaxYearData` → `computeQuota` の結果を整形して返す。
import type { CreateDonationData } from "@/lib/furusato/service"
import type { FurusatoSummary } from "@/lib/furusato/summary"
import { toDateInputValue, type FurusatoActionResult } from "@/lib/furusato/types"
import {
    CreateFurusatoDonationSchema,
    DonationSourceKeySchema,
    describeValidationError,
    parseDateInput,
    type CreateFurusatoDonation,
} from "@/lib/furusato/validators"
import { parseYearParam } from "@/lib/furusato/filters"
import type { Quota } from "@/lib/tax/quota"

export type ApiResult = { status: number; body: unknown }

type DonationRow = {
    id: string
    donatedAt: Date
    municipality: string
    amount: { toString(): string } | number
    returnItem: string | null
    category: string | null
    portalSite: string | null
    receiveFrom: Date | null
    receiveTo: Date | null
    oneStopStatus: string
    certificateStatus: string
    memo: string | null
}

export type FurusatoYearData = {
    quota: Quota
    /** 上限額の手動上書きがあるか */
    isLimitOverridden: boolean
    summary: FurusatoSummary
    /** 年末の確認で記録された、計算に入らない控除の表示名 */
    uncovered: string[]
    rows: DonationRow[]
}

export type FurusatoApiDeps = {
    isAuthorized: () => Promise<boolean>
    findUser: () => Promise<{ id: string } | null>
    loadYear: (userId: string, year: number) => Promise<FurusatoYearData>
    createDonation: (
        userId: string,
        input: CreateFurusatoDonation,
        sourceKey: string | null
    ) => Promise<FurusatoActionResult<CreateDonationData>>
    /** 登録した寄付を読み直す（応答の形を一覧の1件と揃えるため） */
    findDonation: (userId: string, id: string) => Promise<DonationRow | null>
    revalidate: () => void
    /** 明細ラボからの切替が終わっていなければ理由、終わっていれば null */
    closedMessage: () => string | null
    /** 東京時間の今年 */
    currentYear: () => number
}

const UNAUTHORIZED: ApiResult = { status: 401, body: { status: "error", reason: "Unauthorized" } }
const USER_NOT_FOUND: ApiResult = { status: 404, body: { status: "error", reason: "Sync user not found" } }

function badRequest(reason: string): ApiResult {
    return { status: 400, body: { status: "error", reason } }
}

export function toDonationJson(row: DonationRow) {
    return {
        id: row.id,
        donatedAt: toDateInputValue(row.donatedAt.toISOString()),
        municipality: row.municipality,
        amount: Math.round(Number(row.amount.toString())),
        returnItem: row.returnItem,
        category: row.category,
        portalSite: row.portalSite,
        receiveFrom: row.receiveFrom ? toDateInputValue(row.receiveFrom.toISOString()) : null,
        receiveTo: row.receiveTo ? toDateInputValue(row.receiveTo.toISOString()) : null,
        oneStopStatus: row.oneStopStatus,
        certificateStatus: row.certificateStatus,
        memo: row.memo,
    }
}

export function toQuotaJson(quota: Quota, isLimitOverridden: boolean, uncovered: string[]) {
    // 画面の `isUnavailable`（残り枠カード）と同じ条件。年収の根拠が無いと上限額が0円になり、
    // 寄付があると「超過」に見えてしまうため、金額は0で返して `available: false` で伝える
    const available = isLimitOverridden || quota.baseGrossIncome !== 0
    const amount = (value: number) => (available ? Math.round(value) : 0)
    return {
        available,
        limit: amount(quota.limit),
        donated: amount(quota.donated),
        remaining: amount(quota.remaining),
        excess: amount(quota.excess),
        // 計算できない年は上限0円として判定され、寄付があると "over" になるので、推定扱いにする
        status: available ? quota.status : "estimate",
        isWithholdingConfirmed: quota.isWithholdingConfirmed,
        isLimitOverridden,
        // 空でないときは、実際の上限額が limit より下がり得る
        uncovered,
    }
}

export function toSummaryJson(summary: FurusatoSummary) {
    return {
        total: Math.round(summary.total),
        adjustment: Math.round(summary.adjustment),
        effectiveTotal: Math.round(summary.effectiveTotal),
        donationCount: summary.donationCount,
        municipalityCount: summary.municipalityCount,
        oneStopPendingCount: summary.oneStopPendingCount,
        certificatePendingCount: summary.certificatePendingCount,
        overOneStopLimit: summary.overOneStopLimit,
        oneStopInvalidated: summary.oneStopInvalidated,
    }
}

export async function handleGetFurusato(yearParam: string | null, deps: FurusatoApiDeps): Promise<ApiResult> {
    if (!(await deps.isAuthorized())) return UNAUTHORIZED
    const user = await deps.findUser()
    if (!user) return USER_NOT_FOUND

    let year = deps.currentYear()
    if (yearParam !== null && yearParam !== "") {
        const parsed = parseYearParam(yearParam)
        if (parsed === null) return badRequest("year は4桁の西暦で指定してください")
        year = parsed
    }

    const closed = deps.closedMessage()
    if (closed) return { status: 503, body: { status: "error", reason: closed } }

    try {
        const data = await deps.loadYear(user.id, year)
        return {
            status: 200,
            body: {
                status: "ok",
                year,
                quota: toQuotaJson(data.quota, data.isLimitOverridden, data.uncovered),
                summary: toSummaryJson(data.summary),
                donations: data.rows.map(toDonationJson),
            },
        }
    } catch (error) {
        console.error("[furusato] 読み出しに失敗しました", error)
        return { status: 500, body: { status: "error", reason: "Failed to read furusato" } }
    }
}

export async function handleCreateDonation(readBody: () => Promise<unknown>, deps: FurusatoApiDeps): Promise<ApiResult> {
    if (!(await deps.isAuthorized())) return UNAUTHORIZED
    const user = await deps.findUser()
    if (!user) return USER_NOT_FOUND

    let body: unknown
    try {
        body = await readBody()
    } catch {
        return badRequest("入力が正しくありません")
    }

    // 画面の登録フォーム（サーバーアクション）と同じ検証。組み合わせの検証（checkDonationRules 相当）は
    // スキーマの superRefine に入っている
    const parsed = CreateFurusatoDonationSchema.safeParse(body)
    if (!parsed.success) return badRequest(describeValidationError(parsed.error))
    const key = DonationSourceKeySchema.safeParse(body)
    if (!key.success) return badRequest(describeValidationError(key.error))

    const closed = deps.closedMessage()
    if (closed) return { status: 503, body: { status: "error", reason: closed } }

    let saved: CreateDonationData
    try {
        const result = await deps.createDonation(user.id, parsed.data, key.data.sourceKey)
        if (!result.success) return badRequest(result.error)
        saved = result.data
    } catch (error) {
        console.error("[furusato] 寄付の登録に失敗しました", error)
        return { status: 500, body: { status: "error", reason: "寄付を登録できませんでした" } }
    }

    if (saved.result === "deleted") {
        return {
            status: 409,
            body: {
                status: "error",
                reason: "同じ sourceKey の寄付は削除済みのため登録していません。登録し直すなら画面（/furusato）から行うか、別の sourceKey で送ってください",
            },
        }
    }

    // ここから先は保存済み。失敗を返すと呼び出し側が未登録と判断して送り直すため、必ず成功を返す
    if (saved.result === "created") {
        try {
            deps.revalidate()
        } catch (error) {
            console.error("[furusato] 登録後の再検証に失敗しました", error)
        }
    }
    let row: DonationRow | null = null
    try {
        row = await deps.findDonation(user.id, saved.id)
    } catch (error) {
        console.error("[furusato] 登録した寄付の読み直しに失敗しました", error)
    }
    // 送り直し（unchanged）で読み直せないときも入力から組み立てる。画面で直した値とは違いうる
    return {
        status: saved.result === "created" ? 201 : 200,
        body: { status: "ok", result: saved.result, donation: toDonationJson(row ?? toSavedRow(saved.id, parsed.data)) },
    }
}

/** 読み直せないときの応答用。`createDonation` が保存する値を入力から組み立てる */
function toSavedRow(id: string, input: CreateFurusatoDonation): DonationRow {
    const date = (value: string | null | undefined) => (value ? parseDateInput(value) : null)
    return {
        id,
        donatedAt: parseDateInput(input.donatedAt)!,
        municipality: input.municipality,
        amount: input.amount,
        returnItem: input.returnItem ?? null,
        category: input.category ?? null,
        portalSite: input.portalSite ?? null,
        receiveFrom: date(input.receiveFrom),
        receiveTo: date(input.receiveTo),
        oneStopStatus: input.oneStopStatus ?? "notApplied",
        certificateStatus: input.certificateStatus ?? "notReceived",
        memo: input.memo ?? null,
    }
}
