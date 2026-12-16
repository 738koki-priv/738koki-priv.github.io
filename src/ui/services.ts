/** アプリ全体で1つだけ持つもの。 */
import { useSyncExternalStore } from "react";
import { Session } from "../core/session/session";
import { SyncController, type SyncSnapshot } from "../core/sync/controller";
import { OAuthError, authorizeByRedirect, authorizeInPopup, type OAuthErrorCode } from "../core/sync/oauth";
import { isIPhone } from "./device";
import { errorMessage } from "./messages";

export const session = new Session();
export const sync = new SyncController(session);

export const useSync = (): SyncSnapshot => useSyncExternalStore(sync.subscribe, sync.getSnapshot);

export const DRIVE_ERRORS = {
  auth: "接続の期限が切れました。つなぎ直してください。",
  missing: "Drive に保管庫が見つかりません。",
  retry: "Google Drive と通信できません。電波や接続を確かめて、もう一度試してください。",
  refused: "Google Drive に断られました。Drive の空き容量と、許可した権限を確かめてください。",
  local: "Drive の保管庫を取り込めませんでした。この端末の内容は変わっていません。",
} as const;

const OAUTH_MESSAGES: Record<OAuthErrorCode, string> = {
  denied: "Google Drive への接続を取りやめました。",
  scope: "Drive の権限が許可されませんでした。同意画面で Google Drive の項目にチェックを入れてください。",
  state: "接続をやり直してください。前に開いた認可画面の応答だった可能性があります。",
  timeout: "接続が完了しませんでした。もう一度試してください。",
  failed: "Google から応答を受け取れませんでした。時間をおいて、もう一度試してください。",
};
export const connectMessage = (e: unknown): string =>
  e instanceof OAuthError ? OAUTH_MESSAGES[e.code] : errorMessage(e);

/**
 * Drive に接続する。クリックの処理から直接呼ぶこと（別ウィンドウを開くため）。
 * iPhone では別ウィンドウとの受け渡しが確実でないので、画面全体を認可ページに移す。
 */
export async function connectDrive(selectAccount = false): Promise<void> {
  const popup = isIPhone ? null : authorizeInPopup(selectAccount);
  if (popup) return sync.connect(await popup);
  await session.flush(); // ページを離れる前に、書き込みを終わらせる
  authorizeByRedirect(selectAccount);
}

window.addEventListener("online", () => void sync.sync());
