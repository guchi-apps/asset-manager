/**
 * Next.jsのサーバー起動時に一度だけ呼ばれるフック。
 *
 * - 本番プロセスのRSSの見張り（lib/process-memory-watch.ts。#1226）
 * - StatusHubの共通アクセス設定へのハートビート（5分以内ごと。管理画面の「反映済み」の根拠。#1937）
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // 開発サーバーはHMRで膨らむうえ、ログが埋まるだけなので本番だけで動かす。
  if (process.env.NODE_ENV !== "production") return;

  const { startProcessMemoryWatch } = await import("@/lib/process-memory-watch");
  startProcessMemoryWatch();

  const { sendAccessHeartbeat } = await import("@/lib/access/client");
  void sendAccessHeartbeat();
  setInterval(() => void sendAccessHeartbeat(), 4 * 60 * 1000).unref();
}
