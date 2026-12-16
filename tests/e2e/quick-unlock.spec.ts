import type { CDPSession, Page } from "@playwright/test";
import { MASTER, createVault, expect, test, unlock } from "./helpers";

/** Chromium の仮想認証器で、PRF に対応した端末内の認証器を再現する。 */
async function addAuthenticator(page: Page, hasPrf = true): Promise<{ cdp: CDPSession; id: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });
  return { cdp, id: authenticatorId };
}

const quickButton = (page: Page) =>
  page.getByRole("button", { name: /(Windows Hello|Touch ID|本人確認) で開く/ });
const lock = (page: Page) =>
  page
    .getByRole("button", { name: /^ロック/ })
    .filter({ visible: true })
    .click();
const empty = (page: Page) => page.getByRole("heading", { name: "まだ項目がありません" });

async function register(page: Page): Promise<void> {
  await page.getByRole("button", { name: "登録する", exact: true }).click();
  await expect(page.getByText(/次から .+ で開けます/)).toBeVisible();
}

test("登録、解錠、再読み込み後の解錠", async ({ page }) => {
  const { cdp, id } = await addAuthenticator(page);
  await createVault(page);
  await register(page);
  await expect(page.getByRole("button", { name: "登録する", exact: true })).toHaveCount(0);
  expect((await cdp.send("WebAuthn.getCredentials", { authenticatorId: id })).credentials).toHaveLength(1);

  // ほかの端末（QR コード）に頼らず、この端末のパスキーだけを求める
  await page.evaluate(() => {
    const original = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (o) => {
      document.documentElement.dataset["asked"] = JSON.stringify(
        o?.publicKey?.allowCredentials?.map((c) => c.transports),
      );
      return original(o);
    };
  });
  await lock(page);
  await quickButton(page).click();
  await expect(empty(page)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-asked", '[["internal"]]');

  await page.reload();
  await quickButton(page).click();
  await expect(empty(page)).toBeVisible();

  // マスターパスワードで開く導線は常にある
  await lock(page);
  await page.getByRole("button", { name: "マスターパスワードで開く" }).click();
  await unlock(page);
  await expect(empty(page)).toBeVisible();
});

test("保存されるデータに、鍵もパスワードも含まれない", async ({ page }) => {
  await addAuthenticator(page);
  await createVault(page);
  await register(page);
  const stored = await page.evaluate(
    () =>
      new Promise<Record<string, unknown>>((resolve) => {
        const open = indexedDB.open("vault");
        open.onsuccess = () => {
          const get = open.result.transaction("kv").objectStore("kv").get("quick-unlock");
          get.onsuccess = () => resolve({ ...get.result, size: get.result.ciphertext.byteLength });
        };
      }),
  );
  expect(Object.keys(stored).sort()).toEqual(
    ["ciphertext", "createdAt", "credentialId", "iv", "masterAt", "prfSalt", "size", "version"].sort(),
  );
  expect(stored["size"]).toBe(48);
  expect(JSON.stringify(stored)).not.toContain(MASTER);
});

test("3回続けて失敗すると、マスターパスワードに切り替わる", async ({ page }) => {
  await addAuthenticator(page);
  await createVault(page);
  await register(page);
  await lock(page);
  await page.evaluate(() => {
    navigator.credentials.get = () => Promise.reject(new DOMException("", "NotAllowedError"));
  });
  for (let i = 0; i < 2; i++) {
    await quickButton(page).click();
    await expect(page.getByRole("alert")).toContainText("本人確認が完了しませんでした");
    await expect(quickButton(page)).toBeEnabled();
  }
  await quickButton(page).click();
  await expect(page.getByText("3回続けて完了しなかったため")).toBeVisible();
  await expect(quickButton(page)).toHaveCount(0);
  await unlock(page);
  await expect(empty(page)).toBeVisible();
});

test("クイック解錠用データが消えたら、復旧後に再登録を案内する", async ({ page }) => {
  await addAuthenticator(page);
  await createVault(page);
  await register(page);
  await lock(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("vault");
        open.onsuccess = () => {
          const tx = open.result.transaction("kv", "readwrite");
          tx.objectStore("kv").delete("quick-unlock");
          tx.oncomplete = () => (open.result.close(), resolve());
        };
      }),
  );
  await quickButton(page).click();
  await expect(page.getByRole("alert")).toContainText("登録が使えなくなった");
  await unlock(page);
  await register(page);
  await lock(page);
  await quickButton(page).click();
  await expect(empty(page)).toBeVisible();
});

test("30日たつとマスターパスワードを求める", async ({ page }) => {
  await page.clock.install();
  await addAuthenticator(page);
  await createVault(page);
  await register(page);
  await lock(page);
  await page.clock.setFixedTime(Date.now() + 30 * 86_400_000 + 60_000);
  await page.reload();
  await expect(page.getByText("30日に一度はマスターパスワードで開きます")).toBeVisible();
  await expect(quickButton(page)).toHaveCount(0);
});

test("PRF に対応しない認証器では登録を中止する", async ({ page }) => {
  await addAuthenticator(page, false);
  await createVault(page);
  await page.getByRole("button", { name: "登録する", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("この環境では使えません");
  await lock(page);
  await expect(quickButton(page)).toHaveCount(0);
});

test("設定から解除でき、認証器がない環境では案内しない", async ({ page }) => {
  await createVault(page);
  await expect(page.getByRole("button", { name: "登録する", exact: true })).toHaveCount(0);
  await addAuthenticator(page);
  await page.reload();
  await unlock(page);
  await register(page);
  await page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "解除する" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "解除する" }).click();
  await expect(page.getByText("解除しました", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await lock(page);
  await expect(quickButton(page)).toHaveCount(0);
});
