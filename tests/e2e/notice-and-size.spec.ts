import type { Page } from "@playwright/test";
import { MASTER, createVault, expect, test, unlock } from "./helpers";

/** 同期の知らせは、アプリを開き直しても、閉じるまで残る。 */
test("同期の知らせが、開き直しても閉じるまで残る", async ({ page }) => {
  await createVault(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("vault", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("kv", "readwrite");
          tx.objectStore("kv").put("old-password", "notice");
          tx.oncomplete = () => (open.result.close(), resolve());
        };
      }),
  );
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "前のマスターパスワードのものに戻されていました" });
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await unlock(page);
    await expect(notice).toBeVisible();
  }
  await notice.getByRole("button", { name: "分かりました" }).click();
  await expect(notice).toHaveCount(0);
  // 画面からは先に消える。端末への書き込みが終わるのを待ってから、開き直す
  await expect.poll(() => savedNotice(page)).toBeUndefined();
  await page.reload();
  await unlock(page);
  await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("大きすぎるファイルは、選んだ時点で断る", async ({ page }) => {
  const big = {
    name: "big.kdbx",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(32 * 1024 * 1024 + 1),
  };
  const refused = page.getByRole("alert").filter({ hasText: "ファイルが大きすぎる" });

  await page.goto("/");
  await page.getByRole("button", { name: ".kdbx ファイルを開く" }).click();
  await page.getByLabel(".kdbx ファイル", { exact: true }).setInputFiles(big);
  await expect(refused).toBeVisible();
  await page.getByLabel("そのファイルのマスターパスワード", { exact: true }).fill(MASTER);
  await expect(page.getByRole("button", { name: "読み込む" })).toBeDisabled();

  await createVault(page);
  await page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
  await page.getByLabel(".kdbx ファイル", { exact: true }).setInputFiles(big);
  await expect(refused).toBeVisible();
  await expect(page.getByRole("button", { name: "復元する" })).toHaveCount(0);
});

/** 端末に保存してある知らせ */
function savedNotice(page: Page): Promise<unknown> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("vault", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("kv").objectStore("kv").get("notice");
          get.onsuccess = () => (open.result.close(), resolve(get.result));
          get.onerror = () => reject(get.error);
        };
      }),
  );
}
