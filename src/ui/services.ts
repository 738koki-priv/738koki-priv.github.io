/** アプリ全体で1つだけ持つもの。 */
import { useSyncExternalStore } from "react";
import { VaultError, type VaultErrorCode } from "../core/errors";
import { Session } from "../core/session/session";
import { SyncController, type SyncSnapshot } from "../core/sync/controller";
import {
  OAuthError,
  authorizeByRedirect,
  authorizeInPopup,
  authorizeSilently,
  cancelSilent,
  type OAuthErrorCode,
} from "../core/sync/oauth";
import { SilentReconnect } from "../core/sync/reconnect";
import { isIPhone } from "./device";
import { errorMessage } from "./messages";

export const session = new Session();
export const sync = new SyncController(session);

const TRIED_KEY = "reconnect-at";
export const reconnect = new SilentReconnect(session, {
  hasToken: sync.hasToken,
  online: () => navigator.onLine,
  visible: () => document.visibilityState === "visible",
  lastTriedAt: () => Number(sessionStorage.getItem(TRIED_KEY) ?? 0),
  markTried: (at) => sessionStorage.setItem(TRIED_KEY, String(at)),
  depart: authorizeSilently,
  cancel: cancelSilent,
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session.getSnapshot().phase === "locked")
    void reconnect.attempt();
});

export const useSync = (): SyncSnapshot => useSyncExternalStore(sync.subscribe, sync.getSnapshot);

export const DRIVE_ERRORS = {
  auth: "接続の期限が切れました。つなぎ直してください。",
  missing: "Drive に保管庫が見つかりません。",
  retry: "Google Drive と通信できません。電波や接続を確かめて、もう一度試してください。",
  refused: "Google Drive に断られました。Drive の空き容量と、許可した権限を確かめてください。",
  local: "Drive の保管庫を取り込めませんでした。この端末の内容は変わっていません。",
} as const;

const OAUTH_MESSAGES: Record<OAuthErrorCode, string> = {
  superseded: "新しく開いた Google の画面で続けてください。",
  denied: "Google Drive への接続を取りやめました。",
  scope: "Drive の権限が許可されませんでした。同意画面で Google Drive の項目にチェックを入れてください。",
  state: "接続をやり直してください。前に開いた認可画面の応答だった可能性があります。",
  timeout: "接続が完了しませんでした。もう一度試してください。",
  failed: "Google から応答を受け取れませんでした。時間をおいて、もう一度試してください。",
};
/** Drive のファイルを開けないときの案内。直し方まで伝える（相手にファイルを差し替えられた場合にも出るため） */
const UNREADABLE =
  "Drive の保管庫を開けませんでした（形式が違う、壊れている、または大きすぎます）。この端末の内容は変わっていません。心当たりがなければ、「同期をやめる」で切ってからつなぎ直し、「この端末の保管庫を使う」を選ぶと、この端末の内容で置き直せます。";

/** 同期の失敗を、画面に出す文言にする。 */
export function syncErrorMessage(state: Pick<SyncSnapshot, "error" | "detail">): string | null {
  if (!state.error) return null;
  if (state.error !== "local") return DRIVE_ERRORS[state.error];
  if (state.detail === "retired-key") return errorMessage(new VaultError(state.detail));
  return isUnreadable(state.detail) ? UNREADABLE : DRIVE_ERRORS.local;
}

const isUnreadable = (code: VaultErrorCode | null): boolean =>
  code === "unsupported" || code === "too-large" || code === "not-kdbx" || code === "corrupt";

/** Drive につなぐ操作の失敗を、画面に出す文言にする。 */
export function connectMessage(e: unknown): string {
  if (e instanceof OAuthError) return OAUTH_MESSAGES[e.code];
  return e instanceof VaultError && isUnreadable(e.code) ? UNREADABLE : errorMessage(e);
}

/**
 * Drive に接続する。クリックの処理から直接呼ぶこと（別ウィンドウを開くため）。
 * iPhone では別ウィンドウとの受け渡しが確実でないので、画面全体を認可ページに移す。
 * 待っている間に押し直したら、前の呼び出しは何もせずに終わる。
 */
export async function connectDrive(selectAccount = false): Promise<void> {
  const popup = isIPhone ? null : authorizeInPopup(selectAccount);
  if (popup) {
    try {
      return await sync.connect(await popup);
    } catch (e) {
      if (e instanceof OAuthError && e.code === "superseded") return;
      throw e;
    }
  }
  await session.flush(); // ページを離れる前に、書き込みを終わらせる
  authorizeByRedirect(selectAccount);
}

window.addEventListener("online", () => void sync.sync());
