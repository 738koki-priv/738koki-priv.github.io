/**
 * コピーと、時間がたった後の消去。
 * クリップボードはアプリが前面にないと書き込めず、Safari では利用者の操作も要る。
 * 失敗したら、前面に戻った時点と、その後の最初の操作でもう一度消す。
 */
let timer: ReturnType<typeof setTimeout> | undefined;
/** このアプリがコピーした値が、まだ残っている可能性がある */
let held = false;
let due = false;

export async function copySecurely(text: string, clearAfterSeconds: number): Promise<void> {
  clearTimeout(timer);
  due = false;
  await navigator.clipboard.writeText(text);
  held = true;
  if (clearAfterSeconds > 0) timer = setTimeout(() => void clearClipboard(), clearAfterSeconds * 1000);
}

export async function clearClipboard(): Promise<void> {
  if (!held) return;
  clearTimeout(timer);
  due = true;
  try {
    await navigator.clipboard.writeText("");
    held = due = false;
  } catch {
    // 前面に戻ったときか、次の操作で再試行する
  }
}

const retry = () => {
  if (due && document.visibilityState === "visible") void clearClipboard();
};
window.addEventListener("focus", retry);
document.addEventListener("visibilitychange", retry);
for (const type of ["click", "keydown"] as const) {
  document.addEventListener(
    type,
    (e) => {
      // コピーボタンなら、新しい値で上書きされるので消さなくてよい
      if (!(e.target instanceof Element && e.target.closest("[data-copy]"))) retry();
    },
    true,
  );
}
