import { prisma } from "../lib/prisma"
import { findZaimSyncUser } from "../lib/zaim-sync"
import { isZaimAideConfigured } from "../lib/zaim-aide"
import { postDiscordAlert } from "../lib/discord-alert"
import { syncZaimLedger, type ZaimLedgerSyncResult } from "../lib/ledger-sources/zaim/fetch"
import { syncMfLedger } from "../lib/ledger-sources/mf/fetch"
import { saveLedgerEtag } from "../lib/ledger-sources/etag"
import { classifyUnclassifiedWithAi } from "../lib/ledger-ai-classify-service"
import { describeLinkedReceiptSync, syncLinkedReceipts } from "../lib/linked-receipt-sync"
import { describeOrderMailSync, syncOrderMails } from "../lib/order-mail/import"
import { deleteExpiredReceiptImages } from "../lib/receipt-image-expiry"
import { loadUsesZaimForLedger } from "../lib/zaim-usage"
import { loadPreviousRunMessage } from "../lib/data-fetch-stop"
import { loadExternalBalances } from "../lib/ledger-external-balance-service"

/**
 * 家計簿の明細の取り込み（Issue #817）。PM2のcronから 11:02・23:02 に呼ぶ。
 *
 * AIDEがZaimの明細を巡回し終えたキャッシュ（10:30・22:30）を読んで、家計簿の取引へ反映する。
 * 取り込み開始日（`User.ledgerSourceStartDate`）が未設定の間は何もしない（見送りとして記録だけ残す）。
 *
 * 通知は失敗したときだけ。口座名・金額は載せない（通知先は共有のチャンネルのため）。
 * 結果は画面（`/data-fetch` と家計簿の「取り込み」タブ）で見る。
 */

/**
 * Zaimの明細を取り込む。失敗は記録・通知・終了コードに残して null を返し、呼び出し元の残り
 * （MEの取り込み・AI分類）は止めない。同じ理由の失敗が続く間は、通知は最初の1回だけ
 */
async function syncZaimSafely(userId: string): Promise<ZaimLedgerSyncResult | null> {
    try {
        const previous = await loadPreviousRunMessage(userId, "LEDGER_TRANSACTIONS")
        // 前回成功したときのETagを送り、AIDEの巡回が変わっていなければ家計簿の取り込みは見送る（#1098）
        const result = await syncZaimLedger(userId, { useEtag: true })
        console.log(`[${result.status}] ${result.message}`)
        if (result.status !== "FAILED") return result
        if (previous !== result.message) await postDiscordAlert("⚠️ 家計簿の明細の取り込みに失敗しました", [result.message])
    } catch (error) {
        console.error("Zaimの明細の取り込みに失敗しました", error)
        await postDiscordAlert("⚠️ 家計簿の明細の取り込みで予期しないエラーが起きました", [])
    }
    process.exitCode = 1
    return null
}

/**
 * スマートレシート・Amazonの明細をレシート一覧へ取り込み、自動確定したものを家計簿へ登録する（#1005）。
 * 失敗しても家計簿の取り込みは成功のまま（通知だけ出す）
 */
async function syncLinkedSafely(userId: string, zaim: ZaimLedgerSyncResult) {
    let linkedSucceeded = false
    try {
        // 家計簿の取り込みで読んだAIDEの明細一覧を使い回し、同じ一覧を2回取りに行かない（#1090）。
        // 304で読んでいないときは、読む日数ぶんだけを期間指定で取る（#1098）
        console.log(describeLinkedReceiptSync(await syncLinkedReceipts(userId, { aidePayload: zaim.aidePayload ?? undefined })))
        linkedSucceeded = true
    } catch (error) {
        console.error("スマートレシート・Amazonの取り込みに失敗しました", error)
        await postDiscordAlert("⚠️ スマートレシート・Amazonの明細の取り込みに失敗しました", [
            error instanceof Error ? error.message : String(error),
        ])
    }
    // ETagを覚えるのは、家計簿の取り込みもスマートレシート・Amazonの取り込みも全部成功したときだけ。
    // 一部失敗（PARTIAL）や見送り・リンク側の失敗で覚えると、次回が304で見送られて再試行されない
    if (zaim.etag && zaim.status === "SUCCESS" && linkedSucceeded) {
        await saveLedgerEtag(userId, zaim.etag)
    }
}

/**
 * Amazon・楽天市場の注文確認メールを取り込む（#2200）。失敗しても、ほかの取り込みと終了コードには影響させない。
 * 失敗の通知は件数だけにし、品名・金額は載せない
 */
async function syncOrderMailsSafely(userId: string) {
    try {
        const result = await syncOrderMails(userId)
        console.log(describeOrderMailSync(result))
        const problems = [
            result.newlyUnreadable > 0 ? `読み取れない注文メールが ${result.newlyUnreadable}通あります。Morrowから取り込んでください` : null,
            result.failed > 0 ? `保存・登録に失敗した注文が ${result.failed}件あります` : null,
        ].filter((line): line is string => line !== null)
        if (problems.length > 0) await postDiscordAlert("⚠️ 注文メールの一部を取り込めませんでした", problems)
    } catch (error) {
        console.error("注文メールの取り込みに失敗しました", error)
        await postDiscordAlert("⚠️ 注文メールの取り込みに失敗しました", [])
    }
}

async function main() {
    // 取り込みから1ヶ月が過ぎたレシート画像を削除する（#1118）。取り込みの成否・未設定とは無関係なので、
    // 下の早期 return より前で必ず通す。失敗してもログだけで、取り込みの終了コードには影響させない
    try {
        const expired = await deleteExpiredReceiptImages()
        console.log(`レシート画像の削除: ${expired.deleted}件・失敗 ${expired.failed}件`)
    } catch (error) {
        console.error("レシート画像の削除に失敗しました", error)
    }

    if (!process.env.ZAIM_SYNC_USER_EMAIL || !(await isZaimAideConfigured())) {
        console.log("家計簿の取り込みは未設定のためスキップします（ZAIM_SYNC_USER_EMAIL / AIDE_READ_SECRET）")
        return
    }
    const user = await findZaimSyncUser()
    if (!user) {
        console.error("❌ 取り込み対象のユーザーが見つかりません")
        await postDiscordAlert("⚠️ 家計簿の取り込みの対象ユーザーが見つかりません", [])
        process.exitCode = 1
        return
    }

    // Zaimを使う口座が無ければ読まない（#2192）。Zaimを読めなくても、MEの取り込みとAI分類は続ける
    const zaim = (await loadUsesZaimForLedger(user.id)) ? await syncZaimSafely(user.id) : null
    // MEの明細はZaimのあとに取り込む（同じ振替はZaim側を残すため。#2130）
    try {
        const mf = await syncMfLedger(user.id)
        if (mf) console.log(`[ME ${mf.status}] ${mf.message}`)
        if (mf?.status === "FAILED") {
            await postDiscordAlert("⚠️ 家計簿の明細（マネーフォワード ME）の取り込みに失敗しました", [mf.message])
            process.exitCode = 1
        }
    } catch (error) {
        console.error("MEの明細の取り込みに失敗しました", error)
        await postDiscordAlert("⚠️ 家計簿の明細（マネーフォワード ME）の取り込みで予期しないエラーが起きました", [])
        process.exitCode = 1
    }
    // スマートレシート・Amazonの明細はZaimの一覧にしか無いので、Zaimの明細を読めたときだけ取り込む
    if (zaim) await syncLinkedSafely(user.id, zaim)
    // Zaimより後に読む。Zaim経由で入ったAmazonの明細と照らして、二重に入れないため
    await syncOrderMailsSafely(user.id)
    // 画面を開かなくても、取得元の残高を保存しておく（#2194）。読めなかった理由は中でログに出る
    try {
        await loadExternalBalances(user.id)
    } catch (error) {
        console.error("残高の保存に失敗しました", error)
    }
    // ルール・同じお店の分類で決まらなかった品目を、AI（Jev）で分類する（#841）。失敗しても取り込みは成功のまま
    try {
        const ai = await classifyUnclassifiedWithAi(user.id)
        if (ai.skipped) console.log("AIでの分類はAPIキーが無いためスキップしました（TYPESAFE_API_KEY）")
        else console.log(`AIで分類: 確定 ${ai.classified}件・候補 ${ai.suggested}件・試した ${ai.checked}件・失敗 ${ai.failed}件`)
    } catch (error) {
        console.error("AIでの分類に失敗しました", error)
    }
}

main()
    .catch(async (error) => {
        console.error("❌ 家計簿の取り込みで予期しないエラー", error)
        await postDiscordAlert("⚠️ 家計簿の明細の取り込みで予期しないエラーが起きました", [])
        process.exitCode = 1
    })
    .finally(async () => {
        await prisma.$disconnect()
    })
