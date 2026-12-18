import type { Browser, BrowserContext, Page } from "@playwright/test";
import { FakeDrive } from "../fake-drive";
import { MASTER, addItem, createVault, expect, test, toList, unlock } from "./helpers";

test.use({ google: true });

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Google の認可画面と Drive API を、この文脈の中だけで置き換える。 */
async function mockGoogle(context: BrowserContext, drive: FakeDrive, deny = false): Promise<string[]> {
  const asked: string[] = [];
  await context.route("https://accounts.google.com/**", (route) => {
    const p = new URL(route.request().url()).searchParams;
    asked.push(route.request().url());
    const state = encodeURIComponent(p.get("state") ?? "");
    const answer = deny
      ? `error=access_denied&state=${state}`
      : `state=${state}&access_token=token-1&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}`;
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
  return asked;
}

const settings = (page: Page) => page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
const synced = (page: Page) => expect(page.getByText(/^同期済み/)).toBeAttached({ timeout: 15_000 });
const rows = (page: Page) => page.locator("[data-item-row]");

async function connectAndStore(page: Page): Promise<void> {
  await settings(page);
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await page.getByRole("button", { name: "Drive に保存する" }).click();
  await synced(page);
  await page.goBack();
}

async function secondDevice(browser: Browser, drive: FakeDrive): Promise<Page> {
  const context = await browser.newContext({
    baseURL: "http://localhost:4173",
    viewport: { width: 1280, height: 800 },
  });
  await mockGoogle(context, drive);
  const page = await context.newPage();
  await page.goto("/");
  return page;
}

test("つないで保存し、2台目で開き、双方の変更がそろう", async ({ page, context, browser }) => {
  const drive = new FakeDrive();
  const asked = await mockGoogle(context, drive);
  await createVault(page);
  await addItem(page, "Web ログイン", { "サービス名（必須）": "1台目" });
  await toList(page);
  await connectAndStore(page);
  expect(new URL(asked[0]!).searchParams.get("scope")).toBe(SCOPE);
  expect(context.pages()).toHaveLength(1); // 認可の別ウィンドウは自動で閉じる
  expect(Buffer.from([...drive.files.values()][0]!.bytes).toString("latin1")).not.toContain("1台目");

  const other = await secondDevice(browser, drive);
  await other.getByRole("button", { name: "Google Drive の保管庫を開く" }).click();
  await other.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await other.getByLabel("マスターパスワード", { exact: true }).fill(MASTER);
  await other.getByRole("button", { name: "開く", exact: true }).click();
  await expect(rows(other)).toContainText("1台目");
  await addItem(other, "Web ログイン", { "サービス名（必須）": "2台目" });
  await synced(other);

  await page.getByRole("button", { name: /^同期済み/ }).click();
  await expect(rows(page)).toHaveCount(2);
  await other.context().close();
});

test("トークンを URL・ストレージに残さない", async ({ page, context }) => {
  await mockGoogle(context, new FakeDrive());
  await createVault(page);
  await connectAndStore(page);
  const left = await page.evaluate(async () => {
    const all = await new Promise<unknown[]>((resolve) => {
      const open = indexedDB.open("vault");
      open.onsuccess = () => {
        const get = open.result.transaction("kv").objectStore("kv").getAll();
        get.onsuccess = () => resolve(get.result);
      };
    });
    return JSON.stringify([
      location.href,
      { ...sessionStorage },
      { ...localStorage },
      document.cookie,
      history.state,
      all,
    ]);
  });
  expect(left).not.toContain("token-1");
  expect(left).not.toContain("access_token");
});

test("iPhone では画面全体で認可し、戻って開いた後に続きから同期する", async ({ browser }) => {
  const drive = new FakeDrive();
  const context = await browser.newContext({
    baseURL: "http://localhost:4173",
    userAgent: IPHONE,
    viewport: { width: 390, height: 844 },
  });
  await mockGoogle(context, drive);
  const page = await context.newPage();
  await createVault(page);
  await settings(page);
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await expect(page.getByText("Google Drive につながりました。開くと同期します。")).toBeVisible();
  expect(page.url()).toBe("http://localhost:4173/");
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  await unlock(page);
  await page.getByRole("button", { name: "Drive に保存する" }).click();
  await synced(page);
  expect(drive.files.size).toBe(1);
  await context.close();
});

test("身に覚えのない応答のトークンは使わない", async ({ page, context }) => {
  const drive = new FakeDrive();
  await mockGoogle(context, drive);
  await createVault(page);
  await page.goto("about:blank");
  await page.goto(
    `/#state=redirect.evil&access_token=token-1&expires_in=3599&scope=${encodeURIComponent(SCOPE)}`,
  );
  await expect(page.getByText("接続をやり直してください")).toBeVisible();
  expect(page.url()).toBe("http://localhost:4173/");
  await unlock(page);
  await expect(page.getByText(/^この端末のみに保存/)).toBeAttached();
  expect(drive.log).toEqual([]);
});

test("別の保管庫を持つ端末は、パスワードを確かめてからまとめる", async ({ page, context, browser }) => {
  const drive = new FakeDrive();
  await mockGoogle(context, drive);
  await createVault(page);
  await addItem(page, "Wi-Fi", { "呼び名（必須）": "共有元" });
  await toList(page);
  await connectAndStore(page);

  const other = await secondDevice(browser, drive);
  await other.getByRole("button", { name: "新しく作る" }).click();
  const mine = "a completely different one";
  await other.getByLabel("マスターパスワード", { exact: true }).fill(mine);
  await other.getByLabel("もう一度入力", { exact: true }).fill(mine);
  await other.getByRole("button", { name: "次へ" }).click();
  await other.getByRole("checkbox").check();
  await other.getByRole("button", { name: "保管庫を作る" }).click();
  await addItem(other, "Wi-Fi", { "呼び名（必須）": "もう一方" });
  await settings(other);
  await other.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await other.getByRole("button", { name: "つなぐ", exact: true }).click();
  await other.getByLabel("Drive 側のマスターパスワード", { exact: true }).fill("wrong password!!");
  await other.getByRole("button", { name: "続ける" }).click();
  await expect(other.getByRole("alert")).toContainText("パスワードが違います");
  await other.getByLabel("Drive 側のマスターパスワード", { exact: true }).fill(MASTER);
  await other.getByRole("button", { name: "続ける" }).click();
  const confirm = other.getByRole("dialog");
  await expect(confirm).toContainText("この端末のマスターパスワードを変えますか");
  await confirm.getByRole("button", { name: "変える" }).click();
  await expect(rows(other)).toHaveCount(2);
  await synced(other);
  await page.getByRole("button", { name: /^同期済み/ }).click();
  await expect(rows(page)).toHaveCount(2);
  await other.context().close();
});

test("パスワードを変える確認は取りやめられ、選び直せる。知らないパスワードは、定期の同期では受け入れない", async ({
  page,
  context,
  browser,
}) => {
  const drive = new FakeDrive();
  await mockGoogle(context, drive);
  await createVault(page);
  await addItem(page, "Wi-Fi", { "呼び名（必須）": "共有元" });
  await toList(page);
  await connectAndStore(page);

  const other = await secondDevice(browser, drive);
  await other.getByRole("button", { name: "新しく作る" }).click();
  const mine = "a completely different one";
  await other.getByLabel("マスターパスワード", { exact: true }).fill(mine);
  await other.getByLabel("もう一度入力", { exact: true }).fill(mine);
  await other.getByRole("button", { name: "次へ" }).click();
  await other.getByRole("checkbox").check();
  await other.getByRole("button", { name: "保管庫を作る" }).click();
  await addItem(other, "Wi-Fi", { "呼び名（必須）": "もう一方" });
  await settings(other);
  await other.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await other.getByRole("button", { name: "つなぐ", exact: true }).click();
  const driveSide = (p: Page) => p.getByLabel("Drive 側のマスターパスワード", { exact: true });
  await driveSide(other).fill(MASTER);
  await other.getByRole("button", { name: "続ける" }).click();
  const dialog = other.getByRole("dialog");
  await expect(dialog).toContainText("この端末のマスターパスワードを変えますか");
  await dialog.getByRole("button", { name: "やめる" }).click();
  await expect(driveSide(other)).toHaveValue("");
  await expect(other.getByRole("alert")).toHaveCount(0);

  await other.getByRole("button", { name: "選び直す" }).click();
  await other.getByRole("radio", { name: /^この端末の保管庫を使う/ }).check();
  await other.getByRole("button", { name: "つなぐ", exact: true }).click();
  await dialog.getByRole("button", { name: "置き換える" }).click();
  await synced(other);

  await page.getByRole("button", { name: /^同期済み/ }).click();
  await driveSide(page).fill(mine);
  await page.getByRole("button", { name: "続ける" }).click();
  await expect(page.getByRole("alert")).toContainText("使ったことのないマスターパスワード");
  await expect(rows(page)).toHaveText(/共有元/);
  await other.context().close();
});

test("断られたときと、同期をやめたときの表示", async ({ page, context }) => {
  const drive = new FakeDrive();
  await mockGoogle(context, drive, true);
  await createVault(page);
  await settings(page);
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await expect(page.getByText("Google Drive への接続を取りやめました")).toBeVisible();
  await context.unrouteAll();
  await mockGoogle(context, drive);
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await page.getByRole("button", { name: "Drive に保存する" }).click();
  await synced(page);
  await page.getByRole("button", { name: "同期をやめる" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "同期をやめる" }).click();
  await expect(page.getByText(/^この端末のみに保存/)).toBeAttached();
  expect(drive.files.size).toBe(1);
});
