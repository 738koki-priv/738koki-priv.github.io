import { expect, test as base, type Page } from "@playwright/test";

export const MASTER = "correct horse battery staple";

/** 画面のエラーと CSP 違反が1つでもあれば失敗させる。 */
export const test = base.extend<{ problems: string[]; google: boolean; strict: boolean }>({
  /** 模擬の Google への通信を許す */
  google: [false, { option: true }],
  /** 画面のエラーを失敗とみなす。わざと違反を起こすテストでは外す */
  strict: [true, { option: true }],
  problems: [
    async ({ page, google, strict }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(e.message));
      page.on("console", (m) => {
        if (m.text() === "Service Worker registration blocked by Playwright") return;
        if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
      });
      page.on("request", (r) => {
        if (google && /^https:\/\/(accounts\.google\.com|www\.googleapis\.com)\//.test(r.url())) return;
        if (!/^(http:\/\/localhost:4173|blob:|data:)/.test(r.url()))
          problems.push(`外部への通信: ${r.url()}`);
      });
      await use(problems);
      if (strict) expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function createVault(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "新しく作る" }).click();
  await page.getByLabel("マスターパスワード", { exact: true }).fill(MASTER);
  await page.getByLabel("もう一度入力", { exact: true }).fill(MASTER);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "保管庫を作る" }).click();
  await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
}

export async function addItem(page: Page, type: string, values: Record<string, string>): Promise<void> {
  await page
    .getByRole("button", { name: /^(追加|項目を追加)$/ })
    .filter({ visible: true })
    .click();
  await page.getByRole("main").getByRole("button", { name: type, exact: true }).click();
  for (const [label, value] of Object.entries(values))
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("#item-title")).toBeVisible();
}

export const saved = (page: Page) => expect(page.getByText(/この端末のみに保存/)).toBeAttached();

export async function unlock(page: Page, password = MASTER): Promise<void> {
  await page.getByLabel("マスターパスワード", { exact: true }).fill(password);
  await page.getByRole("button", { name: "開く", exact: true }).click();
}

export async function toList(page: Page): Promise<void> {
  const back = page.getByRole("button", { name: "一覧に戻る" });
  if (await back.isVisible()) await back.click();
}
