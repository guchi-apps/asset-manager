// 給与明細の代理登録の本人承認（Issue #798）で、承認画面が使うDB処理。サーバー専用。
// PDFの解析（pdf.js）を持つ agent-import-server.ts とは分け、画面のサーバーアクションから軽く読めるようにしている。
// ログには previewId とステータスだけを残す（金額・項目名は出さない）。
import { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { createSalary } from "@/lib/payroll/service"
import { isSameItemDefinitions } from "@/lib/payroll/statement"
import { CreateSalarySchema } from "@/lib/payroll/validators"
import {
    canApproveSummary,
    parseApprovalSummary,
    resolveApprovalStatus,
    type ApprovalStatus,
    type ApprovalSummary,
} from "@/lib/payroll/agent-approval"

export type ApprovalScreenData = {
    previewId: string
    status: ApprovalStatus
    expiresAt: string
    salaryDate: string | null
    /** 期限切れ・消費・却下のときは null（金額を持ち続けない） */
    summary: ApprovalSummary | null
    /** このメールから登録済みの明細。無い・削除済みは null */
    salaryId: string | null
}

/** 同じメールから登録済みの、削除されていない明細。`cleanupStale` は削除済みを指す記録を取り直せるように消す */
export async function findActiveImport(userId: string, sourceKey: string, cleanupStale: boolean) {
    const record = await prisma.salaryAgentImport.findUnique({
        where: { userId_sourceKey: { userId, sourceKey } },
        include: { salary: { select: { id: true, deletedAt: true } } },
    })
    if (!record) return null
    if (record.salary && record.salary.deletedAt === null) return { salaryId: record.salary.id }
    if (cleanupStale) await prisma.salaryAgentImport.deleteMany({ where: { id: record.id, userId } })
    return null
}

export function findSameDateSalary(userId: string, salaryDate: string) {
    return prisma.salary.findFirst({
        where: { userId, salaryDate: new Date(salaryDate), deletedAt: null },
        select: { id: true },
    })
}

/** 承認画面に出す内容。本人の記録だけ読める（他ユーザー・存在しないIDは null） */
export async function getApprovalForScreen(
    userId: string,
    previewId: string,
    now: number = Date.now()
): Promise<ApprovalScreenData | null> {
    const record = await prisma.salaryAgentApproval.findFirst({
        where: { id: previewId, userId },
        select: { status: true, expiresAt: true, salaryDate: true, summary: true, sourceKey: true },
    })
    if (!record) return null
    const imported = await findActiveImport(userId, record.sourceKey, false)
    const status = resolveApprovalStatus(record, now)
    return {
        previewId,
        status,
        expiresAt: record.expiresAt.toISOString(),
        salaryDate: record.salaryDate,
        // 期限切れの要約は preview 時の掃除まで残りうるので、画面にも出さない
        summary: status === "pending" || status === "approved" ? parseApprovalSummary(record.summary) : null,
        salaryId: imported?.salaryId ?? null,
    }
}

export type DecideApprovalResult =
    | { success: true; status: "approved"; salaryId: string }
    | { success: true; status: "rejected" }
    | { success: false; error: string }

const NOT_PENDING_MESSAGES: Record<Exclude<ApprovalStatus, "pending">, string> = {
    approved: "すでに承認済みです",
    rejected: "すでに却下済みです",
    consumed: "この承認はすでに使われています",
    expired: "有効期限が切れました。もう一度プレビューを作り直してください",
}

/**
 * 本人が承認・却下する。承認は1回限り（pending のときだけ）・期限付き・内容ハッシュに紐付く記録への操作。
 * 承認すると、その場で確定した支給日の給与として登録し、承認を使用済みにする（Issue #2034）。
 * 登録と消費は同じトランザクションなので、二重の操作は片方しか通らない。
 */
export async function decideApproval(
    userId: string,
    previewId: string,
    decision: "approve" | "reject",
    salaryDate: unknown,
    now: number = Date.now()
): Promise<DecideApprovalResult> {
    const record = await prisma.salaryAgentApproval.findFirst({
        where: { id: previewId, userId },
        select: { status: true, expiresAt: true, summary: true, sourceKey: true, contentHash: true },
    })
    if (!record) return { success: false, error: "対象のプレビューが見つかりません" }
    const current = resolveApprovalStatus(record, now)
    if (current !== "pending") return { success: false, error: NOT_PENDING_MESSAGES[current] }

    const pending = { id: previewId, userId, status: "pending", expiresAt: { gt: new Date(now) } }
    if (decision === "reject") {
        const result = await prisma.salaryAgentApproval.updateMany({
            where: pending,
            data: { status: "rejected", decidedAt: new Date(now), summary: Prisma.DbNull },
        })
        if (result.count !== 1) return { success: false, error: "すでに決定済みか、有効期限が切れました" }
        console.info(`[salary-agent] 承認を却下しました previewId=${previewId} status=rejected`)
        return { success: true, status: "rejected" }
    }

    const summary = parseApprovalSummary(record.summary)
    if (!summary) return { success: false, error: "承認する内容を読み込めませんでした。プレビューを作り直してください" }
    if (!summary.canSave) return { success: false, error: "この明細は登録できない内容のため、承認できません" }
    if (!canApproveSummary(summary, salaryDate)) {
        return { success: false, error: "支給日は、明細と同じ年月の日付（実在する日）を指定してください" }
    }

    const { payload, statement, itemDefinitions } = summary
    const retry = { success: false as const, error: "内容が変わっています。もう一度プレビューを作り直してください" }
    if (!payload || !statement || !itemDefinitions) return retry
    // プレビューのあとに項目の定義を変えると、控えた金額の解釈が変わる
    const currentItems = await prisma.payItem.findMany({
        where: { userId, id: { in: itemDefinitions.map((item) => item.id) } },
        select: { id: true, itemType: true, isTaxable: true },
    })
    if (!isSameItemDefinitions(itemDefinitions, currentItems)) return retry
    if (await findActiveImport(userId, record.sourceKey, true)) {
        return { success: false, error: "このメールの給与明細はすでに登録済みです" }
    }
    if (await findSameDateSalary(userId, salaryDate)) {
        return { success: false, error: "同じ支給日の給与明細がすでにあります" }
    }
    const input = CreateSalarySchema.safeParse({ ...payload, salaryDate: new Date(salaryDate).toISOString() })
    if (!input.success) return { success: false, error: "保存できる金額になっていません。給与の登録画面から取り込んでください" }

    let created: Awaited<ReturnType<typeof createSalary>>
    try {
        created = await createSalary(userId, input.data, async (tx, salaryId) => {
            await tx.salaryAgentImport.create({
                data: {
                    userId,
                    sourceKey: record.sourceKey,
                    salaryId,
                    contentHash: record.contentHash,
                    statement: statement as unknown as Prisma.InputJsonValue,
                },
            })
            const consumed = await tx.salaryAgentApproval.updateMany({
                where: pending,
                data: { status: "consumed", salaryDate, decidedAt: new Date(now), summary: Prisma.DbNull },
            })
            if (consumed.count !== 1) throw new ApprovalAlreadyDecidedError()
        })
    } catch (error) {
        if (error instanceof ApprovalAlreadyDecidedError) {
            return { success: false, error: "すでに決定済みか、有効期限が切れました" }
        }
        throw error
    }
    if (!created.success) return { success: false, error: created.error }
    console.info(`[salary-agent] 承認して登録しました previewId=${previewId} salaryId=${created.data.id}`)
    return { success: true, status: "approved", salaryId: created.data.id }
}

/** 登録の直前に、承認が別の操作で決まっていた */
class ApprovalAlreadyDecidedError extends Error {}
