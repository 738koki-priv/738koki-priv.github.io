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
  expect(cached.names.filter((n) => n !== "state")).toHaveLength(1);
  expect(cached.paths).toContain("/index.html");
  expect(
    cached.paths.every((p) => /^\/(approved|index\.html|assets\/.+|.+\.(png|svg|webmanifest))$/.test(p)),
  ).toBe(true);
});

test("新しい版は、閉じて開き直しても、利用者が選ぶまで切り替えない", async ({ context, page }) => {
  const original = readFileSync("dist/sw.js", "utf8");
  const notice = (p: Page) => p.getByText("新しい版があります");
  const approved = (p: Page) =>
    p.evaluate(async () => (await (await caches.open("state")).match("/approved"))!.text());
  let current = page;
  const reopen = async () => {
    const next = await context.newPage();
    await current.close();
    await next.goto("/");
    current = next;
  };
  try {
    await createVault(page);
    await controlled(page);
    const first = await approved(page);
    expect(await page.evaluate(() => caches.keys())).toHaveLength(2);
    writeFileSync("dist/sw.js", original.replace(/VERSION = "\w+"/, 'VERSION = "next"'));
    await page.reload();
    await expect(notice(page)).toBeVisible();
    await page.close(); // 押さずに、すべて閉じる
    await new Promise((r) => setTimeout(r, 1000));
    current = await context.newPage();
    await current.goto("/");
    for (let i = 0; i < 2; i++) {
      await expect(notice(current)).toBeVisible();
      expect(await approved(current)).toBe(first);
      await reopen();
    }
    const cdp = await context.newCDPSession(current);
    await cdp.send("Page.reload", { ignoreCache: true }); // 強制再読み込み
    await expect(notice(current)).toBeVisible();

    const reloaded = current.waitForEvent("load");
    await current.getByRole("button", { name: "更新する" }).click();
    await reloaded;
    await expect(current.getByRole("heading", { name: "ロック中" })).toBeVisible();
    await expect.poll(() => approved(current)).toBe("app-next");
    expect((await current.evaluate(() => caches.keys())).sort()).toEqual(["app-next", "state"]);
    await reopen();
    await unlock(current);
    await expect(current.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
    await expect(notice(current)).toHaveCount(0);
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
