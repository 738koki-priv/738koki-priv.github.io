/**
 * セキュリティレビュー（2026-12-16）S-02 の受け入れテスト（画面）。tests/e2e/ に置く。
 * 修正前（0.5.0）は失敗する。
 *
 * Drive の保管庫が前の版に戻されたとき、この端末の項目が消えず、何が起きたかを画面で知らせること。
 */
import type { BrowserContext, Page } from "@playwright/test";
import { FakeDrive } from "../fake-drive";
import { addItem, createVault, expect, test, toList } from "./helpers";

test.use({ google: true });

const SCOPE = "https://www.googleapis.com/auth/drive.file";

/** drive-sync.spec.ts と同じ、Google の認可画面と Drive API の模型 */
async function mockGoogle(context: BrowserContext, drive: FakeDrive): Promise<void> {
  await context.route("https://accounts.google.com/**", (route) => {
    const state = encodeURIComponent(new URL(route.request().url()).searchParams.get("state") ?? "");
    const answer = `state=${state}&access_token=token-1&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}`;
    return route.fulfill({
      contentType: "text/html",
      body: `<link rel="icon" href="data:,"><script>location.replace("http://localhost:4173/#${answer}")</script>`,
    });
  });
  await context.route("https://www.googleapis.com/**", async (route) => {
    const r = route.request();
    const reply = await drive.handle(
      r.method(),
      r.url(),
      r.headers()["authorization"] ?? null,
      new Uint8Array(r.postDataBuffer() ?? []),
    );
    await route.fulfill({
      status: reply.status,
      headers: { "Access-Control-Allow-Origin": "*" },
      contentType: "application/json",
      body: Buffer.from(reply.body),
    });
  });
}

const synced = (page: Page) => expect(page.getByText(/^同期済み/)).toBeAttached({ timeout: 15_000 });

test("Drive の保管庫が前の版に戻されても項目を失わず、起きたことを知らせる", async ({ page, context }) => {
  const drive = new FakeDrive();
  await mockGoogle(context, drive);
  await createVault(page);
  await addItem(page, "Web ログイン", { "サービス名（必須）": "はじめの項目" });
  await toList(page);
  await page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await page.getByRole("button", { name: "Drive に保存する" }).click();
  await synced(page);
  await page.goBack();

  const [id, file] = [...drive.files.entries()][0]!;
  const old = file.bytes.slice();
  await addItem(page, "Web ログイン", { "サービス名（必須）": "後から入れた項目" });
  await toList(page);
  await synced(page);

  drive.put(old, id); // Drive の「版を管理」で前の版に戻したのと同じ
  await page.getByRole("button", { name: /^同期済み/ }).click();

  const notice = page.getByRole("alert").filter({ hasText: "この端末の内容の一部がありませんでした" });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-item-row]")).toHaveCount(2);
  await synced(page);
  await notice.getByRole("button", { name: "分かりました" }).click();
  await expect(notice).toHaveCount(0);
  // 写しが残っていて、設定から戻せる
  await page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
  await expect(page.getByRole("button", { name: "この時点に戻す" })).toHaveCount(1);
});
