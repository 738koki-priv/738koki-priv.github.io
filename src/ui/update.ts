/** Service Worker の登録と、新しい版の検出。切り替えは利用者が選んだときだけ行う（仕様8節）。 */
import { useSyncExternalStore } from "react";

const CHECK_EVERY_MS = 60 * 60_000;
let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const found = (worker: ServiceWorker | null) => {
  waiting = worker;
  listeners.forEach((fn) => fn());
};

export function startUpdates(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((registration) => {
      const inspect = (worker: ServiceWorker | null) => {
        // 最初の登録では、まだ古い版がないので知らせない
        if (worker?.state === "installed" && navigator.serviceWorker.controller) found(worker);
      };
      inspect(registration.waiting);
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => inspect(worker));
      });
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
    () => waiting !== null,
  );

/** 新しい版に切り替えて再読み込みする。 */
export function applyUpdate(): void {
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  waiting?.postMessage("activate");
}
