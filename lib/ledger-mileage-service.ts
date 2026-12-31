/**
 * ETCマイレージのポイント数・還元額を、DBに保存した値から作る。組み立ては `lib/etc-mileage.ts`。
 */
import { prisma } from "@/lib/prisma"
import { buildMileageProgress, type MfMileage, type MileageProgress, type MileageSnapshot } from "@/lib/etc-mileage"

interface MileageAccountRow {
    id: number
    mileageEnabled: boolean
}

/** ETCマイレージを出す口座ごとの値。出さない口座は含めない */
export async function loadMileageProgress(userId: string, accounts: readonly MileageAccountRow[], today: string): Promise<Map<number, MileageProgress>> {
    const enabled = accounts.filter((a) => a.mileageEnabled)
    const result = new Map<number, MileageProgress>()
    if (enabled.length === 0) return result
    const rows = await prisma.ledgerMileageSnapshot.findMany({
        where: { userId, accountId: { in: enabled.map((a) => a.id) } },
        select: { id: true, accountId: true, date: true, amount: true, points: true, source: true },
    })
    const snapshotsByAccount = new Map<number, MileageSnapshot[]>()
    for (const row of rows) {
        const list = snapshotsByAccount.get(row.accountId) ?? []
        list.push({ id: row.id, date: row.date, amount: row.amount, points: row.points, source: row.source === "mf" ? "mf" : "manual" })
        snapshotsByAccount.set(row.accountId, list)
    }
    for (const a of enabled) {
        result.set(a.id, buildMileageProgress(snapshotsByAccount.get(a.id) ?? [], today))
    }
    return result
}

/** ETCマイレージを出す口座か。他人の口座・出していない口座なら例外 */
async function requireMileageAccount(userId: string, accountId: number): Promise<void> {
    const account = await prisma.ledgerAccount.findFirst({ where: { id: accountId, userId }, select: { mileageEnabled: true } })
    if (!account) throw new Error("口座が見つかりません")
    if (!account.mileageEnabled) throw new Error("この口座ではETCマイレージを出していません")
}

/** 還元額を保存する。同じ日付の値があれば上書きする */
export async function saveMileageSnapshot(userId: string, accountId: number, value: { date: string; amount: number }): Promise<void> {
    await requireMileageAccount(userId, accountId)
    await prisma.ledgerMileageSnapshot.upsert({
        where: { accountId_date: { accountId, date: value.date } },
        create: { userId, accountId, date: value.date, amount: value.amount, source: "manual" },
        update: { amount: value.amount, source: "manual" },
    })
}

/**
 * MEから読んだ値を、ETCマイレージを出す口座へ保存する。同じ日付に手入力があれば還元額は上書きせず、ポイント数だけを書く。
 * 画面の表示が変わる保存をしたら true
 */
export async function saveMfMileage(userId: string, accountIds: readonly number[], value: MfMileage): Promise<boolean> {
    const { date, amount, points } = value
    let changed = false
    for (const accountId of accountIds) {
        const current = await prisma.ledgerMileageSnapshot.findUnique({ where: { accountId_date: { accountId, date } } })
        if (!current) {
            // 同時に保存されて行ができていたら、そちらを残す
            const { count } = await prisma.ledgerMileageSnapshot.createMany({
                data: [{ userId, accountId, date, amount, points, source: "mf" }],
                skipDuplicates: true,
            })
            changed ||= count > 0
        } else if (current.source === "mf" && (current.amount !== amount || current.points !== points)) {
            // 読んだ後に手入力された行は書き換えない
            const { count } = await prisma.ledgerMileageSnapshot.updateMany({ where: { id: current.id, userId, source: "mf" }, data: { amount, points } })
            changed ||= count > 0
        } else if (current.source === "manual" && points !== null && current.points !== points) {
            // 手入力が持つのは還元額だけ。ポイント数は別の値なので、手入力の日でも取り込む（#2240）
            const { count } = await prisma.ledgerMileageSnapshot.updateMany({ where: { id: current.id, userId, source: "manual" }, data: { points } })
            changed ||= count > 0
        }
    }
    return changed
}

/**
 * 還元額を削除する。ポイント数を持つ行は、ポイント数を残して還元額だけを空にする（#2245）。
 * 残した行は `mf` にするので、MEが同じ日付の値を返せば還元額が入り直す。消す還元額が無ければ false
 */
export async function deleteMileageSnapshot(userId: string, id: number): Promise<boolean> {
    const cleared = await prisma.ledgerMileageSnapshot.updateMany({
        where: { id, userId, amount: { not: null }, points: { not: null } },
        data: { amount: null, source: "mf" },
    })
    if (cleared.count > 0) return true
    const { count } = await prisma.ledgerMileageSnapshot.deleteMany({ where: { id, userId, points: null } })
    return count > 0
}
