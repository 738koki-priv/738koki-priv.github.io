/**
 * セキュリティレビュー（2026-12-16）S-04 の受け入れテスト。tests/e2e/ に置く。
 * 修正前（0.5.0）は失敗する。
 *
 * Service Worker は、承認済みの版にないパスを、ほかのキャッシュやネットワークから返してはならない。
 * index.html のほかのページには CSP が付かないので、返すと、検査していない内容がこの配信元で動く。
 */
import { rmSync, writeFileSync } from "node:fs";
import { createVault, expect, test } from "./helpers";

test.use({ serviceWorkers: "allow", strict: false });

test("承認済みの版にないパスは、ネットワークから取らない", async ({ page }) => {
  const extra = "dist/not-approved.html";
  try {
    await createVault(page);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    // 後から配信元に置かれたページ（承認済みの版には入っていない）
    writeFileSync(
      extra,
      '<!doctype html><title>x</title><p id="evil">network</p><script>window.ran = 1</script>',
    );

    const fetched = await page.evaluate(async () => {
      const r = await fetch("/not-approved.html", { cache: "reload" });
      return { status: r.status, body: await r.text() };
    });
    expect(fetched.status).toBe(404);
    expect(fetched.body).not.toContain("network");

    // 画面の遷移でも、そのページではなく、承認済みのアプリを返す
    await page.goto("/not-approved.html");
    await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();
    await expect(page.locator("#evil")).toHaveCount(0);
    expect(await page.evaluate(() => "ran" in window)).toBe(false);
  } finally {
    rmSync(extra, { force: true });
  }
});
