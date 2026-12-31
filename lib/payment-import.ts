import { prisma } from "@/lib/prisma"
import { findClassificationRule, type ClassificationRule } from "@/lib/receipt-classify"
import { appendUsageToName, normalizeProductName } from "@/lib/receipt-normalize"
import { registerImportedReceipt } from "@/lib/ledger-receipt-service"
import { confirmReceipt, currentClassificationRules, parsePurchasedAt } from "@/lib/receipt-service"
import { loadReceiptCategoryContext } from "@/lib/receipt-category-service"
import type { CategoryNames } from "@/lib/receipt-category-choices"
import { getJpyRate, type JpyRate } from "@/lib/exchange-rate"
import { convertToYen, describeConversion, needsYenConversion } from "@/lib/foreign-amount"
import { judgeAgainstOrders, loadImportedOrders, ORDER_NEAR_AMOUNT_REASON } from "@/lib/order-mail/records"
import { getCalendarDayKey } from "@/lib/valuation-day"

/**
 * 取り込み元。"gmail" はChatGPT/AIDE経由、"car-care" はcar-careの給油記録（Issue #373）。
 * 汎用の外部アプリを増やすときはここへ追加する。
 */
export const PAYMENT_IMPORT_SOURCES = ["gmail", "car-care"] as const
export type PaymentImportSource = (typeof PAYMENT_IMPORT_SOURCES)[number]

export interface PaymentImportItem {
    name: string
    /** 値引き後の支払額（円の正の整数）。 */
    amount: number
    quantity?: number
}

export interface PaymentImportInput {
    source: PaymentImportSource
    /**
     * 二重取り込み防止キー。"gmail" は公開APIの互換のため引き続き `gmailMessageId` の値を
     * ここへ正規化して入れる。それ以外のsourceは送信元が渡した `externalId` をそのまま使う。
     */
    externalId: string
    /**
     * 1通のメールに支払明細が複数あるときの明細の区別（Issue #2178）。形だけ検証し、中身は解釈しない。
     * 省略・null は空文字（明細を区別しない取り込み）になる。
     */
    lineKey?: string | null
    threadId?: string | null
    /**
     * 購入日時。`YYYY-MM-DD`、または時刻まで分かっているなら `YYYY-MM-DDTHH:mm[:ss]`（Issue #323）。
     * タイムゾーンを付けなければJSTとして解釈し、日付だけのときは 00:00 になる。
     */
    date: string
    /** 合計（円）。`items` があれば省略でき、そのときは品目の合計になる。`review: true` なら読み取れなくてもよい（画面で直す）。 */
    amount: number | null
    /** 店・サービス名。`review: true` なら読み取れなくてもよい。 */
    place: string | null
    /** `items` があるときは省略でき、そのときは先頭の品目の名前になる。 */
    name: string
    /**
     * 品目ごとの明細（Issue #1216）。渡すと品目ごとに `ReceiptItem` を作り、品目ごとに分類履歴で分類する。
     * `amount` は値引き後の支払額（円の正の整数）。合計が `amount` と合わないときは断らず確認待ちにする。
     */
    items?: PaymentImportItem[] | null
    /**
     * 確認待ちで止める（Issue #1216）。分類・信頼度によらず `REVIEW_REQUIRED` で作り、確定も家計簿への登録もしない。
     * 品目・カテゴリ・メモをレシート編集画面（`/receipts/<receiptId>`）で人が直す前提の取り込みに使う。
     */
    review?: boolean | null
    /**
     * 電気・ガスなどの使用量（Issue #307）。`258kWh`・`21.4m3` のように数値と単位で渡す。
     * 品名の末尾へ足して登録するだけで、金額の計算には使わない。
     */
    usage?: string | null
    paymentMethod?: string | null
    accountHint?: string | null
    rawSubject?: string | null
    rawSender?: string | null
    confidence?: number | null
    sourceMetadata?: unknown
    /**
     * 金額が正確でない可能性がある（Issue #483）。為替換算した・請求額が確定前の見込み、など。
     * `originalCurrency` が JPY 以外なら、省いても概算として扱う（`isApproximateAmount`）。
     */
    amountApproximate?: boolean | null
    /** 金額が不確かな理由。例: 「USD 9.99 を 1ドル=150.2円で換算」。 */
    amountNote?: string | null
    /** 外貨建ての元の金額（例: 9.99）。 */
    originalAmount?: number | null
    /** 元の金額の通貨（ISO 4217 の3文字。例: USD）。 */
    originalCurrency?: string | null
}

export type PaymentImportStatus = "imported" | "pendingReview" | "duplicate" | "ignored" | "error"

export interface PaymentImportResult {
    status: PaymentImportStatus
    receiptId?: number
    /** Zaimへの登録は廃止した（Issue #823）。互換のため残し、常に null を返す。 */
    zaimMoneyId?: number | null
    /** 登録した（付けた）家計簿の取引（Issue #823）。 */
    ledgerEntryId?: number
    reason?: string
}

export interface PaymentImportDecision {
    /** `confirmed` は確定までして、家計簿へは登録しない（概算の金額。Issue #483）。 */
    status: "imported" | "confirmed" | "pendingReview" | "ignored"
    reason?: string
    /** 家計簿のカテゴリ（Issue #843。以前はZaimのカテゴリ/内訳のid）。 */
    ledgerCategoryId: number | null
    categoryName: string | null
    genreName: string | null
}

const LINE_KEY_PATTERN = /^[A-Za-z0-9:._-]{1,64}$/

/** `items` の件数の上限。レシート1枚の明細として現実的な範囲に収める。 */
const MAX_ITEMS = 100

/** 品目の合計が `amount` と合わないとき、確認待ちに倒す理由。 */
export const ITEMS_TOTAL_MISMATCH_REASON = "品目の合計が合計金額と合わないため確認が必要です"

/** `review: true` で取り込んだときの理由。 */
export const REVIEW_REQUESTED_REASON = "確認待ちで取り込みました（レシート編集画面で品目・カテゴリを直してください）"

/** 品目の金額の合計。 */
export function sumItemAmounts(items: readonly PaymentImportItem[]): number {
    return items.reduce((sum, item) => sum + item.amount, 0)
}

/** 金額が不確かな理由の上限。DBの列（VarChar(191)）に収まる長さにする。 */
const MAX_AMOUNT_NOTE_LENGTH = 191

/**
 * 金額を概算として扱うか（Issue #483）。明示の指定があればそれに従い、無ければ外貨建てかどうかで決める。
 * 外貨を円へ換算した金額は、カード会社の換算レート・手数料でZaimの連携明細と必ずしも一致しない。
 */
export function isApproximateAmount(
    input: Pick<PaymentImportInput, "amountApproximate" | "originalCurrency">
): boolean {
    if (typeof input.amountApproximate === "boolean") return input.amountApproximate
    return !!input.originalCurrency && input.originalCurrency !== "JPY"
}

/** 理由が送られてこなかったときの既定の文言。外貨建てなら元の金額を出す。 */
export function describeAmountNote(
    input: Pick<PaymentImportInput, "amountNote" | "originalAmount" | "originalCurrency">
): string | null {
    if (input.amountNote) return input.amountNote
    if (input.originalCurrency && input.originalCurrency !== "JPY") {
        const amount = input.originalAmount !== null && input.originalAmount !== undefined ? " " + input.originalAmount : ""
        return input.originalCurrency + amount + " を円に換算した金額"
    }
    return null
}

/**
 * 外貨建てで円の金額が無い取り込みに、換算した円の金額と注記を補う（Issue #1415）。
 * 換算の対象でない（`needsYenConversion` が偽）か、レートが取れなかったときは入力をそのまま返す。
 */
export function applyYenConversion(input: PaymentImportInput, rate: JpyRate | null): PaymentImportInput {
    if (!rate || !needsYenConversion(input)) return input
    const originalAmount = input.originalAmount as number
    const amount = convertToYen(originalAmount, rate.rate)
    if (amount <= 0) return input
    return {
        ...input,
        amount,
        amountNote: describeConversion(input.originalCurrency as string, originalAmount, rate),
    }
}

/** 換算に使うレートの日付。購入日（JST）の日付にする。 */
function conversionDate(input: PaymentImportInput): string | undefined {
    const date = parsePurchasedAt(input.date)
    return date ? getCalendarDayKey(date) : undefined
}

/** 概算の取り込みを自動登録しない理由。確認待ちではなく確定済みで止める。 */
export const APPROXIMATE_AMOUNT_REASON = "金額が概算のため、カード明細と突き合わせてから家計簿へ登録します"

/** 使用量の上限。品名の末尾に付ける短い文字列なので、長い入力は取り違えとして弾く。 */
const MAX_USAGE_LENGTH = 32

/**
 * 時刻付きも受け付ける（Issue #323）。判定は写真レシート・画面編集と同じ `parsePurchasedAt` に寄せて、
 * 経路ごとに受け付ける書式が食い違わないようにする。
 */
function isValidDate(value: string): boolean {
    return parsePurchasedAt(value) !== null
}

export function validatePaymentImportInput(input: unknown): PaymentImportInput {
    if (!input || typeof input !== "object") throw new Error("入力はJSONオブジェクトで指定してください")
    const value = input as Record<string, unknown>
    if (!PAYMENT_IMPORT_SOURCES.includes(value.source as PaymentImportSource)) {
        throw new Error("source は " + PAYMENT_IMPORT_SOURCES.join(" / ") + " のみ指定できます")
    }
    const source = value.source as PaymentImportSource
    // gmailは既存の公開API契約（gmailMessageId）を維持し、それ以外は externalId を受け付ける
    const externalIdField = source === "gmail" ? "gmailMessageId" : "externalId"
    if (value.review !== undefined && value.review !== null && typeof value.review !== "boolean") {
        throw new Error("review は true / false で指定してください")
    }
    const review = value.review === true
    if (value.lineKey !== undefined && value.lineKey !== null) {
        if (typeof value.lineKey !== "string" || !LINE_KEY_PATTERN.test(value.lineKey)) {
            throw new Error("lineKey は半角英数字と : . _ - の64文字以内で指定してください")
        }
    }

    let items: PaymentImportItem[] | null = null
    if (value.items !== undefined && value.items !== null) {
        if (!Array.isArray(value.items) || value.items.length === 0 || value.items.length > MAX_ITEMS) {
            throw new Error("items は1〜" + MAX_ITEMS + "件の配列で指定してください")
        }
        items = value.items.map((raw: unknown, index: number): PaymentImportItem => {
            const label = "items[" + index + "]"
            if (!raw || typeof raw !== "object") throw new Error(label + " はオブジェクトで指定してください")
            const row = raw as Record<string, unknown>
            if (typeof row.name !== "string" || !row.name.trim()) throw new Error(label + ".name は必須です")
            if (typeof row.amount !== "number" || !Number.isInteger(row.amount) || row.amount <= 0) {
                throw new Error(label + ".amount は正の整数（円）で指定してください")
            }
            if (row.quantity !== undefined && row.quantity !== null) {
                if (typeof row.quantity !== "number" || !Number.isFinite(row.quantity) || row.quantity <= 0) {
                    throw new Error(label + ".quantity は正の数で指定してください")
                }
            }
            return {
                name: row.name.trim(),
                amount: row.amount,
                ...(typeof row.quantity === "number" ? { quantity: row.quantity } : {}),
            }
        })
    }

    // items があれば name を、review なら place・amount（読み取れないまま画面で直す）を省ける
    const requiredStrings: string[] = [externalIdField, "date"]
    if (!review) requiredStrings.push("place")
    if (!items) requiredStrings.push("name")
    for (const field of requiredStrings) {
        if (typeof value[field] !== "string" || !(value[field] as string).trim()) {
            throw new Error(field + " は必須です")
        }
    }
    if (!isValidDate(value.date as string)) {
        throw new Error("date は JST の YYYY-MM-DD または YYYY-MM-DDTHH:mm で指定してください")
    }
    if (value.amount !== undefined && value.amount !== null) {
        if (typeof value.amount !== "number" || !Number.isInteger(value.amount) || value.amount <= 0) {
            throw new Error("amount は正の整数（円）で指定してください")
        }
    } else if (!review && !items) {
        throw new Error("amount は必須です")
    }
    const place = typeof value.place === "string" ? value.place.trim() || null : null
    const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : (items?.[0]?.name ?? place ?? "")
    if (!name) throw new Error("name または items は必須です")
    if (value.usage !== undefined && value.usage !== null) {
        if (typeof value.usage !== "string") throw new Error("usage は文字列で指定してください")
        if (value.usage.trim().length > MAX_USAGE_LENGTH) {
            throw new Error("usage は " + MAX_USAGE_LENGTH + "文字以内で指定してください")
        }
    }
    if (value.amountApproximate !== undefined && value.amountApproximate !== null && typeof value.amountApproximate !== "boolean") {
        throw new Error("amountApproximate は true / false で指定してください")
    }
    if (value.amountNote !== undefined && value.amountNote !== null) {
        if (typeof value.amountNote !== "string") throw new Error("amountNote は文字列で指定してください")
        if (value.amountNote.trim().length > MAX_AMOUNT_NOTE_LENGTH) {
            throw new Error("amountNote は " + MAX_AMOUNT_NOTE_LENGTH + "文字以内で指定してください")
        }
    }
    if (value.originalAmount !== undefined && value.originalAmount !== null) {
        if (typeof value.originalAmount !== "number" || !Number.isFinite(value.originalAmount) || value.originalAmount <= 0) {
            throw new Error("originalAmount は正の数で指定してください")
        }
    }
    if (value.originalCurrency !== undefined && value.originalCurrency !== null) {
        if (typeof value.originalCurrency !== "string" || !/^[A-Za-z]{3}$/.test(value.originalCurrency.trim())) {
            throw new Error("originalCurrency は USD のような3文字の通貨コードで指定してください")
        }
    }
    if (value.sourceMetadata !== undefined) {
        try {
            JSON.stringify(value.sourceMetadata)
        } catch {
            throw new Error("sourceMetadata はJSON化できる値で指定してください")
        }
    }
    return {
        source,
        externalId: (value[externalIdField] as string).trim(),
        lineKey: typeof value.lineKey === "string" ? value.lineKey : "",
        threadId: typeof value.threadId === "string" ? value.threadId.trim() || null : null,
        date: (value.date as string).trim(),
        amount: typeof value.amount === "number" ? value.amount : items ? sumItemAmounts(items) : null,
        place,
        name,
        items,
        review,
        usage: typeof value.usage === "string" ? value.usage.trim() || null : null,
        paymentMethod: typeof value.paymentMethod === "string" ? value.paymentMethod.trim() || null : null,
        accountHint: typeof value.accountHint === "string" ? value.accountHint.trim() || null : null,
        rawSubject: typeof value.rawSubject === "string" ? value.rawSubject.trim() || null : null,
        rawSender: typeof value.rawSender === "string" ? value.rawSender.trim() || null : null,
        confidence: typeof value.confidence === "number" ? value.confidence : null,
        sourceMetadata: value.sourceMetadata,
        amountApproximate: typeof value.amountApproximate === "boolean" ? value.amountApproximate : null,
        amountNote: typeof value.amountNote === "string" ? value.amountNote.trim() || null : null,
        originalAmount: typeof value.originalAmount === "number" ? value.originalAmount : null,
        originalCurrency: typeof value.originalCurrency === "string" ? value.originalCurrency.trim().toUpperCase() : null,
    }
}

/**
 * 自動反映してよいかを決める。
 *
 * 家計簿の口座は決めない（Issue #859）。メールの支払方法（`accountHint`・`paymentMethod`）やcar-careの支払方法が来ても
 * 使わず、「口座未定の反映待ち」として登録し、届いたカード明細と人が突き合わせて口座を決める。
 * 同じカード会社のカードを2枚持っていると支払方法の名前では見分けられず、取り違えるより確かめる方が確かなため。
 */
export function decidePaymentImport(
    input: Pick<PaymentImportInput, "amount" | "date" | "place" | "name" | "confidence"> & { review?: boolean | null },
    rule: ClassificationRule | null,
    /** 金額が概算か（Issue #483）。概算なら自動登録せず、確定済みで止める。 */
    approximate = false,
    /** 品目の合計が合計金額と合わない（Issue #1216）。確認待ちに倒す。 */
    itemsMismatch = false
): PaymentImportDecision {
    // 確認待ちの指定は、分類・信頼度・金額の有無によらず最優先で止める（Issue #1216）
    if (input.review) {
        const usableForReview = rule && rule.ledgerCategoryId !== null ? rule : null
        return {
            status: "pendingReview",
            reason: itemsMismatch ? ITEMS_TOTAL_MISMATCH_REASON : REVIEW_REQUESTED_REASON,
            ledgerCategoryId: usableForReview?.ledgerCategoryId ?? null,
            categoryName: usableForReview?.categoryName ?? null,
            genreName: usableForReview?.genreName || null,
        }
    }
    if (!input.amount || !input.date || !input.name.trim()) {
        return { status: "ignored", reason: "金額・日付・サービス名が不足しています", ledgerCategoryId: null, categoryName: null, genreName: null }
    }
    // 家計簿のカテゴリへ移せなかった旧い規則（ledgerCategoryId が null）は、規則が無いのと同じに扱う（Issue #843）
    const usable = rule && rule.ledgerCategoryId !== null ? rule : null
    const classified = {
        ledgerCategoryId: usable?.ledgerCategoryId ?? null,
        categoryName: usable?.categoryName ?? null,
        // 中分類を持たない大分類の規則は空文字で持っている
        genreName: usable?.genreName || null,
    }
    if (itemsMismatch) {
        return { status: "pendingReview", reason: ITEMS_TOTAL_MISMATCH_REASON, ...classified }
    }
    if (!usable || (input.confidence !== null && (input.confidence ?? 0) < 0.8)) {
        return {
            status: "pendingReview",
            reason: !usable ? "分類履歴に一致するカテゴリがありません" : "入力の信頼度が低いため確認が必要です",
            ...classified,
        }
    }
    if (approximate) {
        // 誤った金額で登録すると、カード明細と金額が合わず突き合わせられない。
        // カテゴリは決まっているので確定まではしてよく、カード明細を見てから家計簿へ登録する。
        return { status: "confirmed", reason: APPROXIMATE_AMOUNT_REASON, ...classified }
    }
    return { status: "imported", ...classified }
}

/** car-careの給油記録に決め打ちで付ける、家計簿のカテゴリ名（Issue #1542）。 */
export const FUEL_CATEGORY_NAME = "ガソリン"

/**
 * 給油記録は必ずガソリンなので、分類履歴が無くても家計簿の「ガソリン」カテゴリを当てる（Issue #1542）。
 * 中分類名が「ガソリン」のもの、無ければ中分類を持たない大分類名が「ガソリン」のものを探す。
 * 該当が1件に絞れないとき（無い・同名が複数）は決め打ちせず null を返し、従来どおり確認待ちにする。
 */
export function pickFuelRule(names: ReadonlyMap<number, CategoryNames>): ClassificationRule | null {
    const entries = [...names.entries()]
    const byGenre = entries.filter(([, n]) => n.genreName === FUEL_CATEGORY_NAME)
    const matched = byGenre.length > 0 ? byGenre : entries.filter(([, n]) => n.genreName === null && n.categoryName === FUEL_CATEGORY_NAME)
    if (matched.length !== 1) return null
    const [id, n] = matched[0]
    return {
        normalizedName: normalizeProductName(FUEL_CATEGORY_NAME),
        storeName: "",
        ledgerCategoryId: id,
        categoryName: n.categoryName,
        genreName: n.genreName ?? "",
        correctionCount: 0,
    }
}

/**
 * 二重取り込み防止の記録が、もう存在しないレシートを指しているか（Issue #1440）。
 *
 * `ExternalPaymentImport.receiptId` は `ReceiptImport` への外部キーを持たないため、レシートを削除しても
 * 記録は残り、削除済みのidを指し続ける。そのidを「取り込み済み」として返すと、Morrowが `/receipts/<id>` を
 * 開いて404になる。指す先が消えている記録は、取り込み直してよい古い記録として扱う。
 * 明細にならなかった（`receiptId` が null の）記録は従来どおり取り込み済みとして扱う。
 */
export function isOrphanedImportRecord(receiptId: number | null, receiptExists: boolean): boolean {
    return receiptId !== null && !receiptExists
}

/** 同じ取り込み元・同じ `externalId` で既にある二重取り込み防止の記録と、指しているレシートの金額。 */
export interface ExistingImport {
    id: number
    lineKey: string
    receiptId: number | null
    /** `receiptId` のレシート。削除済み・`receiptId` が null なら null。 */
    receipt: { totalAmount: number | null; originalAmount: number | null; originalCurrency: string | null } | null
}

type ComparedAmount = Pick<PaymentImportInput, "amount" | "originalAmount" | "originalCurrency">

function foreignCurrency(currency: string | null | undefined): string | null {
    return currency && currency !== "JPY" ? currency : null
}

/**
 * 金額が違うと言い切れるか（Issue #2178）。どちらかが外貨建てなら元の金額と通貨、そうでなければ円の合計で比べる。
 * 片方にしか外貨の情報が無い・金額が無いなど比べられないときは false（重複に倒し、二重の支出を作らない）。
 */
function isDifferentAmount(incoming: ComparedAmount, receipt: ExistingImport["receipt"]): boolean {
    if (!receipt) return false
    const incomingCurrency = foreignCurrency(incoming.originalCurrency)
    const currency = foreignCurrency(receipt.originalCurrency)
    if (incomingCurrency || currency) {
        if (!incomingCurrency || !currency) return false
        if (incoming.originalAmount == null || receipt.originalAmount == null) return false
        // 列は小数4桁（Decimal(18, 4)）なので、その桁に丸めて比べる
        return incomingCurrency !== currency || incoming.originalAmount.toFixed(4) !== receipt.originalAmount.toFixed(4)
    }
    if (incoming.amount == null || receipt.totalAmount == null) return false
    return incoming.amount !== receipt.totalAmount
}

/**
 * `lineKey` の無い記録と金額が違う明細を、確認待ちに回す理由（Issue #2182）。比べる相手は画面で直せる今の金額で、
 * 取り込み時点の金額は残っていないため、金額を直した明細の再送と別の明細を見分けられない。
 */
export const AMOUNT_DIFFERS_FROM_IMPORTED_REASON =
    "同じメールから取り込み済みの明細と金額が違います。二重でないか確認してください"

/**
 * 上の場合は、自動で確定・家計簿へ登録せず確認待ちにする（Issue #2182）。
 * もともと別の理由で確認待ちになる明細にも、二重の疑いを理由の先頭へ足して残す（Issue #2190）。
 */
export function holdForDuplicateCheck(
    decision: PaymentImportDecision,
    needsCheck: boolean,
    holdReason = AMOUNT_DIFFERS_FROM_IMPORTED_REASON
): PaymentImportDecision {
    if (!needsCheck) return decision
    if (decision.status === "imported" || decision.status === "confirmed") {
        return { ...decision, status: "pendingReview", reason: holdReason }
    }
    const reason = [holdReason, decision.reason].filter(Boolean).join("。")
    return { ...decision, reason }
}

/**
 * 既にある記録から、重複かどうかを決める（Issue #2178）。
 * `lineKey` の無い取り込みは、同じメールの記録が1件でもあれば重複。`lineKey` のある取り込みは、同じ `lineKey` の記録か、
 * 金額が違うと言えない `lineKey` の無い記録があれば重複。削除済みのレシートを指す記録は数えず、`orphans` で返す（#1440）。
 * 金額が違う `lineKey` の無い記録があって取り込むときは `needsCheck` を立てる（#2182）。
 */
export function judgeExistingImports(
    input: ComparedAmount & Pick<PaymentImportInput, "lineKey">,
    existing: readonly ExistingImport[]
): { duplicate: ExistingImport | null; orphans: ExistingImport[]; needsCheck: boolean } {
    const orphans = existing.filter((row) => isOrphanedImportRecord(row.receiptId, row.receipt !== null))
    const live = existing.filter((row) => !orphans.includes(row))
    const lineKey = input.lineKey ?? ""
    const duplicate = lineKey
        ? (live.find((row) => row.lineKey === lineKey)
            ?? live.find((row) => row.lineKey === "" && !isDifferentAmount(input, row.receipt)))
        // 返すレシートは lineKey の無い記録を優先し、次にレシートのある記録にする
        : (live.find((row) => row.lineKey === "") ?? live.find((row) => row.receiptId !== null) ?? live[0])
    const needsCheck = !duplicate && lineKey !== "" && live.some((row) => row.lineKey === "")
    return { duplicate: duplicate ?? null, orphans, needsCheck }
}

async function loadExistingImports(userId: string, input: PaymentImportInput): Promise<ExistingImport[]> {
    const rows = await prisma.externalPaymentImport.findMany({
        where: { userId, source: input.source, externalId: input.externalId },
        select: { id: true, lineKey: true, receiptId: true },
        orderBy: { id: "asc" },
    })
    const receiptIds = rows.map((row) => row.receiptId).filter((id): id is number => id !== null)
    const receipts = receiptIds.length
        ? await prisma.receiptImport.findMany({
              where: { userId, id: { in: receiptIds } },
              select: { id: true, totalAmount: true, originalAmount: true, originalCurrency: true },
          })
        : []
    const byId = new Map(
        receipts.map((r) => [
            r.id,
            {
                totalAmount: r.totalAmount,
                originalAmount: r.originalAmount === null ? null : Number(r.originalAmount),
                originalCurrency: r.originalCurrency,
            },
        ])
    )
    return rows.map((row) => ({ ...row, receipt: row.receiptId === null ? null : (byId.get(row.receiptId) ?? null) }))
}

/**
 * 家計簿への登録に失敗した理由として返す文言。業務上の理由は素の `Error` で投げているのでそのまま返し、
 * Prisma などの派生クラスの文面（テーブル・列名を含む）は外へ出さない。
 */
export function registrationFailureReason(error: unknown): string {
    return error instanceof Error && error.constructor === Error ? error.message : "家計簿への登録に失敗しました"
}

export async function importPayment(userId: string, input: PaymentImportInput): Promise<PaymentImportResult> {
    const lineKey = input.lineKey ?? ""
    const { duplicate, orphans, needsCheck } = judgeExistingImports(input, await loadExistingImports(userId, input))
    // 削除済みのレシートを指す記録は消して、新しく取り込み直せるようにする（Issue #1440）。
    // receiptId も条件に入れ、同時に取り込み直した別のリクエストが付け替えた記録は消さない
    if (orphans.length > 0) {
        await prisma.externalPaymentImport.deleteMany({
            where: { OR: orphans.map((row) => ({ id: row.id, receiptId: row.receiptId })) },
        })
    }
    if (duplicate) return { status: "duplicate", receiptId: duplicate.receiptId ?? undefined }

    // 注文確認メールは自動でも取り込む（Issue #2200）。同じメールなら重複、金額と日付が近い別のメールなら確認待ちにする
    const orders =
        input.source === "gmail"
            ? judgeAgainstOrders(
                  { mailId: input.externalId, date: conversionDate(input) ?? "", amount: input.amount },
                  await loadImportedOrders(prisma, userId)
              )
            : { duplicate: null, needsCheck: false }
    if (orders.duplicate !== null) return { status: "duplicate", receiptId: orders.duplicate }

    // 円の金額が無い外貨建ての取り込みは、購入日のレートで換算して補う（Issue #1415）。
    // 取れなければ従来どおり円の金額は空のまま（明細の確認画面で入れる）
    if (needsYenConversion(input)) {
        input = applyYenConversion(input, await getJpyRate(input.originalCurrency as string, conversionDate(input)))
    }

    // 品名には使用量を足すが、分類履歴のキーは使用量を含まない名前から作る（Issue #307）。
    // 「電気料金 258kWh」をそのままキーにすると毎月別の商品になり、一度決めたカテゴリが二度と当たらない。
    const itemName = appendUsageToName(input.name, input.usage)
    const normalizedName = normalizeProductName(input.name)

    const [rules, categories] = await Promise.all([
        prisma.productClassificationRule.findMany({ where: { userId } }),
        loadReceiptCategoryContext(userId),
    ])
    // 消した・支出でなくなったカテゴリを指す規則は使わない。名前はカテゴリの今の名前にする
    const currentRules = currentClassificationRules(categories, rules)
    const place = input.place ?? ""
    // 品目ごとの明細（Issue #1216）。無ければ従来どおり1行。使用量は1行のときだけ品名へ足す
    const lines = input.items?.length
        ? input.items.map((item) => ({
              rawName: item.name,
              normalizedName: normalizeProductName(item.name),
              quantity: item.quantity ?? 1,
              amount: item.amount,
          }))
        : [{ rawName: itemName, normalizedName, quantity: 1, amount: input.amount ?? 0 }]
    // car-careの給油は履歴が無くてもガソリンに決め打ちする（品目の内訳が無い1行のときだけ。Issue #1542）
    const fuelRule = input.source === "car-care" && !input.items?.length ? pickFuelRule(categories.names) : null
    const lineRules = lines.map(
        (line) => findClassificationRule(currentRules, line.normalizedName, place) ?? fuelRule
    )
    const usableRules = lineRules.map((r) => (r && r.ledgerCategoryId !== null ? r : null))
    // 自動で確定してよいのは、全品目が分類履歴に当たったときだけ
    const rule = usableRules.every((r) => r !== null) ? usableRules[0] : null
    const totalAmount = input.amount ?? (input.items?.length ? sumItemAmounts(input.items) : null)
    const itemsMismatch = !!input.items?.length && input.amount !== null && sumItemAmounts(input.items) !== input.amount
    const approximate = isApproximateAmount(input)
    const decision = holdForDuplicateCheck(
        holdForDuplicateCheck(
            decidePaymentImport({ ...input, amount: totalAmount }, rule, approximate, itemsMismatch),
            orders.needsCheck,
            ORDER_NEAR_AMOUNT_REASON
        ),
        needsCheck
    )
    // 時刻が付いていればそのまま残す（Issue #323）。日付だけならJSTの00:00になる。
    const date = parsePurchasedAt(input.date)

    let receiptId: number
    try {
        const created = await prisma.$transaction(async (tx) => {
            const receipt = await tx.receiptImport.create({
                data: {
                    userId,
                    source: input.source === "gmail" ? "GMAIL" : "EXTERNAL_APP",
                    status: decision.status === "imported" || decision.status === "confirmed" ? "CONFIRMED" : "REVIEW_REQUIRED",
                    storeName: input.place,
                    purchasedAt: date,
                    totalAmount,
                    confidence: input.confidence,
                    memo: [input.rawSubject, input.paymentMethod].filter(Boolean).join(" / ") || null,
                    amountApproximate: approximate,
                    amountNote: approximate ? describeAmountNote(input) : input.amountNote,
                    originalAmount: input.originalAmount,
                    originalCurrency: input.originalCurrency,
                    items: {
                        create: lines.map((line, index) => {
                            // 1行ならこれまでどおり判定結果のカテゴリ、複数行なら品目ごとの規則
                            const lineRule = lines.length === 1 ? (rule ?? usableRules[0]) : usableRules[index]
                            const classified = lines.length === 1 && decision.ledgerCategoryId !== null
                                ? { ledgerCategoryId: decision.ledgerCategoryId, categoryName: decision.categoryName, genreName: decision.genreName }
                                : {
                                      ledgerCategoryId: lineRule?.ledgerCategoryId ?? null,
                                      categoryName: lineRule?.categoryName ?? null,
                                      genreName: lineRule?.genreName || null,
                                  }
                            return {
                                order: index,
                                rawName: line.rawName,
                                normalizedName: line.normalizedName,
                                quantity: line.quantity,
                                unitPrice: Math.round(line.amount / line.quantity),
                                amount: line.amount,
                                discount: 0,
                                ...classified,
                                confidence: input.confidence,
                                classifiedBy: lineRule ? ("HISTORY" as const) : ("AI" as const),
                            }
                        }),
                    },
                },
                select: { id: true },
            })
            await tx.externalPaymentImport.create({
                data: {
                    userId,
                    source: input.source,
                    externalId: input.externalId,
                    lineKey,
                    receiptId: receipt.id,
                    subject: input.rawSubject,
                    threadId: input.threadId,
                    rawSender: input.rawSender,
                    sourceMetadata: input.sourceMetadata as object | undefined,
                    skipReason: decision.reason,
                },
            })
            return receipt
        })
        receiptId = created.id
    } catch (error) {
        const duplicate = await prisma.externalPaymentImport.findUnique({
            where: { userId_source_externalId_lineKey: { userId, source: input.source, externalId: input.externalId, lineKey } },
            select: { receiptId: true },
        })
        if (duplicate) return { status: "duplicate", receiptId: duplicate.receiptId ?? undefined }
        throw error
    }

    return finishPaymentImport(userId, receiptId, decision)
}

/**
 * レシートと取込記録を保存したあとの、確定と家計簿への登録。**ここからは例外を投げない。**
 * 500を返しても、同じ内容の再送は `duplicate` になってこの続きは実行されない（Issue #1924）。
 * 保存できたレシートは `pendingReview` で返し、確認画面から人が進める。
 */
export async function finishPaymentImport(
    userId: string,
    receiptId: number,
    decision: Pick<PaymentImportDecision, "status" | "reason">,
    deps = { confirmReceipt, registerImportedReceipt }
): Promise<PaymentImportResult> {
    if (decision.status !== "imported" && decision.status !== "confirmed") {
        return { status: "pendingReview", receiptId, reason: decision.reason }
    }
    try {
        await deps.confirmReceipt(userId, receiptId)
        // 概算の金額は確定で止め、家計簿へは登録しない
        if (decision.status === "confirmed") return { status: "pendingReview", receiptId, reason: decision.reason }
        // Zaimへの登録は廃止し、家計簿へ「口座未定の反映待ち」で登録する（Issue #823・#859）。同じ支払いの別の根拠
        // （Gmailとcar-care）が付いた取引があればそれに付き、先に届いたカード明細があれば確認待ちに回す。
        const registered = await deps.registerImportedReceipt(userId, receiptId)
        if (registered.result === "choose") {
            return { status: "pendingReview", receiptId, reason: "家計簿の取引の候補が複数あるため確認が必要です" }
        }
        return { status: "imported", receiptId, zaimMoneyId: null, ledgerEntryId: registered.entryId }
    } catch (error) {
        console.error("取り込んだ明細の確定・家計簿への登録に失敗しました", error)
        return { status: "pendingReview", receiptId, reason: registrationFailureReason(error) }
    }
}
