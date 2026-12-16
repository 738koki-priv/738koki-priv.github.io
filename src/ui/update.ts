/**
 * Service Worker の登録と、新しい版の案内。
 * どの版を表示するかは Service Worker が記録していて、「更新する」を押すまで変わらない（仕様8節）。
 */
import { useSyncExternalStore } from "react";

const CHECK_EVERY_MS = 60 * 60_000;
let ready = false;
const listeners = new Set<() => void>();

export function startUpdates(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const { serviceWorker } = navigator;
  serviceWorker.addEventListener("message", (e: MessageEvent<{ update?: boolean; activated?: boolean }>) => {
    if (e.data.activated) location.reload();
    if (e.data.update === undefined) return;
    ready = e.data.update;
    listeners.forEach((fn) => fn());
  });
  serviceWorker.startMessages();
  void serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then(async (registration) => {
      // 前に開いたときに届いていて、まだ承認していない版がないかを尋ねる
      (await serviceWorker.ready).active?.postMessage("status");
      let last = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible" || Date.now() - last < CHECK_EVERY_MS) return;
        last = Date.now();
        void registration.update().catch(() => {});
      });
    })
    .catch(() => {}); // 登録できなくても、つながっている間は使える
}

export const useUpdateReady = (): boolean =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => ready,
  );

/** 新しい版を承認する。Service Worker が切り替え終わると、画面を開き直す。 */
export function applyUpdate(): void {
  void navigator.serviceWorker.ready.then((r) => r.active?.postMessage("activate"));
}
