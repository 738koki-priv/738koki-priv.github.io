/**
 * 画面遷移。URL は変えず、History API の state だけで管理する。
 * M3 の OAuth の応答が URL のフラグメントで返るため、URL を使うと衝突する。
 */
import { useSyncExternalStore } from "react";
import type { ItemType } from "../core/vault/schema";

export type View =
  | { view: "list" }
  | { view: "detail"; id: string }
  | { view: "edit"; id: string | null; type?: ItemType }
  | { view: "history"; id: string }
  | { view: "generator" }
  | { view: "trash" }
  | { view: "import" }
  | { view: "settings" };

const LIST: View = { view: "list" };
let current: View = LIST;
let depth = 0;
let guard: (() => Promise<boolean>) | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((fn) => fn());
const write = (method: "pushState" | "replaceState") => history[method]({ nav: current, depth }, "");

window.addEventListener("popstate", (e) => {
  const state = e.state as { nav?: View; depth?: number } | null;
  if (guard) {
    const ask = guard;
    write("pushState"); // 編集中の画面に留まり、確認が取れてから戻る
    void ask().then((leave) => {
      if (!leave) return;
      guard = null;
      history.back();
    });
    return;
  }
  current = state?.nav ?? LIST;
  depth = state?.depth ?? 0;
  emit();
});

export const nav = {
  push(v: View): void {
    current = v;
    depth += 1;
    write("pushState");
    emit();
  },
  replace(v: View): void {
    current = v;
    write("replaceState");
    emit();
  },
  back(): void {
    if (depth > 0) history.back();
    else nav.replace(LIST);
  },
  reset(): void {
    guard = null;
    current = LIST;
    depth = 0;
    write("replaceState");
    emit();
  },
  /** 未保存の入力があるときに、離れてよいかを確かめる関数を登録する。 */
  setGuard(fn: (() => Promise<boolean>) | null): void {
    guard = fn;
  },
  /** 確認を挟んで別の画面へ移る。 */
  async leaveTo(go: () => void): Promise<void> {
    if (guard && !(await guard())) return;
    guard = null;
    go();
  },
};

export function useView(): View {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}
