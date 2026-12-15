import { readFileSync } from "node:fs";
import { MASTER, addItem, createVault, expect, saved, test, toList, unlock } from "./helpers";

const clip = (page: import("@playwright/test").Page) => page.evaluate(() => navigator.clipboard.readText());

test("作成、登録、ロック、解錠、編集、消去、復元", async ({ page }) => {
  await createVault(page);
  await addItem(page, "Web ログイン", {
    "サービス名（必須）": "GitHub",
    "ユーザー名・メール": "k@example.jp",
    パスワード: "s3cret-Pa55",
    URL: "github.com",
  });
  await expect(page.getByText("s3cret-Pa55")).toHaveCount(0);
  await page.getByRole("button", { name: "パスワードを表示" }).click();
  await expect(page.locator("dd").filter({ hasText: "s3cret-Pa55" })).toBeVisible();
  await page.getByRole("button", { name: "パスワードをコピー" }).click();
  await expect(page.getByText("コピーしました（30秒後に消去）")).toBeVisible();
  expect(await clip(page)).toBe("s3cret-Pa55");
  await expect(page.getByRole("link", { name: "URLを開く" })).toHaveAttribute("rel", "noopener noreferrer");

  // 編集
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByLabel("ユーザー名・メール").fill("new@example.jp");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("dd").filter({ hasText: "new@example.jp" })).toBeVisible();
  await toList(page);
  await saved(page);

  // ロックすると中身もクリップボードも消える
  await page
    .getByRole("button", { name: /^ロック/ })
    .filter({ visible: true })
    .click();
  await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();
  await expect(page.getByText("GitHub")).toHaveCount(0);
  await expect.poll(() => clip(page)).toBe("");

  await unlock(page, "wrong password!!");
  await expect(page.getByRole("alert")).toContainText("パスワードが違います");
  await unlock(page);
  await page.locator("[data-item-row]", { hasText: "GitHub" }).click();

  // 消去と復元
  await page.getByRole("button", { name: "消去", exact: true }).click();
  await expect(page.locator("[data-item-row]")).toHaveCount(0);
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.locator("[data-item-row]")).toHaveCount(1);
  await saved(page);

  // 再読み込みすると必ずロックされ、内容は残っている
  await page.reload();
  await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();
  await unlock(page);
  await expect(page.locator("[data-item-row]")).toContainText("new@example.jp");
});

test(".kdbx の書き出し、初期化、読み込み", async ({ page }) => {
  await createVault(page);
  await addItem(page, "クレジットカード", {
    "カード名（必須）": "メインカード",
    カード番号: "4111 1111 1111 1111",
  });
  await page.getByRole("button", { name: "カード番号をコピー" }).click();
  await expect.poll(() => clip(page)).toBe("4111111111111111");
  await toList(page);
  await saved(page);
  await page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: ".kdbx を書き出す" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^vault-\d{8}-\d{4}\.kdbx$/);
  const file = { name: "backup.kdbx", mimeType: "", buffer: readFileSync(await download.path()) };

  await page.getByRole("button", { name: "この端末のデータを消去" }).click();
  await page.getByRole("button", { name: "すべて消去する" }).click();
  await page.getByRole("button", { name: ".kdbx ファイルを開く" }).click();
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "x.csv", mimeType: "", buffer: Buffer.from("a,b,c,d,e,f,g") });
  await page.getByLabel("そのファイルのマスターパスワード", { exact: true }).fill(MASTER);
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("KDBX 形式のファイルではありません");
  await page.locator("input[type=file]").setInputFiles(file);
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.locator("[data-item-row]")).toContainText("メインカード");
});

test("未保存の編集から離れるときに確認する", async ({ page }) => {
  await createVault(page);
  await addItem(page, "Wi-Fi", { "呼び名（必須）": "自宅" });
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByLabel("SSID").fill("home");
  await page.goBack();
  await page.getByRole("button", { name: "編集を続ける" }).click();
  await expect(page.getByLabel("SSID")).toHaveValue("home");
  await page.goBack();
  await page.getByRole("button", { name: "破棄する" }).click();
  await expect(page.locator("#item-title")).toHaveText("自宅");
  await expect(page.getByText("home", { exact: true })).toHaveCount(0);
});

test("無操作と背面で自動ロックする", async ({ page }) => {
  await page.clock.install();
  await createVault(page);
  await page.clock.runFor(4 * 60_000);
  await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
  await page.clock.runFor(61_000);
  await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();

  await unlock(page);
  await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("html")).toHaveAttribute("data-veiled", "");
  await page.clock.runFor(61_000);
  await expect(page.getByRole("heading", { name: "ロック中", includeHidden: true })).toBeAttached();
});

test("伏せ字は30秒で戻り、クリップボードも30秒で消える", async ({ page }) => {
  await page.clock.install();
  await createVault(page);
  await addItem(page, "API キー・ライセンス", { "サービス名（必須）": "API", キー: "key-0O1lI" });
  await page.getByRole("button", { name: "キーを表示" }).click();
  await page.getByRole("button", { name: "キーをコピー" }).click();
  await expect.poll(() => clip(page)).toBe("key-0O1lI");
  await page.clock.runFor(31_000);
  await expect(page.getByRole("button", { name: "キーを表示" })).toBeVisible();
  await expect.poll(() => clip(page)).toBe("");
});

test("2つ目のタブでは開けない", async ({ page, context }) => {
  await createVault(page);
  const second = await context.newPage();
  await second.goto("/");
  await unlock(second);
  await expect(second.getByRole("alert")).toContainText("別のタブ");
  await page.close();
  await unlock(second);
  await expect(second.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
});

test("フレームに埋め込まれたら何も描画しない", async ({ page }) => {
  await page.route("**/host.html", (r) =>
    r.fulfill({ contentType: "text/html", body: '<link rel="icon" href="data:,"><iframe src="/"></iframe>' }),
  );
  await page.goto("/host.html");
  await page.waitForLoadState("networkidle");
  const frame = page.frames()[1]!;
  expect(frame.url()).toContain("localhost:4173/");
  expect(await frame.locator("#root").innerHTML()).toBe("");
});

test("検索とキーボード操作", async ({ page, isMobile }) => {
  test.skip(isMobile, "PC の操作");
  await createVault(page);
  await addItem(page, "Web ログイン", { "サービス名（必須）": "GitHub" });
  await addItem(page, "セキュアメモ", { "タイトル（必須）": "ＡＢＣ メモ" });
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await page.keyboard.type("abc");
  await expect(page.locator("[data-item-row]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-item-row]")).toHaveCount(2);
  await page.keyboard.press("Control+k");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator("#item-title")).toHaveText("GitHub");
  await saved(page);
  await page.keyboard.press("Control+l");
  await expect(page.getByRole("heading", { name: "ロック中" })).toBeVisible();
});
