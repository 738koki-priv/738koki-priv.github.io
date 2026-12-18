/** アプリ全体で1つだけ持つもの。 */
import { useSyncExternalStore } from "react";
import { Session } from "../core/session/session";
import { SyncController, type SyncSnapshot } from "../core/sync/controller";
import {
  OAuthError,
  authorizeByRedirect,
  authorizeInPopup,
  authorizeSilently,
  cancelSilent,
} from "../core/sync/oauth";
import { SilentReconnect } from "../core/sync/reconnect";
import { isIPhone } from "./device";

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
