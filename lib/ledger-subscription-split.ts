/**
 * まとめて請求されたカード明細（例: ¥3,360）を、定期払いごとの支出（¥3,000・¥360）に分ける計画（Issue #2003）。
 * DBに触らない純粋な関数だけを置く。実行は `lib/ledger-subscription-service.ts` の `splitEntryBySubscriptions`。
 */

export interface SplitPart {
    subscriptionId: number
    amount: number
}

/** 分けられるのは2件以上（1件なら通常の紐付け）。1件の上限は画面の入力に合わせる */
export const SPLIT_MIN_PARTS = 2
export const SPLIT_MAX_PARTS = 10

/** 入力の検証。問題がなければ null、あれば画面に出す理由 */
export function validateSplitParts(total: number, parts: readonly SplitPart[]): string | null {
    if (parts.length < SPLIT_MIN_PARTS) return "分ける定期払いを2件以上選んでください"
    if (parts.length > SPLIT_MAX_PARTS) return `一度に分けられるのは${SPLIT_MAX_PARTS}件までです`
    if (new Set(parts.map((p) => p.subscriptionId)).size !== parts.length) return "同じ定期払いを2回選べません"
    if (parts.some((p) => !Number.isInteger(p.amount) || p.amount <= 0)) return "金額は1円以上の整数で入力してください"
    const sum = parts.reduce((acc, p) => acc + p.amount, 0)
    if (sum > total) return `金額の合計（${sum.toLocaleString("ja-JP")}円）が明細の金額（${total.toLocaleString("ja-JP")}円）を超えています`
    return null
}

/** 分けられない明細の付随データ */
export interface SplitBlockFacts {
    payments: number
    advances: number
    receipts: number
    pointEarnings: number
    /** この明細を返金元にしている返金の件数 */
    refunds: number
    spreadMonths: number | null
    hasReceiptSplitRestore: boolean
    subscriptionId: number | null
}

/** 分けられない理由。分けられるなら null */
export function splitBlockReason(f: SplitBlockFacts): string | null {
    if (f.subscriptionId != null) return "すでに定期払いが付いています。先に紐付けを外してください"
    if (f.payments > 0) return "支払いを分けた明細は、定期払いに分けられません"
    if (f.advances > 0) return "立て替えのある明細は、定期払いに分けられません"
    if (f.receipts > 0 || f.hasReceiptSplitRestore) return "レシート・メールが付いた明細は、定期払いに分けられません"
    if (f.spreadMonths != null) return "月ごとに按分した明細は、定期払いに分けられません"
    if (f.pointEarnings > 0) return "ポイント還元を入れた明細は、定期払いに分けられません"
    if (f.refunds > 0) return "返金の紐付いた明細は、定期払いに分けられません"
    return null
}

export interface SplitLinePlan {
    /** 外す品目（切り出した金額と同じ行） */
    removeLineIds: number[]
    /** 金額を書き換える品目 */
    updates: { id: number; amount: number }[]
    /** 足す差額の行の金額（無ければ null） */
    gapLine: number | null
}

export interface SplitPlan {
    /** 新しく作る取引（元の明細に残らない分） */
    created: SplitPart[]
    /** 元の明細が引き受ける分。合計が一致するときは最後の1件（その定期払いを付ける）、足りないときは残りで定期払いは付けない */
    original: { amount: number; subscriptionId: number | null }
    lines: SplitLinePlan
}

/**
 * 分割の手順。合計が明細の金額と同じなら、元の明細が最後の1件を引き受ける（取り込み元との対応を保つため）。
 * 品目は、切り出した金額と同じ行を外し、残りの合計が元の明細の新しい金額に合わなければ、品目が1つならそれが吸収し、複数なら差額の行を足す。
 */
export function planSubscriptionSplit(amount: number, lines: readonly { id: number; amount: number }[], parts: readonly SplitPart[]): SplitPlan {
    const sum = parts.reduce((acc, p) => acc + p.amount, 0)
    const takesLast = sum === amount
    const created = takesLast ? parts.slice(0, -1) : [...parts]
    const original = takesLast ? { amount: parts[parts.length - 1].amount, subscriptionId: parts[parts.length - 1].subscriptionId } : { amount: amount - sum, subscriptionId: null }

    const used = new Set<number>()
    const removed: { id: number; amount: number }[] = []
    for (const part of created) {
        const hit = lines.find((l) => l.amount === part.amount && !used.has(l.id))
        if (hit) {
            used.add(hit.id)
            removed.push(hit)
        }
    }
    const kept = lines.filter((l) => !used.has(l.id))
    if (kept.length === 0) {
        // 品目がすべて切り出した行なら、1行を残して新しい金額へ書き換える（品目の無い明細にしない）
        const [first, ...rest] = removed
        return { created, original, lines: { removeLineIds: rest.map((l) => l.id), updates: first ? [{ id: first.id, amount: original.amount }] : [], gapLine: null } }
    }
    const gap = original.amount - kept.reduce((acc, l) => acc + l.amount, 0)
    const removeLineIds = removed.map((l) => l.id)
    if (gap === 0) return { created, original, lines: { removeLineIds, updates: [], gapLine: null } }
    if (kept.length === 1) return { created, original, lines: { removeLineIds, updates: [{ id: kept[0].id, amount: kept[0].amount + gap }], gapLine: null } }
    return { created, original, lines: { removeLineIds, updates: [], gapLine: gap } }
}
