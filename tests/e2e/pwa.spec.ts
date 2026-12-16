import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { addItem, createVault, expect, saved, test, toList, unlock } from "./helpers";

test.use({ serviceWorkers: "allow" });
test.describe.configure({ mode: "serial" });

const controlled = (page: Page) =>
  expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

test("オフラインでも開いて、閲覧と編集ができる", async ({ page, context }) => {
  await createVault(page);
  await controlled(page);
  await addItem(page, "Wi-Fi", { "呼び名（必須）": "自宅" });
  await toList(page);
  await saved(page);
  await context.setOffline(true);
  await page.reload();
  await unlock(page);
  await page.locator("[data-item-row]", { hasText: "自宅" }).click();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByLabel("SSID").fill("offline");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("dd").filter({ hasText: "offline" })).toBeVisible();

  // キャッシュにあるのは、アプリ本体の静的ファイルだけ
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const keys = await Promise.all(names.map(async (n) => (await caches.open(n)).keys()));
    return { names, paths: keys.flat().map((r) => new URL(r.url).pathname) };
  });
  expect(cached.names).toHaveLength(1);
  expect(cached.paths).toContain("/index.html");
  expect(cached.paths.every((p) => /^\/(index\.html|assets\/.+|.+\.(png|svg|webmanifest))$/.test(p))).toBe(
    true,
  );
});

test("新しい版は、利用者が選ぶまで切り替えない", async ({ page }) => {
  const original = readFileSync("dist/sw.js", "utf8");
  try {
    await createVault(page);
    await controlled(page);
    writeFileSync("dist/sw.js", original.replace(/VERSION = "\w+"/, 'VERSION = "next"'));
    await page.reload();
    await expect(page.getByText("新しい版があります")).toBeVisible();
    expect(await page.evaluate(() => caches.keys())).toHaveLength(2);
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "更新する" }).click();
    await reloaded;
    await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["app-next"]);
    await expect(page.getByText("新しい版があります")).toHaveCount(0);
    await unlock(page);
    await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
  } finally {
    writeFileSync("dist/sw.js", original);
  }
});

test("中身が一覧と合わない版は入れない", async ({ page }) => {
  const original = readFileSync("dist/sw.js", "utf8");
  try {
    await createVault(page);
    await controlled(page);
    writeFileSync(
      "dist/sw.js",
      original
        .replace(/VERSION = "\w+"/, 'VERSION = "broken"')
        .replace(/("\/index\.html","sha256-)..../, "$1AAAA"),
    );
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update().catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      return { waiting: !!registration.waiting, controlled: !!navigator.serviceWorker.controller };
    });
    expect(state).toEqual({ waiting: false, controlled: true });
  } finally {
    writeFileSync("dist/sw.js", original);
  }
});
