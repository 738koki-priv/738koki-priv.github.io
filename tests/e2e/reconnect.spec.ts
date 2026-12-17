/** ロック中の自動の再接続（D-36）。Google と Drive は模擬。 */
import type { BrowserContext, Page } from "@playwright/test";
import { FakeDrive } from "../fake-drive";
import { MASTER, addItem, createVault, expect, test, toList, unlock } from "./helpers";

test.use({ google: true });

const SCOPE = "https://www.googleapis.com/auth/drive.file";

interface Google {
  drive: FakeDrive;
  /** 認可の要求 */
  asked: URLSearchParams[];
  /** prompt=none に、トークンで答えるか、エラーで答えるか、答えないか */
  silent: "token" | "error" | "hang";
}

async function mockGoogle(context: BrowserContext): Promise<Google> {
  const google: Google = { drive: new FakeDrive(), asked: [], silent: "token" };
  await context.route("https://accounts.google.com/**", (route) => {
    const p = new URL(route.request().url()).searchParams;
    google.asked.push(p);
    const none = p.get("prompt") === "none";
    if (none && google.silent === "hang") return; // 応答しない
    const state = encodeURIComponent(p.get("state") ?? "");
    const answer =
      none && google.silent === "error"
        ? `error=interaction_required&state=${state}`
        : `state=${state}&access_token=token-1&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}`;
    return route.fulfill({
      contentType: "text/html",
      body: `<link rel="icon" href="data:,"><script>location.replace("http://localhost:4173/#${answer}")</script>`,
    });
  });
  await context.route("https://www.googleapis.com/**", async (route) => {
    const r = route.request();
    const reply = await google.drive.handle(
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
  return google;
}

const settings = (page: Page) => page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
const synced = (page: Page) => expect(page.getByText(/^同期済み/)).toBeAttached({ timeout: 15_000 });
const unconnected = (page: Page) => page.getByRole("button", { name: /^Drive 未接続/ });
const locked = (page: Page) => expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();

async function linkedVault(page: Page, google: Google): Promise<void> {
  await createVault(page);
  await settings(page);
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await page.getByRole("button", { name: "Drive に保存する" }).click();
  await synced(page);
  await expect.poll(() => google.drive.abouts).toBe(1);
  await page.goBack();
  expect(silentCount(google)).toBe(0);
}
const silentCount = (g: Google) => g.asked.filter((p) => p.get("prompt") === "none").length;

/** アプリを閉じて開き直す。sessionStorage は、ホーム画面のアプリと同じく引き継がれない */
async function reopen(page: Page): Promise<Page> {
  const next = await page.context().newPage();
  await page.close();
  await next.goto("/").catch(() => {}); // 読み込みの途中で Google に移ることがある
  return next;
}

test("開き直すと、ボタンを押さなくても、解錠の後に同期済みになる", async ({ page, context }) => {
  const google = await mockGoogle(context);
  await linkedVault(page, google);
  const next = await reopen(page);
  await locked(next);
  await expect.poll(() => silentCount(google)).toBe(1);
  const asked = google.asked.at(-1)!;
  expect(asked.get("login_hint")).toBe("me@example.com");
  expect(asked.get("state")).toMatch(/^silent\.[0-9a-f]{64}$/);
  await expect(next).toHaveURL("http://localhost:4173/");
  await locked(next);
  await expect(next.getByText("Google Drive につながりました")).toHaveCount(0);
  await unlock(next);
  await synced(next);
  expect(silentCount(google)).toBe(1);
});

test("失敗したら知らせずに止め、手動でつなぐと、また自動で試みる", async ({ page, context }) => {
  const google = await mockGoogle(context);
  await linkedVault(page, google);
  google.silent = "error";
  let app = await reopen(page);
  await expect.poll(() => silentCount(google)).toBe(1);
  await expect(app).toHaveURL("http://localhost:4173/");
  await locked(app);
  await expect(app.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(app.getByText(/Google|接続/)).toHaveCount(0);

  app = await reopen(app);
  await locked(app);
  await unlock(app);
  await expect(unconnected(app)).toBeVisible();
  expect(silentCount(google)).toBe(1);

  google.silent = "token";
  await unconnected(app).click();
  await synced(app);
  app = await reopen(app);
  await expect.poll(() => silentCount(google)).toBe(2);
  await expect(app).toHaveURL("http://localhost:4173/");
  await locked(app);
  await unlock(app);
  await synced(app);
});

test("設定をオフにした端末と、つながっていない端末では、Google に移らない", async ({ page, context }) => {
  const google = await mockGoogle(context);
  await linkedVault(page, google);
  await settings(page);
  await page.getByLabel("ロック中に自動でつなぎ直す").selectOption({ label: "しない" });
  let app = await reopen(page);
  await unlock(app);
  await expect(unconnected(app)).toBeVisible();

  await settings(app);
  await app.getByLabel("ロック中に自動でつなぎ直す").selectOption({ label: "する" });
  await app.getByRole("button", { name: "同期をやめる" }).click();
  await app.getByRole("dialog").getByRole("button", { name: "同期をやめる" }).click();
  await expect(app.getByText(/^この端末のみに保存/)).toBeAttached();
  app = await reopen(app);
  await unlock(app);
  await expect(app.getByText(/^この端末のみに保存/)).toBeAttached();
  expect(silentCount(google)).toBe(0);
});

test("Google が答えないときは、ロック画面から開けて、開いた後に移らない", async ({ page, context }) => {
  const google = await mockGoogle(context);
  await linkedVault(page, google);
  google.silent = "hang";
  const next = await context.newPage();
  // 移動の応答を待っている間は、外からページを操作できないので、ページの中から入力して開く
  await next.addInitScript((master) => {
    const timer = setInterval(() => {
      const input = document.querySelector<HTMLInputElement>("main input");
      const open = [...document.querySelectorAll("button")].find((b) => b.textContent === "開く");
      if (!input || !open) return;
      if (open.disabled) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, master);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        open.click();
        clearInterval(timer);
      }
    }, 100);
  }, MASTER);
  await page.close();
  await next.goto("/").catch(() => {});
  await expect(unconnected(next)).toBeVisible({ timeout: 15_000 });
  expect(silentCount(google)).toBe(1);
  await addItem(next, "Wi-Fi", { "呼び名（必須）": "開いた後に追加" });
  await toList(next);
  expect(next.url()).toBe("http://localhost:4173/");
  await expect(next.locator("[data-item-row]")).toHaveCount(1);
});

test("認可の別ウィンドウを閉じても、すぐに押し直せる", async ({ page, context, isMobile }) => {
  test.skip(!!isMobile, "別ウィンドウは PC だけ");
  const google = await mockGoogle(context);
  await createVault(page);
  // 1回目は、同意画面が出たままになる
  const consent = { contentType: "text/html", body: `<link rel="icon" href="data:,">同意画面` };
  await context.route("https://accounts.google.com/**", (route) => route.fulfill(consent), { times: 1 });
  await settings(page);
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "Google Drive につなぐ" }).click();
  await expect(page.getByText("Google の画面で続けてください。")).toBeVisible();
  await (await popup).close();
  await page.getByRole("button", { name: "Google の画面をもう一度開く" }).click();
  await expect(page.getByRole("button", { name: "Drive に保存する" })).toBeVisible();
  await expect(page.getByText("新しく開いた Google の画面で")).toHaveCount(0);
  await expect(page.getByText("Google の画面で続けてください。")).toHaveCount(0);
  expect(google.asked).toHaveLength(1);
});
